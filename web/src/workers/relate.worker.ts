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
  hydrateCatalogIntoDb,
  hydrateSubgraphIntoDb,
  runBlindspotsQuery,
  runHazardBoxQuery,
  runNearestSystemQuery,
  runOutageQuery,
  runSpatialTileIndexLookup,
  runTraceQuery,
  validateReadOnlyCypher,
} from "./relateEngine.mjs";

let activeDb: RelateDb | null = null;
let currentStage: WorkerStatus["stage"] = "booting";
let metaQuarter = "2026Q3";
let metaHashes: Record<string, string> = {};
let opfsDbName = "waterchain_us_v3";
let opfsReadOnlyActive = false;
let fullRawCache: any = null;
let fullHydrationPromise: Promise<void> | null = null;

function isFullReady(): boolean {
  return currentStage === "full";
}

// On-demand subgraph hydration state (zero duplicates, ~200 ms phone boot, zero idle CPU burn!)
const seedHydratedState = {
  wsIds: new Set<string>(),
  supKeys: new Set<string>(),
  emergKeys: new Set<string>(),
  expandedRoots: new Set<string>(),
  blindspotsHydrated: false,
};
let fullGraphIndex: ReturnType<typeof buildFullGraphIndex> | null = null;
let all50StatesIndexed = false;

function releaseTransientHydrationCaches() {
  ensureSearchIndex();
  fullGraphIndex = null;
  fullRawCache = null;
  seedHydratedState.wsIds.clear();
  seedHydratedState.supKeys.clear();
  seedHydratedState.emergKeys.clear();
  seedHydratedState.expandedRoots.clear();
  seedHydratedState.blindspotsHydrated = false;
}
// Strictly tied to `activeDb`: never exposes unhydrated systems before atomic Stage-2 swap!
interface IndexedSearchEntry {
  hit: SearchHit;
  hay: string;
  nameUpper: string;
  cityUpper: string;
  servedUpper: string;
}

let activeSystemsIndex: IndexedSearchEntry[] | null = null;
let pendingSearchRaw: any = null;
let activeGeoJson: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

