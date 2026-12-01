/// <reference lib="webworker" />

import init, { RelateDb } from "@relate/relate-wasm";
import wasmUrl from "@relate/relate-wasm/relate_bg.wasm?url";
import type { SearchHit, WorkerStatus } from "../types";
import {
  PURCHASED_SOURCES,
  buildAllSystemsGeoJson,
  execDb,
  hasSystemQuery,
  hydrateBundleIntoDb,
  runBlindspotsQuery,
  runHazardBoxQuery,
  runNearestSystemQuery,
  runOutageQuery,
  runTraceQuery,
} from "./relateEngine.mjs";

let activeDb: RelateDb | null = null;
let currentStage: WorkerStatus["stage"] = "booting";
let metaQuarter = "2026Q3";
let metaHashes: Record<string, string> = {};
// Strictly tied to `activeDb`: never exposes unhydrated systems before atomic Stage-2 swap!
interface IndexedSearchEntry {
  hit: SearchHit;
  hay: string;
  nameUpper: string;
  cityUpper: string;
  servedUpper: string;
}

let activeSystemsIndex: IndexedSearchEntry[] = [];
let activeGeoJson: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

function emitStatus(status: WorkerStatus) {
  currentStage = status.stage;
  self.postMessage({ type: "status", status });
}

function toSearchIndex(bundle: any): IndexedSearchEntry[] {
  const saById = new Map<string, string>();
  for (const sa of bundle.serviceAreas || []) {
    if (sa?.id && sa?.name) saById.set(sa.id, `${sa.name} ${sa.state || ""}`.trim());
  }
  const extraAreasByWs = new Map<string, string[]>();
  for (const edge of bundle.servesArea || []) {
    const wsId = Array.isArray(edge) ? edge[0] : edge?.wsId;
    const saId = Array.isArray(edge) ? edge[1] : edge?.saId;
    const label = saId ? saById.get(saId) : undefined;
    if (wsId && label) {
      let arr = extraAreasByWs.get(wsId);
      if (!arr) {
        arr = [];
        extraAreasByWs.set(wsId, arr);
      }
      arr.push(label);
    }
  }

  return (bundle.waterSystems || []).map((w: any) => {
    const hit: SearchHit = {
      id: w.id,
      name: w.name,
      state: w.state || "",
      city: w.city || "",
      zip: w.zip || "",
      pop: w.pop || 0,
      primarySource: w.primarySource || "",
      isSchoolOrDaycare: Boolean(w.isSchoolOrDaycare),
      lat: w.lat,
      lon: w.lon,
    };
    const servedBits = [w.servedCities || "", w.servedZips || "", ...(extraAreasByWs.get(w.id) || [])]
      .filter(Boolean)
      .join(" ");
    const nameUpper = String(w.name || "").toUpperCase();
    const cityUpper = String(w.city || "").toUpperCase();
    const servedUpper = servedBits.toUpperCase();
    return {
      hit,
      nameUpper,
      cityUpper,
      servedUpper,
      hay: `${hit.id} ${nameUpper} ${cityUpper} ${hit.state.toUpperCase()} ${hit.zip} ${servedUpper}`,
    };
  });
}

function runSearch(query: string): { hits: SearchHit[]; seedOnly: boolean } {
  const q = query.trim().toUpperCase();
  if (!q) return { hits: [], seedOnly: currentStage !== "full" };
  const terms = q.split(/\s+/).filter(Boolean);
  const scored: { hit: SearchHit; score: number }[] = [];
  for (const entry of activeSystemsIndex) {
    if (!terms.every((t) => entry.hay.includes(t))) continue;
    const s = entry.hit;
    let sc = 1;
    if (s.id === q) sc += 120;
    else if (s.zip.startsWith(q)) sc += 70;
    else if (entry.nameUpper === q) sc += 90;
    else if (entry.nameUpper.startsWith(q)) sc += 55;
    else if (entry.nameUpper.includes(q)) sc += 40;
    else if (entry.cityUpper === q) sc += 50;
    else if (entry.servedUpper.includes(q)) sc += 25;
    if (PURCHASED_SOURCES.has(s.primarySource)) sc += 6;
    sc += Math.log10(Math.max(10, s.pop));
    scored.push({ hit: s, score: sc });
  }
  scored.sort((a, b) => b.score - a.score);
  return {
    hits: scored.slice(0, 14).map((x) => x.hit),
    seedOnly: currentStage !== "full",
  };
}

