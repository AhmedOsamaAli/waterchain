/// <reference lib="webworker" />

import init, { RelateDb } from "@relate/relate-wasm";
import wasmUrl from "@relate/relate-wasm/relate_bg.wasm?url";
import type { SearchHit, WorkerStatus } from "../types";
import { US_STATE_NAMES } from "../lib/usStates";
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
  runPlannerCandidatesQuery,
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
let stateBBoxes: Record<string, [number, number, number, number]> = {};
let pwsidStateMap: Record<string, string> = {};
let catalogTotalSystems = 18593;
const loadedStateShards = new Set<string>();
const stateShardPromises = new Map<string, Promise<void>>();
let fullIndexLoaded = false;

function createEmptyGraphIndex(): ReturnType<typeof buildFullGraphIndex> {
  return buildFullGraphIndex({});
}

function mergeShardIntoGraphIndex(idx: ReturnType<typeof buildFullGraphIndex>, shard: any) {
  for (const w of shard.waterSystems || []) idx.wsById.set(w.id, w);
  for (const sa of shard.serviceAreas || []) idx.saById.set(sa.id, sa);
  for (const [tk, saId] of shard.covers || []) {
    let arr = idx.tileToSaIds.get(tk);
    if (!arr) {
      arr = [];
      idx.tileToSaIds.set(tk, arr);
    }
    if (!arr.includes(saId)) arr.push(saId);
  }
  for (const [wsId, saId] of shard.servesArea || []) {
    let arr = idx.saToWsIds.get(saId);
    if (!arr) {
      arr = [];
      idx.saToWsIds.set(saId, arr);
    }
    if (!arr.includes(wsId)) arr.push(wsId);
  }
  for (const e of shard.supplies || []) {
    const key = `${e.start}->${e.end}`;
    if (idx.supByKey.has(key)) continue;
    idx.supByKey.set(key, e);
    if (!idx.supFwd.has(e.start)) idx.supFwd.set(e.start, []);
    idx.supFwd.get(e.start)!.push(e.end);
    if (!idx.supRev.has(e.end)) idx.supRev.set(e.end, []);
    idx.supRev.get(e.end)!.push(e.start);
  }
  for (const e of shard.emergencyBackups || []) {
    const key = `${e.start}->${e.end}`;
    if (idx.emergByKey.has(key)) continue;
    idx.emergByKey.set(key, e);
    if (!idx.emergRev.has(e.end)) idx.emergRev.set(e.end, []);
    idx.emergRev.get(e.end)!.push(e.start);
  }
  for (const v of shard.violations || []) idx.vById.set(v.id, v);
  for (const [wsId, vid] of shard.hasViolation || []) {
    let arr = idx.violIdsByWs.get(wsId);
    if (!arr) {
      arr = [];
      idx.violIdsByWs.set(wsId, arr);
    }
    if (!arr.includes(vid)) arr.push(vid);
  }
  for (const [vid, cc] of shard.forContaminant || []) idx.contamByViolId.set(vid, cc);
  for (const s of shard.waterSources || []) idx.srcById.set(s.id, s);
  for (const [sid, wsId] of shard.feedsIntake || []) {
    let arr = idx.srcIdsByWs.get(wsId);
    if (!arr) {
      arr = [];
      idx.srcIdsByWs.set(wsId, arr);
    }
    if (!arr.includes(sid)) arr.push(sid);
  }
  for (const t of shard.treatmentPlants || []) idx.tpById.set(t.id, t);
  for (const [wsId, tid] of shard.operates || []) {
    let arr = idx.tpIdsByWs.get(wsId);
    if (!arr) {
      arr = [];
      idx.tpIdsByWs.set(wsId, arr);
    }
    if (!arr.includes(tid)) arr.push(tid);
  }
  for (const t of shard.tapSamples || []) idx.tsById.set(t.id || t.sampleId, t);
  for (const [wsId, tid] of shard.hasTapSample || []) {
    let arr = idx.tapIdsByWs.get(wsId);
    if (!arr) {
      arr = [];
      idx.tapIdsByWs.set(wsId, arr);
    }
    if (!arr.includes(tid)) arr.push(tid);
  }
  for (const [wsId, tpid] of shard.hasTreatmentProcess || []) {
    let arr = idx.tprocIdsByWs.get(wsId);
    if (!arr) {
      arr = [];
      idx.tprocIdsByWs.set(wsId, arr);
    }
    if (!arr.includes(tpid)) arr.push(tpid);
  }
}

