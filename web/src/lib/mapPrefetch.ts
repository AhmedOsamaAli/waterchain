// Lightweight (<1 KB) post-FCP parallel prefetch of Positron style JSON (~30 KB) &
// verdict-aligned 5-byte binary us-dots.bin (~58 KB gzip) so they arrive in parallel
// with lazy-loaded maplibre-gl without delaying First Contentful Paint!

let cachedPositronStyle: any = null;
let positronPromise: Promise<any | null> | null = null;

export function getCachedPositronStyle(): any | null {
  return cachedPositronStyle;
}

export function fetchPositronStyle(timeoutMs = 7000, forceFresh = false): Promise<any | null> {
  if (!forceFresh && cachedPositronStyle) return Promise.resolve(cachedPositronStyle);
  if (!forceFresh && positronPromise) return positronPromise;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const p = fetch("https://tiles.openfreemap.org/styles/positron", { signal: ctrl.signal })
    .then((r) => {
      clearTimeout(timer);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })
    .then((styleJson) => {
      cachedPositronStyle = styleJson;
      return styleJson;
    })
    .catch(() => {
      clearTimeout(timer);
      if (positronPromise === p) positronPromise = null;
      return null;
    });
  if (!forceFresh) positronPromise = p;
  return p;
}

let cachedUsDotsGeoJson: GeoJSON.FeatureCollection | null = null;
let usDotsPromise: Promise<GeoJSON.FeatureCollection | null> | null = null;

export function getCachedUsDotsGeoJson(): GeoJSON.FeatureCollection | null {
  return cachedUsDotsGeoJson;
}

export function fetchUsDotsGeoJson(): Promise<GeoJSON.FeatureCollection | null> {
  if (cachedUsDotsGeoJson) return Promise.resolve(cachedUsDotsGeoJson);
  if (usDotsPromise) return usDotsPromise;
  usDotsPromise = fetch(`${import.meta.env.BASE_URL}data/us-dots.bin`, { priority: "high" } as RequestInit)
    .then((r) => (r.ok ? r.arrayBuffer() : null))
    .then((buf) => {
      if (!buf || buf.byteLength < 29) return null;
      const dv = new DataView(buf);
      if (
        dv.getUint8(0) === 0x57 &&
        dv.getUint8(1) === 0x43 &&
        dv.getUint8(2) === 0x44 &&
        dv.getUint8(3) === 0x32
      ) {
        const count = dv.getUint32(4, true);
        const lonMin = dv.getFloat32(8, true);
        const lonSpan = dv.getFloat32(12, true);
        const latMin = dv.getFloat32(16, true);
        const latSpan = dv.getFloat32(20, true);
        const maxRecs = Math.min(count, Math.floor((buf.byteLength - 24) / 5));
        const features: GeoJSON.Feature[] = new Array(maxRecs);
        for (let i = 0; i < maxRecs; i++) {
          const off = 24 + i * 5;
          const lon = lonMin + (dv.getUint16(off, true) / 65535) * lonSpan;
          const lat = latMin + (dv.getUint16(off + 2, true) / 65535) * latSpan;
          features[i] = {
            type: "Feature",
            geometry: { type: "Point", coordinates: [lon, lat] },
            properties: { r: dv.getUint8(off + 4) },
          };
        }
        cachedUsDotsGeoJson = { type: "FeatureCollection", features };
        return cachedUsDotsGeoJson;
      }
      return null;
    })
    .catch(() => null);
  return usDotsPromise;
}

import { prefetchFastSearchIndex } from "./fastSearch";
import { relateClient } from "./relateClient";

export function prefetchMapAssetsAfterPaint(): void {
  if (typeof window === "undefined") return;
  void fetchPositronStyle(7000);
  void prefetchFastSearchIndex();
  // Start Relate WASM worker right after tiny 58 KB us-dots.bin lands (do NOT stall behind
  // 460 KB search-index.json.gz or 2.6 MB OpenFreeMap vector tiles on Mobile 4G!).
  void fetchUsDotsGeoJson().finally(() => {
    relateClient.warmup();
  });
}