async function fetchJsonGzip(url: string): Promise<any> {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status} loading ${url}`);
  const bytes = new Uint8Array(await resp.arrayBuffer());
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const ds = new DecompressionStream("gzip");
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    const text = await new Response(stream).text();
    return JSON.parse(text);
  }
  const text = new TextDecoder("utf-8").decode(bytes);
  return JSON.parse(text);
}

async function boot() {
  try {
    emitStatus({ stage: "booting", progressPct: 5, systemsLoaded: 0, message: "Initializing Relate WASM..." });
    await init({ module_or_path: wasmUrl });

    // Stage 1: Instant (<300 ms) real Relate WASM seed hydration for featured US regions & major hubs
    const seedResp = await fetch("/data/waterchain-fast.json");
    if (!seedResp.ok) throw new Error("Failed to load fast seed graph");
    const seedRaw = await seedResp.json();

    const seedDb = new RelateDb();
    await hydrateBundleIntoDb(seedDb, seedRaw, { yieldBetweenChunks: false });

    // Atomic Stage-1 publish
    activeDb = seedDb;
    metaQuarter = seedRaw.submissionQuarter || "2026Q3";
    metaHashes = seedRaw.sourceHashes || {};
    activeSystemsIndex = toSearchIndex(seedRaw);
    activeGeoJson = buildAllSystemsGeoJson(seedRaw);

    emitStatus({
      stage: "seed",
      progressPct: 22,
      systemsLoaded: seedRaw.waterSystems.length,
      message: `Relate WASM Live (${seedRaw.waterSystems.length} systems) · Hydrating all 18,593 US systems...`,
    });

    // Stage 2: Background full 50-state hydration — atomic swap ONLY after 100% completion!
    setTimeout(async () => {
      try {
        emitStatus({
          stage: "hydrating",
          progressPct: 26,
          systemsLoaded: seedRaw.waterSystems.length,
          message: "Downloading 50-state US EPA graph (2.6 MB gzip)...",
        });
        const fullRaw = await fetchJsonGzip("/data/waterchain-wasm.json.gz");
        const fullIndex = toSearchIndex(fullRaw);
        const fullGeo = buildAllSystemsGeoJson(fullRaw);

        const fullDb = new RelateDb();
        await hydrateBundleIntoDb(fullDb, fullRaw, {
          yieldBetweenChunks: true,
          onProgress: (pct: number, msg: string) => {
            if (pct < 100) {
              emitStatus({
                stage: "hydrating",
                progressPct: Math.min(99, Math.round(28 + pct * 0.7)),
                systemsLoaded: seedRaw.waterSystems.length,
                message: msg,
              });
            }
          },
        });

        // ATOMIC SWAP: DB + Search Index + 17,196 WebGL GeoPoints become visible simultaneously!
        const prev = activeDb;
        activeDb = fullDb;
        metaQuarter = fullRaw.submissionQuarter || metaQuarter;
        metaHashes = fullRaw.sourceHashes || metaHashes;
        activeSystemsIndex = fullIndex;
        activeGeoJson = fullGeo;

        if (prev && prev !== fullDb) {
          try {
            prev.free();
          } catch {}
        }

        emitStatus({
          stage: "full",
          progressPct: 100,
          systemsLoaded: fullRaw.waterSystems.length,
          message: `50-State Relate WASM Ready · ${fullRaw.waterSystems.length.toLocaleString()} US systems`,
        });
      } catch (err) {
        console.error("Stage 2 hydration error:", err);
        emitStatus({
          stage: "seed",
          progressPct: 100,
          systemsLoaded: seedRaw.waterSystems.length,
          message: `Relate WASM Active (${seedRaw.waterSystems.length} featured US systems)`,
        });
      }
    }, 60);
  } catch (err: any) {
    emitStatus({
      stage: "error",
      progressPct: 0,
      systemsLoaded: 0,
      message: err?.message || String(err),
    });
  }
}

self.onmessage = (ev: MessageEvent) => {
  const { id, action, payload } = ev.data || {};
  try {
    let result: unknown;
    switch (action) {
      case "trace":
        if (!activeDb) throw new Error("Relate WASM is still initializing");
        result = runTraceQuery(activeDb, payload.pwsid, {
          submissionQuarter: metaQuarter,
          sourceHashes: metaHashes,
        });
        break;
      case "outage":
        if (!activeDb) throw new Error("Relate WASM is still initializing");
        result = runOutageQuery(activeDb, payload.wholesalerId);
        break;
      case "hazardBox":
        if (!activeDb) throw new Error("Relate WASM is still initializing");
        result = runHazardBoxQuery(activeDb, payload.minLat, payload.minLon, payload.maxLat, payload.maxLon);
        break;
      case "blindspots":
        if (!activeDb) throw new Error("Relate WASM is still initializing");
        result = runBlindspotsQuery(activeDb);
        break;
      case "hasSystem":
        if (!activeDb) throw new Error("Relate WASM is still initializing");
        result = { exists: hasSystemQuery(activeDb, payload.pwsid) };
        break;
      case "nearestSystem":
        if (!activeDb) throw new Error("Relate WASM is still initializing");
        result = runNearestSystemQuery(activeDb, payload.lat, payload.lon, payload.maxDistanceKm ?? 80);
        break;
      case "getGeoPoints":
        result = { geojson: activeGeoJson, stage: currentStage };
        break;
      case "search":
        result = runSearch(payload.query);
        break;
      case "runCypher": {
        if (!activeDb) throw new Error("Relate WASM is not ready yet");
        const q = String(payload.cypher || "");
        const upper = ` ${q.toUpperCase()} `;
        for (const kw of ["CREATE ", "MERGE ", "DELETE ", "DETACH ", "SET ", "REMOVE ", "DROP "]) {
          if (upper.includes(kw)) {
            throw new Error("Read-only explorer: write Cypher statements are disabled in the browser.");
          }
        }
        result = execDb(activeDb, q, payload.params || null);
        break;
      }
      case "getStage":
        result = { stage: currentStage };
        break;
      default:
        throw new Error(`Unknown worker action: ${action}`);
    }
    self.postMessage({ id, ok: true, result });
  } catch (err: any) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};

boot();
