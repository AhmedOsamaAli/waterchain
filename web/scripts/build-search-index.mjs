#!/usr/bin/env node
/**
 * Builds the ultra-compact pre-gzipped 50-state search index (`web/public/data/search-index.json.gz`)
 * directly from `web/public/data/waterchain-wasm.json.gz`.
 *
 * Compact tuple format per utility (zero repeated JSON keys, zero duplicate lat/lon bytes,
 * pre-sorted descending by population -> ~380 KB gzip ALWAYS, even on local vite preview!):
 *   [id, name, city, state, zip5, pop, primarySource, servedShort?]
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");
const WASM_GZ = path.join(WEB_ROOT, "public", "data", "waterchain-wasm.json.gz");
const OUT_GZ = path.join(WEB_ROOT, "public", "data", "search-index.json.gz");
const OLD_JSON = path.join(WEB_ROOT, "public", "data", "search-index.json");

const t0 = performance.now();
const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(WASM_GZ)).toString("utf8"));

const saById = new Map();
for (const sa of raw.serviceAreas || []) {
  if (sa?.id && sa?.name) saById.set(sa.id, String(sa.name).trim());
}

const extraAreasByWs = new Map();
for (const edge of raw.servesArea || []) {
  const wsId = Array.isArray(edge) ? edge[0] : edge?.wsId;
  const saId = Array.isArray(edge) ? edge[1] : edge?.saId;
  const label = saId ? saById.get(saId) : undefined;
  if (wsId && label) {
    let set = extraAreasByWs.get(wsId);
    if (!set) {
      set = new Set();
      extraAreasByWs.set(wsId, set);
    }
    set.add(label);
  }
}

const rows = [];
for (const w of raw.waterSystems || []) {
  const id = String(w.id || "");
  const name = String(w.name || "").trim();
  const city = String(w.city || "").trim();
  const state = String(w.state || "").trim().toUpperCase();
  const zip5 = String(w.zip || "").trim().slice(0, 5);
  const pop = Number(w.pop || 0);
  const primarySource = String(w.primarySource || "");

  const nameUp = name.toUpperCase();
  const cityUp = city.toUpperCase();
  const seen = new Set();
  if (cityUp) seen.add(cityUp);
  if (zip5) seen.add(zip5);

  const servedParts = [];
  let servedLen = 0;
  const addPart = (rawStr) => {
    for (const part of String(rawStr || "").split(/[,;|]+/)) {
      const p = part.replace(/-\d{3,4}$/, "").trim();
      if (!p || p.length < 2) continue;
      const up = p.toUpperCase();
      if (seen.has(up) || (up.length > 3 && nameUp.includes(up))) continue;
      seen.add(up);
      if (servedLen + p.length + 1 > 96) continue;
      servedParts.push(p);
      servedLen += p.length + 1;
    }
  };
  addPart(w.servedCities);
  addPart(w.servedZips);
  const extras = extraAreasByWs.get(id);
  if (extras) {
    for (const label of extras) addPart(label);
  }

  const tuple = [id, name, city, state, zip5, pop, primarySource];
  if (servedParts.length > 0) tuple.push(servedParts.join(" "));
  rows.push(tuple);
}

rows.sort((a, b) => b[5] - a[5]);

const jsonStr = JSON.stringify({ v: 2, n: rows.length, rows });
const gzBuf = zlib.gzipSync(Buffer.from(jsonStr, "utf8"), { level: 9 });
fs.writeFileSync(OUT_GZ, gzBuf);
if (fs.existsSync(OLD_JSON)) fs.unlinkSync(OLD_JSON);

console.log(
  `Wrote ${path.relative(WEB_ROOT, OUT_GZ)}: ${rows.length} systems | ` +
    `${(jsonStr.length / 1024).toFixed(1)} KB raw / ${(gzBuf.length / 1024).toFixed(1)} KB gz ` +
    `in ${(performance.now() - t0).toFixed(0)} ms`
);
