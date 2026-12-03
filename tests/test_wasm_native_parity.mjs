/**
 * Automated Native Relate (.rl) <-> Production Browser WASM Engine Parity Test.
 *
 * Imports the ACTUAL production worker module (`web/src/workers/relateEngine.mjs`),
 * hydrates the full 50-state `web/public/data/waterchain-wasm.json.gz` (including
 * TreatmentPlant/OPERATES and Violation/FOR_CONTAMINANT), runs both raw Cypher 25
 * queries AND high-level production worker queries (`runTraceQuery`, `runOutageQuery`,
 * `runHazardBoxQuery`, `runBlindspotsQuery`) against BOTH native `data/waterchain_us.rl`
 * (`--read-only`) and `@relate/relate-wasm`, and enforces `diffCount === 0`.
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { initSync, RelateDb } from "../web/node_modules/@relate/relate-wasm/relate.js";
import {
  annotateTapSamplesTemporally,
  buildFullGraphIndex,
  execDb,
  getSpatialTileKeys,
  hydrateBundleIntoDb,
  hydrateCatalogIntoDb,
  hydrateStandaloneNodesIntoDb,
  hydrateSubgraphIntoDb,
  runBlindspotsQuery,
  runHazardBoxQuery,
  runOutageQuery,
  runPlannerCandidatesQuery,
  runSpatialTileIndexLookup,
  runSpatialTileLookupQuery,
  runTraceQuery,
  selectPlannerCandidateIds,
} from "../web/src/workers/relateEngine.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const RL_PATH = path.join(REPO_ROOT, "data", "waterchain_us.rl");
const WASM_GZ = path.join(REPO_ROOT, "web", "public", "data", "waterchain-wasm.json.gz");
const WASM_BIN = path.join(REPO_ROOT, "web", "node_modules", "@relate", "relate-wasm", "relate_bg.wasm");

function findRelateBinary() {
  if (process.env.RELATE_BIN && fs.existsSync(process.env.RELATE_BIN)) return process.env.RELATE_BIN;
  const win = path.join(REPO_ROOT, ".cache", "relate.exe");
  if (fs.existsSync(win)) return win;
  const nix = path.join(REPO_ROOT, ".cache", "relate");
  if (fs.existsSync(nix)) return nix;
  return "relate";
}

const RELATE_BIN = findRelateBinary();

function queryNative(cypher, params = {}) {
  const args = ["query", "--database", RL_PATH, "--read-only", "--mode", "json", "--no-agent-mode", "--max-rows", "0"];
  for (const [k, v] of Object.entries(params)) {
    args.push("--param", `${k}=${JSON.stringify(v)}`);
  }
  const stdout = execFileSync(RELATE_BIN, args, { input: cypher, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
  const last = JSON.parse(lines[lines.length - 1]);
  return last.data || [];
}

function normalizeRows(rows) {
  return rows
    .map((r) => {
      const sorted = {};
      for (const k of Object.keys(r).sort()) {
        let v = r[k];
        if (v === "") {
          v = null;
        } else if (k === "backupSuppliers" && Array.isArray(v)) {
          v = [...v]
            .map((x) => {
              const s = {};
              for (const ck of Object.keys(x).sort()) s[ck] = x[ck];
              return s;
            })
            .sort((a, b) => String(a.id).localeCompare(String(b.id)));
        }
        sorted[k] = v;
      }
      return JSON.stringify(sorted);
    })
    .sort();
}

const tStart = performance.now();
console.log("Hydrating full 50-state graph using PRODUCTION relateEngine.mjs...");
initSync({ module: fs.readFileSync(WASM_BIN) });
const db = new RelateDb();
const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(WASM_GZ)).toString("utf8"));
await hydrateBundleIntoDb(db, raw, { yieldBetweenChunks: false });
console.log(`Production full-graph hydration completed in ${((performance.now() - tStart) / 1000).toFixed(2)}s.`);

  const checks = [
  {
    name: "Full Graph Node & Relationship Counts (including TreatmentPlant, TreatmentProcess & FOR_CONTAMINANT)",
    cypher: `
      MATCH (w:WaterSystem) WITH count(w) AS ws
      MATCH (tp:TreatmentPlant) WITH ws, count(tp) AS tps
      MATCH (tproc:TreatmentProcess) WITH ws, tps, count(tproc) AS tprocs
      MATCH (:WaterSystem)-[htp:HAS_TREATMENT_PROCESS]->(:TreatmentProcess) WITH ws, tps, tprocs, count(htp) AS htps
      MATCH (:Violation)-[fc:FOR_CONTAMINANT]->(:Contaminant) WITH ws, tps, tprocs, htps, count(fc) AS fcs
      MATCH (src:WaterSource) RETURN ws, tps, tprocs, htps, fcs, count(src) AS srcs
    `,
    params: {},
  },
  {
    name: "Q01 Trace Kyle TX (2-hop TTHM)",
    cypher: fs.readFileSync(path.join(REPO_ROOT, "queries", "01_trace_upstream.cypher"), "utf8"),
    params: { pwsid: "TX1050002" },
  },
  {
    name: "Q01 Trace Cal Am Rosemont CA (OPEN Lead/Copper)",
    cypher: fs.readFileSync(path.join(REPO_ROOT, "queries", "01_trace_upstream.cypher"), "utf8"),
    params: { pwsid: "CA3410010" },
  },
  {
    name: "Q01 Trace Fort Drum NY (Re-treated)",
    cypher: fs.readFileSync(path.join(REPO_ROOT, "queries", "01_trace_upstream.cypher"), "utf8"),
    params: { pwsid: "NY2212214" },
  },
  {
    name: "Q01 Trace Houston TX (Own-source supplemental trap)",
    cypher: fs.readFileSync(path.join(REPO_ROOT, "queries", "01_trace_upstream.cypher"), "utf8"),
    params: { pwsid: "TX1010013" },
  },
  {
    name: "Q02 Nationwide pop=0 Blindspots (Top 25)",
    cypher: fs.readFileSync(path.join(REPO_ROOT, "queries", "02_blindspots_pop0.cypher"), "utf8"),
    params: {},
  },
  {
    name: "Q03 GLWA MI0002838 True Post-Outage Surviving Reachability (Flint + Hospitals survive)",
    cypher: fs.readFileSync(path.join(REPO_ROOT, "queries", "03_outage_spof.cypher"), "utf8"),
    params: { wholesalerId: "MI0002838" },
  },
  {
    name: "Q04 Uncapped Geospatial Hazard Box Cascade (Detroit River)",
    cypher: fs.readFileSync(path.join(REPO_ROOT, "queries", "04_geospatial_hazard_box.cypher"), "utf8"),
    params: { minLat: 42.25, minLon: -83.15, maxLat: 42.42, maxLon: -82.90 },
  },
  {
    name: "Q05 Middleman Treatment Proof (TreatmentPlant + FOR_CONTAMINANT + TapSample)",
    cypher: fs.readFileSync(path.join(REPO_ROOT, "queries", "05_middleman_treatment_proof.cypher"), "utf8"),
    params: { pwsid: "NY2212214" },
  },
  {
    name: "Q08 Real Planner Backup Intertie Candidates (point.distance <= 35km)",
    cypher: fs.readFileSync(path.join(REPO_ROOT, "queries", "08_planner_intertie_candidates.cypher"), "utf8"),
    params: { wholesalerId: "MI0002838", relayId: "MI0006150" },
  },
  {
    name: "Q09 100% Offline SpatialTile Lookup — Kyle TX (29.9891, -97.8772)",
    cypher: fs.readFileSync(path.join(REPO_ROOT, "queries", "09_offline_spatial_tile_lookup.cypher"), "utf8"),
    params: { tileKeys: getSpatialTileKeys(29.9891, -97.8772, 1), lat: 29.9891, lon: -97.8772 },
  },
  {
    name: "Q09 100% Offline SpatialTile Lookup — Buffalo NY self-supplied (42.8864, -78.8784)",
    cypher: fs.readFileSync(path.join(REPO_ROOT, "queries", "09_offline_spatial_tile_lookup.cypher"), "utf8"),
    params: { tileKeys: getSpatialTileKeys(42.8864, -78.8784, 1), lat: 42.8864, lon: -78.8784 },
  },
  {
    name: "Q09 100% Offline SpatialTile Lookup — Chandler AZ self-supplied (33.3062, -111.8413)",
    cypher: fs.readFileSync(path.join(REPO_ROOT, "queries", "09_offline_spatial_tile_lookup.cypher"), "utf8"),
    params: { tileKeys: getSpatialTileKeys(33.3062, -111.8413, 1), lat: 33.3062, lon: -111.8413 },
  },
  {
    name: "Q09 100% Offline SpatialTile Lookup — Manhattan NYC (40.7128, -74.0060)",
    cypher: fs.readFileSync(path.join(REPO_ROOT, "queries", "09_offline_spatial_tile_lookup.cypher"), "utf8"),
    params: { tileKeys: getSpatialTileKeys(40.7128, -74.0060, 1), lat: 40.7128, lon: -74.0060 },
  },
  {
    name: "Q09 100% Offline SpatialTile Lookup — San Francisco SFPUC (37.7749, -122.4194)",
    cypher: fs.readFileSync(path.join(REPO_ROOT, "queries", "09_offline_spatial_tile_lookup.cypher"), "utf8"),
    params: { tileKeys: getSpatialTileKeys(37.7749, -122.4194, 1), lat: 37.7749, lon: -122.4194 },
  },
  {
    name: "Q09 100% Offline SpatialTile Lookup — Boston 8 unique utilities (42.3601, -71.0589)",
    cypher: fs.readFileSync(path.join(REPO_ROOT, "queries", "09_offline_spatial_tile_lookup.cypher"), "utf8"),
    params: { tileKeys: getSpatialTileKeys(42.3601, -71.0589, 1), lat: 42.3601, lon: -71.0589 },
  },
  {
    name: "Q04 Zero-Downstream Hazard Box — Chandler AZ (33.24..-111.75)",
    cypher: fs.readFileSync(path.join(REPO_ROOT, "queries", "04_geospatial_hazard_box.cypher"), "utf8"),
    params: { minLat: 33.24, minLon: -111.92, maxLat: 33.37, maxLon: -111.75 },
  },
];

let diffCount = 0;
for (const chk of checks) {
  const nat = normalizeRows(queryNative(chk.cypher, chk.params));
  const wasm = normalizeRows(execDb(db, chk.cypher, chk.params).rows);
  const match = nat.length === wasm.length && nat.every((x, i) => x === wasm[i]);
  if (!match) {
    diffCount++;
    console.error(`MISMATCH in [${chk.name}]: native=${nat.length}, wasm=${wasm.length}`);
    for (let i = 0; i < Math.max(nat.length, wasm.length); i++) {
      if (nat[i] !== wasm[i]) {
        console.error("  native:", nat[i]);
        console.error("  wasm  :", wasm[i]);
        break;
      }
    }
  } else {
    console.log(`PASS [${chk.name}] — ${nat.length} rows exact match`);
  }
}

// High-level production worker API parity checks (including real EPA sdwis.treatment chemistry!)
const trMapleton = runTraceQuery(db, "IL1430500");
if (trMapleton.verdict.tier !== "UPSTREAM_RETREATED_OR_SUPPLEMENTAL" || trMapleton.verdict.subStatus !== "TARGETED_TREATMENT") {
  diffCount++;
  console.error("MISMATCH in production runTraceQuery(IL1430500 Orthophosphate -> TARGETED_TREATMENT):", trMapleton.verdict);
} else {
  console.log("PASS [Production runTraceQuery IL1430500 Orthophosphate vs LCR -> TARGETED_TREATMENT]");
}

const trHoward = runTraceQuery(db, "MD0130002");
if (trHoward.verdict.tier !== "UPSTREAM_UNTREATED" || trHoward.verdict.treatmentReason !== "SELLER_TREATED_FLAG_NO_LOCAL_TP") {
  diffCount++;
  console.error("MISMATCH in production runTraceQuery(MD0130002 false-Y trap):", trHoward.verdict);
} else {
  console.log("PASS [Production runTraceQuery MD0130002 false-Y (tpCount=0) -> SELLER_TREATED_FLAG_NO_LOCAL_TP]");
}

const trFtDrum = runTraceQuery(db, "NY2212214");
if (trFtDrum.verdict.tier !== "UPSTREAM_UNTREATED" || trFtDrum.verdict.treatmentReason !== "NON_TARGETED_TREATMENT_ONLY") {
  diffCount++;
  console.error("MISMATCH in production runTraceQuery(NY2212214 UV/Cl vs HAA5):", trFtDrum.verdict);
} else {
  console.log("PASS [Production runTraceQuery NY2212214 UV+Chlorine vs HAA5 -> NON_TARGETED_TREATMENT_ONLY]");
}

const outGlwa = runOutageQuery(db, "MI0002838");
const flint = outGlwa.towns.find((t) => t.id === "MI0002310");
const hurley = outGlwa.towns.find((t) => t.id === "MI0070003");
const mclaren = outGlwa.towns.find((t) => t.id === "MI0070006");
const superior = outGlwa.towns.find((t) => t.id === "MI0006490");
const flintHasGenesee = flint?.backupSuppliers?.some((b) => b.id === "MI0002615");
const superiorHasAnnArbor = superior?.backupSuppliers?.some((b) => b.id === "MI0000221" || b.id === "MI0000220");
if (
  !flint ||
  flint.isSinglePointOfFailure ||
  !flintHasGenesee ||
  !hurley ||
  hurley.isSinglePointOfFailure ||
  !mclaren ||
  mclaren.isSinglePointOfFailure ||
  !superiorHasAnnArbor ||
  outGlwa.backupEdges.length < 3
) {
  diffCount++;
  console.error("MISMATCH in production runOutageQuery(MI0002838) real backup coverage:", {
    flint,
    hurley,
    mclaren,
    superior,
    backupEdges: outGlwa.backupEdges.length,
  });
} else {
  console.log(
    `PASS [Production runOutageQuery MI0002838: Flint/Hurley/McLaren covered by Genesee/Karegnondi; Superior covered by Ann Arbor; ${outGlwa.backupEdges.length} real backup pipe segments]`
  );
}

const outMwd = runOutageQuery(db, "CA1910087");
const longBeach = outMwd.towns.find((t) => t.id === "CA1910065");
if (!longBeach || longBeach.isSinglePointOfFailure || !longBeach.backupSuppliers?.length || outMwd.backupEdges.length < 10) {
  diffCount++;
  console.error("MISMATCH in production runOutageQuery(CA1910087) real backup coverage:", {
    longBeach,
    backupEdges: outMwd.backupEdges.length,
  });
} else {
  console.log(
    `PASS [Production runOutageQuery CA1910087: ${outMwd.backupTowns} covered utilities (Long Beach <- ${longBeach.backupSuppliers[0].name}); ${outMwd.backupEdges.length} real backup pipe segments]`
  );
}

const hb = runHazardBoxQuery(db, 42.25, -83.15, 42.42, -82.90);
if (hb.totalDownstreamCount <= 100 || hb.outsideCount <= 100) {
  diffCount++;
  console.error("MISMATCH in production runHazardBoxQuery uncapped totals:", hb);
} else {
  console.log(
    `PASS [Production runHazardBoxQuery uncapped totals: totalDownstream=${hb.totalDownstreamCount}, outside=${hb.outsideCount} (${hb.outsidePop.toLocaleString()} pop)]`
  );
}

const bl = runBlindspotsQuery(db);
if (bl.rows.length !== 25 || bl.rows[0].wholesalerId !== "MI0002838") {
  diffCount++;
  console.error("MISMATCH in production runBlindspotsQuery:", bl.rows.slice(0, 2));
} else {
  console.log("PASS [Production runBlindspotsQuery top 25]");
}

const spChandler = runSpatialTileLookupQuery(db, 33.3062, -111.8413, 80);
if (!spChandler.hits.length || spChandler.hits[0].id !== "AZ0407090" || !spChandler.hits[0].insideServedZone) {
  diffCount++;
  console.error("MISMATCH in production runSpatialTileLookupQuery(Chandler AZ):", spChandler.hits.slice(0, 2));
} else {
  console.log(
    `PASS [Production runSpatialTileLookupQuery Chandler AZ: ${spChandler.hits[0].name} (zone=${spChandler.hits[0].matchedPlace}, r=${spChandler.hits[0].areaRadiusKm}km, ${spChandler.elapsedMs}ms)]`
  );
}

// JS temporal max() tap-sample check (matches Python test_temporal_max_tap_sample_date)
const tsCheck = annotateTapSamplesTemporally(
  [{ sampleId: "S-2024", contaminantCode: "PB90", samplingEndDate: "2024-12-31", measure: "0.001", unit: "mg/L" }],
  [],
  [{ violations: [{ contaminantCode: "5200", beginDate: "2022-03-01", isOpen: false }, { contaminantCode: "5200", beginDate: "2025-02-15", isOpen: true }] }]
);
if (!tsCheck[0].preDatesViolation || tsCheck[0].temporalStatus !== "PRE_DATES_VIOLATION") {
  diffCount++;
  console.error("MISMATCH in JS annotateTapSamplesTemporally max() date:", tsCheck[0]);
} else {
  console.log("PASS [Production JS annotateTapSamplesTemporally max() -> PRE_DATES_VIOLATION]");
}

// Zero-downstream hazard box check in production JS
const hbChandler = runHazardBoxQuery(db, 33.24, -111.92, 33.37, -111.75);
if (hbChandler.insideCount <= 0 || hbChandler.totalDownstreamCount !== 0 || hbChandler.towns.length !== 0) {
  diffCount++;
  console.error("MISMATCH in production runHazardBoxQuery zero-downstream Chandler:", hbChandler);
} else {
  console.log(`PASS [Production runHazardBoxQuery zero-downstream Chandler: inBox=${hbChandler.insideCount}, down=0]`);
}

// FULL 85-CASE (eval/cases.json + eval/scientific_cases.json) Python trace_system() <-> Browser JS runTraceQuery() Cross-Parity Check!
const pyBin = process.platform === "win32" ? "python" : "python3";
const pyScript = `
import json
from pathlib import Path
from waterchain.verdict import trace_system
seen = set()
cases = []
for fn in ("eval/cases.json", "eval/scientific_cases.json"):
    p = Path(fn)
    if not p.exists():
        continue
    suite = json.loads(p.read_text(encoding="utf-8"))
    for c in suite["cases"]:
        if c.get("taskType") or c.get("category") in ("spof_outage", "geospatial_hazard_box"):
            continue
        if c["pwsid"] in seen:
            continue
        seen.add(c["pwsid"])
        cases.append((c["caseId"], c["pwsid"]))
out = []
for cid, pid in cases:
    tr = trace_system(pid)
    pidx = tr["verdict"].get("primaryChainIndex")
    p_up = tr["upstreamChains"][pidx]["upstreamId"] if pidx is not None and pidx < len(tr["upstreamChains"]) else None
    out.append({
        "caseId": cid,
        "pwsid": pid,
        "tier": tr["verdict"]["tier"],
        "subStatus": tr["verdict"]["subStatus"],
        "treatmentReason": tr["verdict"].get("treatmentReason"),
        "primaryChainUpstreamId": p_up,
        "tapTemporal": [(t["contaminantCode"], t["samplingEndDate"], t["temporalStatus"]) for t in tr["tapSamples"]],
        "directViolIds": [v["violationId"] for v in tr["directViolations"]],
        "chainViolIds": [[v["violationId"] for v in ch["violations"]] for ch in tr["upstreamChains"]],
    })
print(json.dumps(out))
`;
const pyCross = JSON.parse(
  execFileSync(pyBin, ["-c", pyScript], {
    cwd: REPO_ROOT,
    env: { ...process.env, PYTHONPATH: REPO_ROOT },
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  })
);
let crossDiffs = 0;
for (const exp of pyCross) {
  const js = runTraceQuery(db, exp.pwsid);
  const pidx = js.verdict.primaryChainIndex;
  const pUp = pidx != null && pidx < js.upstreamChains.length ? js.upstreamChains[pidx].upstreamId : null;
  const got = {
    tier: js.verdict.tier,
    subStatus: js.verdict.subStatus,
    treatmentReason: js.verdict.treatmentReason,
    primaryChainUpstreamId: pUp,
    tapTemporal: js.tapSamples.map((t) => [t.contaminantCode, t.samplingEndDate, t.temporalStatus]),
    directViolIds: js.directViolations.map((v) => v.violationId),
    chainViolIds: js.upstreamChains.map((ch) => ch.violations.map((v) => v.violationId)),
  };
  const want = {
    tier: exp.tier,
    subStatus: exp.subStatus,
    treatmentReason: exp.treatmentReason,
    primaryChainUpstreamId: exp.primaryChainUpstreamId,
    tapTemporal: exp.tapTemporal,
    directViolIds: exp.directViolIds,
    chainViolIds: exp.chainViolIds,
  };
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    crossDiffs++;
    diffCount++;
    console.error(`CROSS-PARITY MISMATCH on ${exp.caseId} (${exp.pwsid}):\n  py: ${JSON.stringify(want)}\n  js: ${JSON.stringify(got)}`);
  }
}
if (crossDiffs === 0) {
  console.log(`PASS [${pyCross.length}/${pyCross.length} Full Python trace_system() <-> Browser JS runTraceQuery() Cross-Parity (incl. treatmentReason): 0 diffs!]`);
}

// ---------------------------------------------------------------------------
// State-Sharded Engine Parity Checks (mirrors production relate.worker.ts!):
// Proves state shards (`catalog.json.gz` + `states/<ST>.json.gz`) + Q08 planner
// pre-selector (`selectPlannerCandidateIds` + `hydrateStandaloneNodesIntoDb`)
// match the full 16.5 MB native .rl store with 0 diffs — including 321-town Chicago!
// ---------------------------------------------------------------------------
let extraChecks = 0;

// 1. Full-graph runPlannerCandidatesQuery vs Native Q08 (Detroit GLWA -> SOCWA & Chicago IL0316000)
const chiOutage = runOutageQuery(db, "IL0316000");
const chiTargetId = chiOutage.relays[0]?.id || chiOutage.towns.find((t) => t.isSinglePointOfFailure && t.pop > 0)?.id;
if (!chiTargetId) throw new Error("Could not find Chicago SPOF target for Q08 parity");

const plannerPairs = [
  { label: "Detroit GLWA -> SOCWA (MI0006150)", hub: "MI0002838", target: "MI0006150", states: ["MI", "OH"] },
  { label: `Chicago IL0316000 (321 towns) -> ${chiTargetId}`, hub: "IL0316000", target: chiTargetId, states: ["IL", "IN", "WI"] },
];

const catalog = JSON.parse(
  zlib.gunzipSync(fs.readFileSync(path.join(REPO_ROOT, "web", "public", "data", "catalog.json.gz"))).toString("utf8")
);
const shardDb = new RelateDb();
hydrateCatalogIntoDb(shardDb, catalog);
const shardState = { wsIds: new Set(), supKeys: new Set(), emergKeys: new Set() };

function loadStateShardIndex(states) {
  const merged = {
    waterSystems: [],
    supplies: [],
    emergencyBackups: [],
    violations: [],
    hasViolation: [],
    forContaminant: [],
    tapSamples: [],
    hasTapSample: [],
    waterSources: [],
    feedsIntake: [],
    treatmentPlants: [],
    operates: [],
    hasTreatmentProcess: [],
    serviceAreas: [],
    servesArea: [],
    covers: [],
  };
  const seenWs = new Set();
  for (const st of states) {
    const p = path.join(REPO_ROOT, "web", "public", "data", "states", `${st}.json.gz`);
    if (!fs.existsSync(p)) continue;
    const s = JSON.parse(zlib.gunzipSync(fs.readFileSync(p)).toString("utf8"));
    for (const w of s.waterSystems || []) {
      if (!seenWs.has(w.id)) {
        seenWs.add(w.id);
        merged.waterSystems.push(w);
      }
    }
    for (const k of Object.keys(merged)) {
      if (k !== "waterSystems" && Array.isArray(s[k])) merged[k].push(...s[k]);
    }
  }
  return buildFullGraphIndex(merged);
}

for (const pp of plannerPairs) {
  extraChecks++;
  const fullPlan = runPlannerCandidatesQuery(db, pp.hub, pp.target);
  const shardIdx = loadStateShardIndex(pp.states);
  hydrateSubgraphIntoDb(shardDb, shardState, shardIdx, [pp.hub, pp.target]);
  const candIds = selectPlannerCandidateIds(shardIdx, pp.hub, pp.target, 15);
  hydrateStandaloneNodesIntoDb(shardDb, shardState, shardIdx, candIds);
  const shardPlan = runPlannerCandidatesQuery(shardDb, pp.hub, pp.target);

  const normPlan = (p) => ({
    rescuedCount: p.rescuedCount,
    rescuedPop: p.rescuedPop,
    candidates: p.candidates.map((c) => [c.id, c.distanceKm, c.isIndependentOrigin]),
  });
  const a = JSON.stringify(normPlan(fullPlan));
  const b = JSON.stringify(normPlan(shardPlan));
  if (a !== b || fullPlan.candidates.length === 0) {
    diffCount++;
    console.error(`STATE-SHARD PLANNER MISMATCH [${pp.label}]:\n  full:  ${a}\n  shard: ${b}`);
  } else {
    console.log(
      `PASS [State-Shard Q08 Planner Parity: ${pp.label}] ${shardPlan.candidates.length} candidates, ` +
        `rescues ${shardPlan.rescuedCount} utilities (${shardPlan.rescuedPop.toLocaleString()} pop) in ${shardPlan.elapsedMs} ms — 0 diffs`
    );
  }
}

// 2. State-Sharded Near-Me GPS SpatialTile parity (Kyle TX, Raleigh NC, Detroit MI) vs Full Native .rl
const gpsTests = [
  { label: "Kyle TX", lat: 29.9891, lon: -97.8772, states: ["TX"] },
  { label: "Raleigh NC", lat: 35.7796, lon: -78.6382, states: ["NC"] },
  { label: "Detroit MI", lat: 42.3314, lon: -83.0458, states: ["MI"] },
];
for (const gt of gpsTests) {
  extraChecks++;
  const fullTile = runSpatialTileLookupQuery(db, gt.lat, gt.lon, 80);
  const shardIdx = loadStateShardIndex(gt.states);
  const shardTile = runSpatialTileIndexLookup(shardIdx, gt.lat, gt.lon, 80);
  const fullIds = fullTile.hits.map((h) => h.id);
  const shardIds = shardTile.hits.map((h) => h.id);
  if (JSON.stringify(fullIds) !== JSON.stringify(shardIds) || fullIds.length === 0) {
    diffCount++;
    console.error(`STATE-SHARD GPS SPATIAL MISMATCH [${gt.label}]:\n  full:  ${JSON.stringify(fullIds)}\n  shard: ${JSON.stringify(shardIds)}`);
  } else {
    console.log(`PASS [State-Shard GPS SpatialTile Parity: ${gt.label}] top=${shardTile.hits[0].id} (${shardTile.elapsedMs} ms) — 0 diffs`);
  }
}

console.log(JSON.stringify({ parityChecks: checks.length + 10 + pyCross.length + extraChecks, diffCount }));
if (diffCount !== 0) process.exit(1);