function resolveStateForPwsid(pid: string): string | null {
  const up = pid.trim().toUpperCase();
  if (pwsidStateMap[up]) return pwsidStateMap[up];
  const prefix = up.slice(0, 2);
  if (stateBBoxes[prefix] || /^[A-Z]{2}$/.test(prefix)) return prefix;
  return null;
}

function statesCoveringPoint(lat: number, lon: number): string[] {
  const matched: string[] = [];
  for (const [st, bb] of Object.entries(stateBBoxes)) {
    if (lat >= bb[0] && lat <= bb[2] && lon >= bb[1] && lon <= bb[3]) {
      matched.push(st);
    }
  }
  return matched;
}

function statesCoveringBox(minLat: number, minLon: number, maxLat: number, maxLon: number): string[] {
  const matched: string[] = [];
  for (const [st, bb] of Object.entries(stateBBoxes)) {
    if (maxLat >= bb[0] && minLat <= bb[2] && maxLon >= bb[1] && minLon <= bb[3]) {
      matched.push(st);
    }
  }
  return matched;
}

async function ensureStateShardsLoaded(states: string[]): Promise<void> {
  if (isFullReady() || fullIndexLoaded) return;
  if (!fullGraphIndex) fullGraphIndex = createEmptyGraphIndex();
  const needed = states.filter((st) => st && !loadedStateShards.has(st));
  if (!needed.length) return;
  await Promise.all(
    needed.map((st) => {
      let p = stateShardPromises.get(st);
      if (!p) {
        p = fetchJsonGzip(resolveDataUrl(`states/${st}.json.gz`))
          .then((shard) => {
            if (fullGraphIndex && shard) mergeShardIntoGraphIndex(fullGraphIndex, shard);
            loadedStateShards.add(st);
          })
          .catch(() => {
            // Missing state shard (e.g. non-existent code) — ignore cleanly
          })
          .finally(() => {
            stateShardPromises.delete(st);
          });
        stateShardPromises.set(st, p);
      }
      return p;
    })
  );
}

async function ensureFullIndexLoaded(): Promise<void> {
  if (isFullReady() || fullIndexLoaded) return;
  const fullRaw = fullRawCache || (await fetchJsonGzip(resolveDataUrl("waterchain-wasm.json.gz")));
  fullRawCache = fullRaw;
  pendingSearchRaw = fullRaw;
  fullGraphIndex = buildFullGraphIndex(fullRaw);
  fullIndexLoaded = true;
}