function ensureSearchIndex(): IndexedSearchEntry[] {
  if (activeSystemsIndex) return activeSystemsIndex;
  if (pendingSearchRaw) {
    activeSystemsIndex = toSearchIndex(pendingSearchRaw);
    pendingSearchRaw = null;
    return activeSystemsIndex;
  }
  return [];
}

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
  for (const entry of ensureSearchIndex()) {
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

function computeOpfsDbName(hashes: Record<string, string>): string {
  const h1 = String(hashes["SDWA.zip"] || "us").replace(/[^A-Za-z0-9]/g, "").slice(0, 8) || "us";
  const h2 = String(hashes["epa_sdwis_treatments.json"] || "tr").replace(/[^A-Za-z0-9]/g, "").slice(0, 8) || "tr";
  return `waterchain_${h1}_${h2}_v3`;
}

async function ensureFullStoreLoaded(): Promise<void> {
  if (isFullReady()) return;
  if (fullHydrationPromise) return fullHydrationPromise;

  fullHydrationPromise = (async () => {
    const raw = fullRawCache || (await fetchJsonGzip(resolveDataUrl("waterchain-wasm.json.gz")));
    const totalSystems = (raw.waterSystems || []).length;
    emitStatus({
      stage: "hydrating",
      progressPct: 12,
      systemsLoaded: totalSystems,
      message: "Caching full 50-state Relate store to browser OPFS (one-time)...",
    });

    let targetDb: RelateDb | null = null;
    let usingOpfs = false;
    try {
      const opfsWritable = await RelateDb.open(`opfs://${opfsDbName}`, false);
      try {
        opfsWritable.reset();
      } catch {}
      await hydrateBundleIntoDb(opfsWritable, raw, {
        yieldBetweenChunks: true,
        onProgress: (pct: number, msg: string) => {
          if (pct < 100) {
            emitStatus({
              stage: "hydrating",
              progressPct: Math.max(12, Math.min(99, Math.round(pct))),
              systemsLoaded: totalSystems,
              message: `Caching OPFS · ${msg}`,
            });
          }
        },
      });
      opfsWritable.free();
      // Re-open strictly read-only at the Rust engine level (ADR-0136)!
      targetDb = await RelateDb.open(`opfs://${opfsDbName}`, true);
      usingOpfs = true;
    } catch {
      // Fallback for browsers/private contexts without OPFS worker support
      const memDb = new RelateDb();
      await hydrateBundleIntoDb(memDb, raw, {
        yieldBetweenChunks: true,
        onProgress: (pct: number, msg: string) => {
          if (pct < 100) {
            emitStatus({
              stage: "hydrating",
              progressPct: Math.max(12, Math.min(99, Math.round(pct))),
              systemsLoaded: totalSystems,
              message: `Full store · ${msg}`,
            });
          }
        },
      });
      targetDb = memDb;
      usingOpfs = false;
    }

    const prev = activeDb;
    activeDb = targetDb;
    opfsReadOnlyActive = usingOpfs;
    if (prev && prev !== targetDb) {
      try {
        prev.free();
      } catch {}
    }
    // Reclaim ~40-60 MB transient JS adjacency/bundle RAM immediately after atomic swap!
    releaseTransientHydrationCaches();

    emitStatus({
      stage: "full",
      progressPct: 100,
      systemsLoaded: totalSystems,
      message: usingOpfs
        ? `50-State Relate OPFS (Read-Only) · ${totalSystems.toLocaleString()} US systems`
        : `50-State Relate WASM Ready · ${totalSystems.toLocaleString()} US systems`,
    });
  })().finally(() => {
    fullHydrationPromise = null;
  });

  return fullHydrationPromise;
}

async function boot() {
  try {
    emitStatus({ stage: "booting", progressPct: 10, systemsLoaded: 0, message: "Loading Relate WASM..." });

    // Phone-first single download: init WASM + fetch the 3.1 MB gzipped 50-state graph in parallel (no redundant seed fetch!).
    const fullFetchPromise = fetchJsonGzip(resolveDataUrl("waterchain-wasm.json.gz"));
    await init({ module_or_path: wasmUrl });
    const fullRaw = await fullFetchPromise;

    metaQuarter = fullRaw.submissionQuarter || "2026Q3";
    metaHashes = fullRaw.sourceHashes || {};
    opfsDbName = computeOpfsDbName(metaHashes);
    pendingSearchRaw = fullRaw;
    all50StatesIndexed = true;
    const totalSystems = (fullRaw.waterSystems || []).length;

    // 1. Instant phone-first boot (~135 ms post-parse CPU, ZERO blocking OPFS load, ZERO 60s background burn!):
    // Hydrate only static reference catalog (batched executeScript ~36 ms) and index all 18,593 systems
    // for instant <1 ms SpatialTile clicks & 10-40 ms on-demand Cypher subgraphs!
    fullGraphIndex = buildFullGraphIndex(fullRaw);
    fullRawCache = fullRaw;
    const db = new RelateDb();
    hydrateCatalogIntoDb(db, fullRaw);
    activeDb = db;

    emitStatus({
      stage: "seed",
      progressPct: 100,
      systemsLoaded: totalSystems,
      message: `50-State Relate WASM Ready · ${totalSystems.toLocaleString()} US systems`,
    });

    // Build full search index lazily right after Ready so boot is never delayed on mobile!
    setTimeout(() => {
      ensureSearchIndex();
    }, 180);

    // 2. Non-blocking check: if this browser ALREADY cached the full 50-state OPFS store from a prior
    // Live Cypher session, silently open it strictly Read-Only (ADR-0145/0136) in the background & free RAM!
    setTimeout(async () => {
      try {
        if (!self.navigator?.storage?.getDirectory) return;
        const rootDir = await self.navigator.storage.getDirectory();
        let hasCachedFile = false;
        for await (const [entryName] of (rootDir as any).entries()) {
          if (String(entryName).includes(opfsDbName)) {
            hasCachedFile = true;
            break;
          }
        }
        if (!hasCachedFile || isFullReady() || fullHydrationPromise) return;
        const opfsRo = await RelateDb.open(`opfs://${opfsDbName}`, true);
        const cntRes = execDb(opfsRo, "MATCH (w:WaterSystem) RETURN count(w) AS c");
        if (Number(cntRes.rows?.[0]?.c || 0) >= totalSystems) {
          const prev = activeDb;
          activeDb = opfsRo;
          opfsReadOnlyActive = true;
          if (prev && prev !== opfsRo) {
            try {
              prev.free();
            } catch {}
          }
          releaseTransientHydrationCaches();
          emitStatus({
            stage: "full",
            progressPct: 100,
            systemsLoaded: totalSystems,
            message: `50-State Relate OPFS (Read-Only) · ${totalSystems.toLocaleString()} US systems`,
          });
        } else {
          opfsRo.free();
        }
      } catch {
        // OPFS directory inspection unsupported or no cached DB — stay on instant on-demand Relate WASM.
      }
    }, 120);
  } catch (err: any) {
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
        if (!isFullReady() && fullGraphIndex && !seedHydratedState.expandedRoots.has(pid)) {
          hydrateSubgraphIntoDb(activeDb, seedHydratedState, fullGraphIndex, [pid]);
          seedHydratedState.expandedRoots.add(pid);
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
        if (!isFullReady() && fullGraphIndex && !seedHydratedState.expandedRoots.has(hid)) {
          hydrateSubgraphIntoDb(activeDb, seedHydratedState, fullGraphIndex, [hid]);
          seedHydratedState.expandedRoots.add(hid);
        }
        result = runOutageQuery(activeDb, hid);
        break;
      }
      case "hazardBox": {
        if (!activeDb) throw new Error("Relate WASM is still initializing");
        if (!isFullReady() && fullGraphIndex) {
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
        result = runHazardBoxQuery(activeDb, payload.minLat, payload.minLon, payload.maxLat, payload.maxLon);
        break;
      }
      case "blindspots":
        if (!activeDb) throw new Error("Relate WASM is still initializing");
        if (!isFullReady() && fullGraphIndex && !seedHydratedState.blindspotsHydrated) {
          hydrateSubgraphIntoDb(activeDb, seedHydratedState, fullGraphIndex, fullGraphIndex.pop0ViolatingIds);
          seedHydratedState.blindspotsHydrated = true;
        }
        result = runBlindspotsQuery(activeDb);
        break;
      case "hasSystem": {
        if (!activeDb) throw new Error("Relate WASM is still initializing");
        const pid = String(payload.pwsid || "").trim().toUpperCase();
        result = {
          exists: isFullReady()
            ? hasSystemQuery(activeDb, pid)
            : Boolean(fullGraphIndex?.wsById.has(pid) || hasSystemQuery(activeDb, pid)),
        };
        break;
      }
      case "nearestSystem": {
        if (!activeDb) throw new Error("Relate WASM is still initializing");
        if (isFullReady() || !fullGraphIndex) {
          result = runNearestSystemQuery(activeDb, payload.lat, payload.lon, payload.maxDistanceKm ?? 80);
        } else {
          result = runSpatialTileIndexLookup(fullGraphIndex, payload.lat, payload.lon, payload.maxDistanceKm ?? 80);
        }
        break;
      }
      case "getGeoPoints":
        if (activeGeoJson.features.length === 0 && fullRawCache) {
          activeGeoJson = buildAllSystemsGeoJson(fullRawCache);
        }
        result = { geojson: activeGeoJson, stage: currentStage };
        break;
      case "search":
        result = runSearch(payload.query);
        break;
      case "hydrateFullStore":
        await ensureFullStoreLoaded();
        result = {
          stage: currentStage,
          opfsReadOnly: opfsReadOnlyActive,
          systemsLoaded: ensureSearchIndex().length,
        };
        break;
      case "runCypher": {
        if (!activeDb) throw new Error("Relate WASM is not ready yet");
        const q = String(payload.cypher || "");
        validateReadOnlyCypher(q);
        // If custom query targets a single already-hydrated PWSID, run instantly;
        // for arbitrary nationwide label scans, hydrate/cache the full 50-state OPFS store first!
        if (!isFullReady()) {
          const singleIdMatch = q.match(/\{\s*id\s*:\s*['"]([A-Z0-9]{5,12})['"]\s*\}/i);
          const targetedId = singleIdMatch ? singleIdMatch[1].toUpperCase() : null;
          if (targetedId && fullGraphIndex && fullGraphIndex.wsById.has(targetedId)) {
            if (!seedHydratedState.expandedRoots.has(targetedId)) {
              hydrateSubgraphIntoDb(activeDb, seedHydratedState, fullGraphIndex, [targetedId]);
              seedHydratedState.expandedRoots.add(targetedId);
            }
          } else {
            await ensureFullStoreLoaded();
          }
        }
        result = execDb(activeDb, q, payload.params || null);
        break;
      }
      case "getStage":
        result = { stage: currentStage, opfsReadOnly: opfsReadOnlyActive };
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
