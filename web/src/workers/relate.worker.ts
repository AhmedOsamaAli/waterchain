/// <reference lib="webworker" />

import init, { RelateDb } from "@relate/relate-wasm";
import wasmUrl from "@relate/relate-wasm/relate_bg.wasm?url";
import type { SearchHit, WorkerStatus } from "../types";
import {
  PURCHASED_SOURCES,
  buildAllSystemsGeoJson,
  buildFullGraphIndex,
  execDb,
  hasSystemQuery,
  hydrateBundleIntoDb,
  hydrateSubgraphIntoDb,
  runBlindspotsQuery,
  runHazardBoxQuery,
  runNearestSystemQuery,
  runOutageQuery,
  runSpatialTileIndexLookup,
  runTraceQuery,
} from "./relateEngine.mjs";

let activeDb: RelateDb | null = null;
let currentStage: WorkerStatus["stage"] = "booting";
let metaQuarter = "2026Q3";
let metaHashes: Record<string, string> = {};

function isFullReady(): boolean {
  return currentStage === "full";
}

// On-demand subgraph hydration state for Stage-1 seedDb (zero duplicates, zero "still hydrating" errors!)
const seedHydratedState = {
  wsIds: new Set<string>(),
  supKeys: new Set<string>(),
  emergKeys: new Set<string>(),
  expandedRoots: new Set<string>(),
};
let fullGraphIndex: ReturnType<typeof buildFullGraphIndex> | null = null;
let fullIndexReadyResolve: (() => void) | null = null;
const fullIndexReadyPromise = new Promise<void>((resolve) => {
  fullIndexReadyResolve = resolve;
});
let all50StatesIndexed = false;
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
  const isZipQuery = /^\d{5}(-\d{4})?$/.test(q);
  const scored: { hit: SearchHit; score: number }[] = [];
  for (const entry of activeSystemsIndex) {
    if (!terms.every((t) => entry.hay.includes(t))) continue;
    const s = entry.hit;
    let sc = 0;
    if (s.id === q) {
      sc += 300;
    } else if (isZipQuery && s.zip.startsWith(q.slice(0, 5))) {
      sc += 150;
    } else if (entry.nameUpper === q) {
      sc += 58;
    } else if (entry.nameUpper.startsWith(q)) {
      sc += entry.cityUpper === q ? 54 : 44;
    } else if (entry.cityUpper === q) {
      sc += 42;
    } else if (entry.servedUpper.includes(q)) {
      sc += 38;
    } else if (entry.nameUpper.includes(q)) {
      sc += 30;
    } else {
      sc += 18;
    }
    // Population weighting dominates tie-breaking so major municipal utilities (NYC 8.27M,
    // SFPUC 848k, Miami-Dade 2.38M, Denver Water 1.29M, Honolulu 631k) beat tiny hotels/MHPs!
    sc += Math.log10(Math.max(1, s.pop)) * 14;
    if (s.pop >= 10000 && PURCHASED_SOURCES.has(s.primarySource)) sc += 2;
    scored.push({ hit: s, score: sc });
  }
  scored.sort((a, b) => b.score - a.score || b.hit.pop - a.hit.pop);
  return {
    hits: scored.slice(0, 14).map((x) => x.hit),
    seedOnly: !all50StatesIndexed,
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

function resolveDataUrl(filename: string): string {
  // Works on localhost dev (/src/workers/...), localhost preview (/assets/...),
  // and subpath hosts like GitHub Pages (https://<user>.github.io/<repo>/assets/...).
  const href = self.location.href;
  if (href.includes("/assets/")) {
    return new URL(`../data/${filename}`, href).href;
  }
  return new URL(`/data/${filename}`, self.location.origin).href;
}

async function boot() {
  try {
    emitStatus({ stage: "booting", progressPct: 5, systemsLoaded: 0, message: "Initializing Relate WASM..." });

    // Start WASM init, fast seed, AND 50-state 3.0 MB gzip download IN PARALLEL at t = 0 ms!
    const fullFetchPromise = fetchJsonGzip(resolveDataUrl("waterchain-wasm.json.gz")).catch((err) => {
      console.error("Full 50-state bundle download failed:", err);
      return null;
    });
    const seedFetchPromise = fetch(resolveDataUrl("waterchain-fast.json")).then((r) => {
      if (!r.ok) throw new Error("Failed to load fast seed graph");
      return r.json();
    });

    await init({ module_or_path: wasmUrl });
    const seedRaw = await seedFetchPromise;

    const seedDb = new RelateDb();
    await hydrateBundleIntoDb(seedDb, seedRaw, { yieldBetweenChunks: false });
    for (const w of seedRaw.waterSystems || []) seedHydratedState.wsIds.add(w.id);
    for (const e of seedRaw.supplies || []) seedHydratedState.supKeys.add(`${e.start}->${e.end}`);
    for (const e of seedRaw.emergencyBackups || []) seedHydratedState.emergKeys.add(`${e.start}->${e.end}`);
    // Pre-mark complete pre-baked seed hubs so clicking GLWA / MWD / Chicago never wastes time re-BFSing!
    for (const hub of [
      "MI0002838", "CA1910087", "IL0316000", "TX0840153", "TX0200497",
      "OR4100580", "TX1050001", "CA3410029", "NY2202346", "TX0150562",
    ]) {
      seedHydratedState.expandedRoots.add(hub);
    }

    // Atomic Stage-1 publish (<400 ms)
    activeDb = seedDb;
    metaQuarter = seedRaw.submissionQuarter || "2026Q3";
    metaHashes = seedRaw.sourceHashes || {};
    activeSystemsIndex = toSearchIndex(seedRaw);
    activeGeoJson = buildAllSystemsGeoJson(seedRaw);

    emitStatus({
      stage: "seed",
      progressPct: 24,
      systemsLoaded: seedRaw.waterSystems.length,
      message: `Relate WASM Live · Loading 50-state US index...`,
    });

    // Stage 2: Publish COMPLETE 50-state search + map + on-demand Relate hydrator immediately (~1s),
    // then complete full 50-state Cypher store in the background!
    const fullRaw = await fullFetchPromise;
    if (!fullRaw) {
      fullIndexReadyResolve?.();
      emitStatus({
        stage: "seed",
        progressPct: 100,
        systemsLoaded: seedRaw.waterSystems.length,
        message: `Relate WASM Active (${seedRaw.waterSystems.length} featured US systems)`,
      });
      return;
    }

    // Build complete 50-state search, map points & on-demand Relate subgraph index (~30 ms) —
    // EVERY US town, ZIP, map click, outage & disaster box now works immediately with zero waits!
    const fullIndex = toSearchIndex(fullRaw);
    const fullGeo = buildAllSystemsGeoJson(fullRaw);
    fullGraphIndex = buildFullGraphIndex(fullRaw);
    activeSystemsIndex = fullIndex;
    activeGeoJson = fullGeo;
    all50StatesIndexed = true;
    metaQuarter = fullRaw.submissionQuarter || metaQuarter;
    metaHashes = fullRaw.sourceHashes || metaHashes;
    fullIndexReadyResolve?.();

    emitStatus({
      stage: "hydrating",
      progressPct: 45,
      systemsLoaded: fullRaw.waterSystems.length,
      message: `50-State Map & Search Ready (${fullRaw.waterSystems.length.toLocaleString()} systems) · Indexing full Cypher store...`,
    });

    setTimeout(async () => {
      try {
        const fullDb = new RelateDb();
        await hydrateBundleIntoDb(fullDb, fullRaw, {
          yieldBetweenChunks: true,
          onProgress: (pct: number, msg: string) => {
            if (pct < 100) {
              emitStatus({
                stage: "hydrating",
                progressPct: Math.min(99, Math.round(45 + pct * 0.54)),
                systemsLoaded: fullRaw.waterSystems.length,
                message: `All 50 states clickable · ${msg}`,
              });
            }
          },
        });

        // ATOMIC SWAP to full 50-state RelateDb
        const prev = activeDb;
        activeDb = fullDb;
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
          systemsLoaded: fullRaw.waterSystems.length,
          message: `50-State Relate WASM Ready (${fullRaw.waterSystems.length.toLocaleString()} systems · on-demand)`,
        });
      }
    }, 20);
  } catch (err: any) {
    fullIndexReadyResolve?.();
    emitStatus({
      stage: "error",
      progressPct: 0,
      systemsLoaded: 0,
      message: err?.message || String(err),
    });
  }
}