function releaseTransientHydrationCaches() {
  fullGraphIndex = null;
  fullRawCache = null;
  fullIndexLoaded = false;
  loadedStateShards.clear();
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
    const stateUpper = hit.state.toUpperCase();
    const stateFull = US_STATE_NAMES[stateUpper] || "";
    const servedUpper = servedBits.toUpperCase();
    return {
      hit,
      nameUpper,
      cityUpper,
      servedUpper,
      hay: `${hit.id} ${nameUpper} ${cityUpper} ${stateUpper} ${stateFull} ${hit.zip} ${servedUpper}`,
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
  // True streaming decompression off resp.body (avoids buffering 3x 33 MB memory copies!)
  const enc = (resp.headers.get("content-encoding") || "").toLowerCase();
  if (enc.includes("gzip")) {
    return resp.json();
  }
  if (resp.body && typeof DecompressionStream !== "undefined") {
    const reader = resp.body.getReader();
    const first = await reader.read();
    if (first.done || !first.value) return {};
    const head = first.value;
    const isGzip = head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b;
    const replay = new ReadableStream<BufferSource>({
      start(ctrl) {
        ctrl.enqueue(head);
      },
      async pull(ctrl) {
        const next = await reader.read();
        if (next.done) ctrl.close();
        else ctrl.enqueue(next.value);
      },
      cancel() {
        reader.cancel().catch(() => {});
      },
    });
    const outStream = isGzip ? replay.pipeThrough(new DecompressionStream("gzip")) : replay;
    return new Response(outStream).json();
  }
  const bytes = new Uint8Array(await resp.arrayBuffer());
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const ds = new DecompressionStream("gzip");
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    return new Response(stream).json();
  }
  return JSON.parse(new TextDecoder("utf-8").decode(bytes));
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

    // Ultra-fast State-Sharded Boot: fetch ONLY 8.8 KB catalog.json.gz alongside relate_bg.wasm
    // (352x smaller than 3.1 MB waterchain-wasm.json.gz, zero 32.8 MB JSON parse at boot!).
    const catalogPromise = fetchJsonGzip(resolveDataUrl("catalog.json.gz"));
    await init({ module_or_path: wasmUrl });
    const catalog = await catalogPromise;

    metaQuarter = catalog.submissionQuarter || "2026Q3";
    metaHashes = catalog.sourceHashes || {};
    opfsDbName = computeOpfsDbName(metaHashes);
    stateBBoxes = catalog.stateBBoxes || {};
    pwsidStateMap = catalog.pwsidStateMap || {};
    catalogTotalSystems = Number(catalog.totalSystems || 18593);
    all50StatesIndexed = true;

    fullGraphIndex = createEmptyGraphIndex();
    const db = new RelateDb();
    hydrateCatalogIntoDb(db, catalog);
    activeDb = db;

    emitStatus({
      stage: "seed",
      progressPct: 100,
      systemsLoaded: catalogTotalSystems,
      message: `50-State Relate WASM Ready · ${catalogTotalSystems.toLocaleString()} US systems`,
    });

    // Non-blocking check: if this browser ALREADY cached the full 50-state OPFS store from a prior
    // Live Cypher session, silently open it strictly Read-Only (ADR-0145/0136) in the background!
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
        if (Number(cntRes.rows?.[0]?.c || 0) >= catalogTotalSystems) {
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
            systemsLoaded: catalogTotalSystems,
            message: `50-State Relate OPFS (Read-Only) · ${catalogTotalSystems.toLocaleString()} US systems`,
          });
        } else {
          opfsRo.free();
        }
      } catch {
        // OPFS directory inspection unsupported or no cached DB — stay on instant state-sharded Relate WASM.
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
        if (!isFullReady()) {
          const st = resolveStateForPwsid(pid);
          if (st) await ensureStateShardsLoaded([st]);
          if (fullGraphIndex && !fullGraphIndex.wsById.has(pid)) {
            await ensureFullIndexLoaded();
          }
          if (fullGraphIndex && !seedHydratedState.expandedRoots.has(pid)) {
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
        if (!isFullReady()) {
          const st = resolveStateForPwsid(hid);
          if (st) await ensureStateShardsLoaded([st]);
          if (fullGraphIndex && !fullGraphIndex.wsById.has(hid)) {
            await ensureFullIndexLoaded();
          }
          if (fullGraphIndex && !seedHydratedState.expandedRoots.has(hid)) {
            hydrateSubgraphIntoDb(activeDb, seedHydratedState, fullGraphIndex, [hid]);
            seedHydratedState.expandedRoots.add(hid);
          }
        }
        result = runOutageQuery(activeDb, hid);
        break;
      }
      case "plannerCandidates": {
        if (!activeDb) throw new Error("Relate WASM is still initializing");
        const hid = String(payload.wholesalerId || "").trim().toUpperCase();
        const tid = String(payload.targetId || "").trim().toUpperCase();
        if (!isFullReady()) {
          const initStates = new Set<string>();
          const s1 = resolveStateForPwsid(hid);
          const s2 = resolveStateForPwsid(tid);
          if (s1) initStates.add(s1);
          if (s2) initStates.add(s2);
          if (initStates.size > 0) await ensureStateShardsLoaded(Array.from(initStates));
          const tgtNode = fullGraphIndex?.wsById.get(tid);
          if (tgtNode && typeof tgtNode.lat === "number" && typeof tgtNode.lon === "number") {
            // Also load any bordering state within ~35 km so cross-border backup candidates appear!
            const nearStates = statesCoveringBox(
              tgtNode.lat - 0.35,
              tgtNode.lon - 0.45,
              tgtNode.lat + 0.35,
              tgtNode.lon + 0.45
            );
            if (nearStates.length > 0) await ensureStateShardsLoaded(nearStates);
            if (fullGraphIndex) {
              const cosLat = Math.cos((tgtNode.lat * Math.PI) / 180);
              const nearby: { id: string; indep: number; dist: number; pop: number }[] = [];
              for (const w of fullGraphIndex.wsById.values()) {
                if (!w || w.pop <= 0 || typeof w.lat !== "number" || typeof w.lon !== "number") continue;
                const dLat = (w.lat - tgtNode.lat) * 111.32;
                if (Math.abs(dLat) > 36) continue;
                const dLon = (w.lon - tgtNode.lon) * 111.32 * cosLat;
                if (Math.abs(dLon) > 36) continue;
                const dist = Math.hypot(dLat, dLon);
                if (dist <= 36) {
                  nearby.push({
                    id: w.id,
                    indep: PURCHASED_SOURCES.has(String(w.primarySource || "")) ? 0 : 1,
                    dist,
                    pop: Number(w.pop || 0),
                  });
                }
              }
              nearby.sort((a, b) => b.indep - a.indep || a.dist - b.dist || b.pop - a.pop);
              const seeds = [hid, tid, ...nearby.slice(0, 35).map((x) => x.id)];
              hydrateSubgraphIntoDb(activeDb, seedHydratedState, fullGraphIndex, seeds);
            }
          } else if (fullGraphIndex) {
            hydrateSubgraphIntoDb(activeDb, seedHydratedState, fullGraphIndex, [hid, tid]);
          }
        }
        result = runPlannerCandidatesQuery(activeDb, hid, tid);
        break;
      }
      case "hazardBox": {
        if (!activeDb) throw new Error("Relate WASM is still initializing");
        if (!isFullReady()) {
          const boxStates = statesCoveringBox(payload.minLat, payload.minLon, payload.maxLat, payload.maxLon);
          if (boxStates.length > 0 && boxStates.length <= 6) {
            await ensureStateShardsLoaded(boxStates);
          } else {
            await ensureFullIndexLoaded();
          }
          if (fullGraphIndex) {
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
        if (!isFullReady()) {
          await ensureFullIndexLoaded();
          if (fullGraphIndex && !seedHydratedState.blindspotsHydrated) {
            hydrateSubgraphIntoDb(activeDb, seedHydratedState, fullGraphIndex, fullGraphIndex.pop0ViolatingIds);
            seedHydratedState.blindspotsHydrated = true;
          }
        }
        result = runBlindspotsQuery(activeDb);
        break;
      case "hasSystem": {
        if (!activeDb) throw new Error("Relate WASM is still initializing");
        const pid = String(payload.pwsid || "").trim().toUpperCase();
        if (!isFullReady()) {
          const st = resolveStateForPwsid(pid);
          if (st) await ensureStateShardsLoaded([st]);
        }
        result = {
          exists: isFullReady()
            ? hasSystemQuery(activeDb, pid)
            : Boolean(fullGraphIndex?.wsById.has(pid) || hasSystemQuery(activeDb, pid)),
        };
        break;
      }
      case "nearestSystem": {
        if (!activeDb) throw new Error("Relate WASM is still initializing");
        if (isFullReady()) {
          result = runNearestSystemQuery(activeDb, payload.lat, payload.lon, payload.maxDistanceKm ?? 80);
        } else {
          const candStates = statesCoveringPoint(payload.lat, payload.lon);
          if (candStates.length > 0) {
            await ensureStateShardsLoaded(candStates);
          }
          result = runSpatialTileIndexLookup(fullGraphIndex!, payload.lat, payload.lon, payload.maxDistanceKm ?? 80);
        }
        break;
      }
      case "getGeoPoints":
        if (activeGeoJson.features.length === 0) {
          await ensureFullIndexLoaded();
          if (fullRawCache) activeGeoJson = buildAllSystemsGeoJson(fullRawCache);
        }
        result = { geojson: activeGeoJson, stage: currentStage };
        break;
      case "search":
        if (!activeSystemsIndex && !pendingSearchRaw) {
          await ensureFullIndexLoaded();
        }
        result = runSearch(payload.query);
        break;
      case "hydrateFullStore":
        await ensureFullStoreLoaded();
        result = {
          stage: currentStage,
          opfsReadOnly: opfsReadOnlyActive,
          systemsLoaded: catalogTotalSystems,
        };
        break;
      case "runCypher": {
        if (!activeDb) throw new Error("Relate WASM is not ready yet");
        const q = String(payload.cypher || "");
        validateReadOnlyCypher(q);
        // If custom query targets a single PWSID, load ONLY its ~60 KB state shard;
        // for arbitrary nationwide label scans, hydrate/cache the full 50-state OPFS store!
        if (!isFullReady()) {
          const singleIdMatch = q.match(/\{\s*id\s*:\s*['"]([A-Z0-9]{5,12})['"]\s*\}/i);
          const targetedId = singleIdMatch ? singleIdMatch[1].toUpperCase() : null;
          const st = targetedId ? resolveStateForPwsid(targetedId) : null;
          if (targetedId && st) {
            await ensureStateShardsLoaded([st]);
          }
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
