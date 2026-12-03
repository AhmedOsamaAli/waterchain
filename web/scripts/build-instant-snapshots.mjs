#!/usr/bin/env node
/**
 * Deterministically pre-renders compact verified Relate WASM snapshots (`web/public/data/instant-snapshots.json`)
 * directly from `web/public/data/waterchain-wasm.json.gz` using the EXACT production `relateEngine.mjs`.
 *
 * Gives <50 ms instant rendering on Mobile 4G for:
 *   - Tab 3 National Audit top-25 `pop=0` blindspots (down from 5.3s on 4G!)
 *   - 6 featured Tab 1 starter traces (Kyle TX, Howard County MD, Sacramento CA, Miami-Dade FL, Galveston TX, Detroit/Royal Oak MI)
 *   - 3 national Tab 2 outage hubs (Detroit GLWA, SoCal MWD, Chicago IL)
 * While `@relate/relate-wasm` continues to run live for all 18,593 US systems, clicks, searches, disaster boxes & Live Cypher.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { initSync, RelateDb } from "../node_modules/@relate/relate-wasm/relate.js";
import {
  buildFullGraphIndex,
  hydrateCatalogIntoDb,
  hydrateSubgraphIntoDb,
  runBlindspotsQuery,
  runOutageQuery,
  runTraceQuery,
} from "../src/workers/relateEngine.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");
const WASM_BIN = path.join(WEB_ROOT, "node_modules", "@relate", "relate-wasm", "relate_bg.wasm");
const WASM_GZ = path.join(WEB_ROOT, "public", "data", "waterchain-wasm.json.gz");
const OUT_GZ = path.join(WEB_ROOT, "public", "data", "instant-snapshots.json.gz");
const OLD_JSON = path.join(WEB_ROOT, "public", "data", "instant-snapshots.json");

const FEATURED_TRACES = [
  "TX1050002", // Kyle, TX (2-hop TTHM)
  "MI0006160", // Royal Oak / Detroit, MI (GLWA pop=0)
  "MD0130002", // Howard County / Columbia, MD (false-'Y' trap)
  "CA3410010", // Sacramento Rosemont, CA (OPEN LCR + PFOS)
  "FL4130871", // Miami-Dade, FL (PFOS 33 ppt)
  "TX0840003", // Galveston, TX (Targeted treatment)
];

const FEATURED_OUTAGES = [
  "MI0002838", // Detroit GLWA (115 towns)
  "CA1910087", // SoCal MWD (116 towns)
  "IL0316000", // Chicago IL (321 towns)
];

const t0 = performance.now();
initSync({ module: fs.readFileSync(WASM_BIN) });
const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(WASM_GZ)).toString("utf8"));
const fullIdx = buildFullGraphIndex(raw);
const db = new RelateDb();
hydrateCatalogIntoDb(db, raw);

const state = { wsIds: new Set(), supKeys: new Set(), emergKeys: new Set() };
hydrateSubgraphIntoDb(db, state, fullIdx, [
  ...FEATURED_TRACES,
  ...FEATURED_OUTAGES,
  ...fullIdx.pop0ViolatingIds,
]);

const meta = {
  submissionQuarter: raw.submissionQuarter || "2026Q3",
  sourceHashes: raw.sourceHashes || {},
};

const traces = {};
for (const pid of FEATURED_TRACES) {
  traces[pid] = runTraceQuery(db, pid, meta);
}

const outages = {};
for (const hid of FEATURED_OUTAGES) {
  outages[hid] = runOutageQuery(db, hid);
}

const blindspots = runBlindspotsQuery(db);

const payload = {
  version: 1,
  submissionQuarter: meta.submissionQuarter,
  traces,
  outages,
  blindspots,
};

const jsonStr = JSON.stringify(payload);
const gzBuf = zlib.gzipSync(Buffer.from(jsonStr, "utf8"), { level: 9 });
fs.writeFileSync(OUT_GZ, gzBuf);
if (fs.existsSync(OLD_JSON)) fs.unlinkSync(OLD_JSON);
console.log(
  `Wrote ${path.relative(WEB_ROOT, OUT_GZ)}: ${(jsonStr.length / 1024).toFixed(1)} KB raw / ` +
    `${(gzBuf.length / 1024).toFixed(1)} KB gzip in ${(performance.now() - t0).toFixed(0)} ms ` +
    `(${FEATURED_TRACES.length} traces, ${FEATURED_OUTAGES.length} outages, ${blindspots.rows.length} blindspots)`
);