self.onmessage = async (ev: MessageEvent) => {
  const { id, action, payload } = ev.data || {};
  try {
    let result: unknown;
    switch (action) {
      case "trace": {
        if (!activeDb) throw new Error("Relate WASM is still initializing");
        const pid = String(payload.pwsid || "").trim().toUpperCase();
        if (!isFullReady() && !seedHydratedState.expandedRoots.has(pid)) {
          // If already in Stage-1 core seed (e.g. initial Kyle TX boot), serve immediately without blocking;
          // otherwise await the ~0.8s 50-state index and expand its exact 5-hop Relate subgraph in ~15 ms!
          if (!seedHydratedState.wsIds.has(pid)) {
            await fullIndexReadyPromise;
          }
          if (!isFullReady() && fullGraphIndex && activeDb) {
            hydrateSubgraphIntoDb(activeDb, seedHydratedState, fullGraphIndex, [pid]);
            seedHydratedState.expandedRoots.add(pid);
          }
        }
        result = runTraceQuery(activeDb, pid, {
          submissionQuarter: metaQuarter,
          sourceHashes: metaHashes,
        });
        break;
      }
      case "outage": {
        if (!activeDb) throw new Error("Relate WASM is still initializing");
        const hid = String(payload.wholesalerId || "").trim().toUpperCase();
        if (!isFullReady() && !seedHydratedState.expandedRoots.has(hid)) {
          await fullIndexReadyPromise;
          if (!isFullReady() && fullGraphIndex && activeDb) {
            hydrateSubgraphIntoDb(activeDb, seedHydratedState, fullGraphIndex, [hid]);
            seedHydratedState.expandedRoots.add(hid);
          }
        }
        result = runOutageQuery(activeDb, hid);
        break;
      }
      case "hazardBox": {
        if (!activeDb) throw new Error("Relate WASM is still initializing");
        if (!isFullReady()) {
          await fullIndexReadyPromise;
          if (!isFullReady() && fullGraphIndex && activeDb) {
            const boxIds: string[] = [];
            for (const w of fullGraphIndex.wsById.values()) {
              if (
                w.lat != null &&
                w.lon != null &&
                w.lat >= payload.minLat &&
                w.lat <= payload.maxLat &&
                w.lon >= payload.minLon &&
                w.lon <= payload.maxLon
              ) {
                boxIds.push(w.id);
              }
            }
            if (boxIds.length > 0) {
              hydrateSubgraphIntoDb(activeDb, seedHydratedState, fullGraphIndex, boxIds);
            }
          }
        }
        result = runHazardBoxQuery(activeDb, payload.minLat, payload.minLon, payload.maxLat, payload.maxLon);
        break;
      }
      case "blindspots":
        if (!activeDb) throw new Error("Relate WASM is still initializing");
        result = runBlindspotsQuery(activeDb);
        break;
      case "hasSystem": {
        if (!activeDb) throw new Error("Relate WASM is still initializing");
        const pid = String(payload.pwsid || "").trim().toUpperCase();
        if (!isFullReady()) {
          await fullIndexReadyPromise;
          result = { exists: Boolean(fullGraphIndex?.wsById.has(pid) || hasSystemQuery(activeDb, pid)) };
        } else {
          result = { exists: hasSystemQuery(activeDb, pid) };
        }
        break;
      }
      case "nearestSystem": {
        if (!activeDb) throw new Error("Relate WASM is still initializing");
        if (isFullReady()) {
          result = runNearestSystemQuery(activeDb, payload.lat, payload.lon, payload.maxDistanceKm ?? 80);
        } else {
          await fullIndexReadyPromise;
          if (isFullReady()) {
            result = runNearestSystemQuery(activeDb, payload.lat, payload.lon, payload.maxDistanceKm ?? 80);
          } else if (fullGraphIndex) {
            result = runSpatialTileIndexLookup(fullGraphIndex, payload.lat, payload.lon, payload.maxDistanceKm ?? 80);
          } else {
            result = runNearestSystemQuery(activeDb, payload.lat, payload.lon, payload.maxDistanceKm ?? 80);
          }
        }
        break;
      }
      case "getGeoPoints":
        result = { geojson: activeGeoJson, stage: currentStage };
        break;
      case "search": {
        let sres = runSearch(payload.query);
        if (!all50StatesIndexed && sres.hits.length === 0) {
          await fullIndexReadyPromise;
          sres = runSearch(payload.query);
        }
        result = sres;
        break;
      }
      case "runCypher": {
        if (!activeDb) throw new Error("Relate WASM is not ready yet");
        const q = String(payload.cypher || "");
        if (/\b(CREATE|MERGE|DELETE|DETACH|SET|REMOVE|DROP|LOAD\s+CSV|CALL\s+DBMS)\b/i.test(q)) {
          throw new Error("Read-only explorer: write Cypher statements are disabled in the browser.");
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
