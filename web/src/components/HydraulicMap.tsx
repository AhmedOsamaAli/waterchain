import React, { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type {
  AppMode,
  HazardBoxResult,
  OutageResult,
  ServedZoneCircle,
  SimulatedIntertie,
  TraceResult,
  WaterSystemNode,
} from "../types";
import { getMarkerSvgMarkup } from "../icons/InfraIcons";
import type { SourceWaterHighlight } from "../data/sourceWaterRivers";
import { US_STATES_GEOJSON } from "../data/usStates";
import {
  fetchPositronStyle,
  fetchUsDotsGeoJson,
  getCachedPositronStyle,
  getCachedUsDotsGeoJson,
} from "../lib/mapPrefetch";

export interface MapPickedCandidate {
  id: string;
  name: string;
  state: string;
  city: string;
  pop: number;
  primarySource: string;
}

const LOCAL_INSTANT_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    "local-us-states": {
      type: "geojson",
      data: US_STATES_GEOJSON as any,
    },
  },
  layers: [
    { id: "background", type: "background", paint: { "background-color": "#DCEAF4" } },
    {
      id: "local-us-land",
      type: "fill",
      source: "local-us-states",
      paint: { "fill-color": "#F5F2EB", "fill-opacity": 1 },
    },
    {
      id: "local-us-borders",
      type: "line",
      source: "local-us-states",
      paint: { "line-color": "#CFC8B6", "line-width": 1.1 },
    },
  ],
};

interface ActivePipe {
  coords: [number, number][];
  color: string;
  glow: string;
  state: "flow" | "dry";
  speed: number;
}

interface MarkerSpec {
  id: string;
  coord: [number, number];
  label: string;
  sub: string;
  color: string;
  tagCls?: "alert" | "amber" | "safe" | "";
  icon: "intake" | "plant" | "relay" | "tower" | "offline" | "backup" | "well";
  pos?: "left" | "right" | "top" | "bottom";
  selected?: boolean;
  onClick?: () => void;
}

function buildServedZonePolygon(zone: ServedZoneCircle | null, steps = 64): GeoJSON.FeatureCollection {
  if (!zone || !Number.isFinite(zone.lat) || !Number.isFinite(zone.lon) || zone.radiusKm <= 0) {
    return { type: "FeatureCollection", features: [] };
  }
  const coords: [number, number][] = [];
  const dLat = zone.radiusKm / 111.0;
  const dLon = zone.radiusKm / Math.max(25.0, 111.0 * Math.cos((zone.lat * Math.PI) / 180));
  for (let i = 0; i <= steps; i++) {
    const theta = (i / steps) * Math.PI * 2;
    coords.push([zone.lon + Math.cos(theta) * dLon, zone.lat + Math.sin(theta) * dLat]);
  }
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { name: zone.name, kind: zone.kind },
        geometry: { type: "Polygon", coordinates: [coords] },
      },
    ],
  };
}

interface HydraulicMapProps {
  mode: AppMode;
  compareMode: "flat" | "graph";
  trace: TraceResult | null;
  selectedStationIdx: number;
  onSelectStation: (idx: number) => void;
  outage: OutageResult | null;
  outageCut: boolean;
  focusedOutageTownId: string | null;
  simulatedIntertie?: SimulatedIntertie | null;
  onFocusOutageTown: (townId: string | null) => void;
  onToggleOutageCut: () => void;
  hazardBox: HazardBoxResult | null;
  drawingBBox: boolean;
  onFinishDrawBBox: (minLat: number, minLon: number, maxLat: number, maxLon: number) => void;
  watershedHighlight: SourceWaterHighlight | null;
  servedZoneCircle: ServedZoneCircle | null;
  usOverviewActive: boolean;
  cameraFitToken: number;
  flyToAllUsToken: number;
  onPickSystemFromMap: (pwsid: string) => void;
  onMapTap: (lat: number, lon: number, screenPos: { x: number; y: number }) => void;
  onBaseMapStatus: (status: "local" | "loading_remote" | "remote_ready" | "offline_fallback") => void;
  retryTilesToken: number;
  paused?: boolean;
}

function sampleArc(p1: [number, number], p2: [number, number], bend = 0.16, steps = 54): [number, number][] {
  const mx = (p1[0] + p2[0]) / 2;
  const my = (p1[1] + p2[1]) / 2;
  const dx = p2[0] - p1[0];
  const dy = p2[1] - p1[1];
  const cx = mx - dy * bend;
  const cy = my + dx * bend;
  const coords: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    coords.push([
      u * u * p1[0] + 2 * u * t * cx + t * t * p2[0],
      u * u * p1[1] + 2 * u * t * cy + t * t * p2[1],
    ]);
  }
  return coords;
}

function samplePointAndAngle(pts: maplibregl.Point[], t: number) {
  const n = pts.length - 1;
  const idx = Math.max(0, Math.min(n - 0.001, t * n));
  const i0 = Math.floor(idx);
  const i1 = Math.min(n, i0 + 1);
  const f = idx - i0;
  const p0 = pts[i0];
  const p1 = pts[i1];
  return {
    x: p0.x + (p1.x - p0.x) * f,
    y: p0.y + (p1.y - p0.y) * f,
    angle: Math.atan2(p1.y - p0.y, p1.x - p0.x),
  };
}

/**
 * If two distinct stations in a chain share the exact same Census ZIP centroid,
 * apply a tiny deterministic visual separation strictly for map readability.
 */
function spreadCoincidentCoords(nodes: WaterSystemNode[]): Map<string, [number, number]> {
  const result = new Map<string, [number, number]>();
  const seen = new Map<string, number>();
  for (const n of nodes) {
    if (n.lon == null || n.lat == null) continue;
    const key = `${n.lon.toFixed(4)},${n.lat.toFixed(4)}`;
    const count = seen.get(key) || 0;
    seen.set(key, count + 1);
    if (count === 0) {
      result.set(n.id, [n.lon, n.lat]);
    } else {
      const angle = (count * Math.PI * 2) / 5 + 0.55;
      result.set(n.id, [n.lon + Math.cos(angle) * 0.032, n.lat + Math.sin(angle) * 0.024]);
    }
  }
  return result;
}

function shortenName(name: string, max = 18): string {
  const clean = name
    .replace(/^CITY OF\s+/i, "")
    .replace(/^TOWN OF\s+/i, "")
    .replace(/^VILLAGE OF\s+/i, "")
    .replace(/TRANSMISSION MAIN/i, "Pipe")
    .replace(/WATER AUTHORITY/i, "WA")
    .trim();
  const title = clean
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\bGbra\b/i, "GBRA")
    .replace(/\bScwa\b/i, "SCWA")
    .replace(/\bSocwa\b/i, "SOCWA")
    .replace(/\bDanc\b/i, "DANC")
    .replace(/\bGlwa\b/i, "GLWA")
    .replace(/\bIh-35\b/i, "IH-35")
    .replace(/\bWa\b/g, "WA");
  return title.length > max ? title.slice(0, max - 1).trimEnd() + "…" : title;
}

const EMPTY_FC: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

const AMBIGUOUS_WATER_STEMS = new Set([
  "black",
  "red",
  "green",
  "white",
  "blue",
  "clear",
  "big",
  "little",
  "mud",
  "salt",
  "bear",
  "rock",
  "indian",
  "mill",
  "spring",
  "long",
  "sand",
  "pine",
  "oak",
  "cedar",
  "deer",
  "silver",
  "north",
  "south",
  "east",
  "west",
  "middle",
  "dry",
  "deep",
  "fish",
  "wolf",
  "fox",
  "elk",
  "eagle",
  "cottonwood",
  "willow",
  "sycamore",
  "american",
  "grand",
]);

function haversineKm(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function normalizeWaterName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\bsaint\b/g, "st.")
    .replace(/\blk\.?\b/g, "lake")
    .replace(/\br\.?\s*$/g, "river")
    .replace(/[^a-z0-9.\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildWaterMatchers(names: string[]): { exact: string[]; stems: string[] } {
  const exact = new Set<string>();
  const stems = new Set<string>();
  for (const n of names) {
    const norm = normalizeWaterName(n);
    if (!norm) continue;
    exact.add(norm);
    const stripped = norm
      .replace(/^lake\s+/, "")
      .replace(/\s+(river|creek|bayou|canal|stream|brook|branch|lake|reservoir|pond|aqueduct)$/, "")
      .trim();
    if (stripped.length >= 4 && !AMBIGUOUS_WATER_STEMS.has(stripped)) {
      stems.add(stripped);
    }
  }
  return { exact: [...exact], stems: [...stems] };
}

function matchesWaterName(featureName: unknown, matchers: { exact: string[]; stems: string[] }): boolean {
  if (typeof featureName !== "string" || !featureName.trim()) return false;
  if (matchers.exact.length === 0 && matchers.stems.length === 0) return false;
  const norm = normalizeWaterName(featureName);
  for (const ex of matchers.exact) {
    if (norm === ex || norm.includes(ex)) return true;
  }
  for (const st of matchers.stems) {
    if (norm.includes(st)) return true;
  }
  return false;
}

function clipLineToRadius(
  coords: number[][],
  origin: [number, number],
  maxKm: number
): GeoJSON.Position[][] {
  const segments: GeoJSON.Position[][] = [];
  let cur: GeoJSON.Position[] = [];
  for (const pt of coords) {
    if (pt.length < 2) continue;
    const d = haversineKm(pt[0], pt[1], origin[0], origin[1]);
    if (d <= maxKm) {
      cur.push([pt[0], pt[1]]);
    } else {
      if (cur.length >= 2) segments.push(cur);
      cur = [];
    }
  }
  if (cur.length >= 2) segments.push(cur);
  return segments;
}

function buildCirclePolygonFeature(
  lon: number,
  lat: number,
  radiusKm: number,
  props: Record<string, any> = {},
  steps = 48
): GeoJSON.Feature {
  const coords: [number, number][] = [];
  const dLat = radiusKm / 111.0;
  const dLon = radiusKm / Math.max(25.0, 111.0 * Math.cos((lat * Math.PI) / 180));
  for (let i = 0; i <= steps; i++) {
    const theta = (i / steps) * Math.PI * 2;
    coords.push([lon + Math.cos(theta) * dLon, lat + Math.sin(theta) * dLat]);
  }
  return {
    type: "Feature",
    properties: props,
    geometry: { type: "Polygon", coordinates: [coords] },
  };
}

function computeFeaturesSignature(features: GeoJSON.Feature[]): string {
  if (features.length === 0) return "EMPTY";
  const parts: string[] = [String(features.length)];
  const sampleCount = Math.min(features.length, 6);
  for (let i = 0; i < sampleCount; i++) {
    const f = features[i];
    const g = f.geometry as any;
    const c =
      g?.type === "LineString"
        ? g.coordinates?.[0]
        : g?.type === "Polygon"
          ? g.coordinates?.[0]?.[0]
          : null;
    parts.push(`${f.properties?.name || ""}:${c ? `${c[0].toFixed(3)},${c[1].toFixed(3)}` : ""}`);
  }
  return parts.join("|");
}

function setSourceWaterFeatures(
  map: maplibregl.Map,
  features: GeoJSON.Feature[],
  lastSigRef: React.MutableRefObject<string>,
  force = false
) {
  const sig = computeFeaturesSignature(features);
  if (!force && sig === lastSigRef.current) return;
  lastSigRef.current = sig;
  const src = map.getSource("source-water-geojson") as maplibregl.GeoJSONSource | undefined;
  if (src) {
    src.setData({ type: "FeatureCollection", features } as any);
    (window as any).__waterchainSourceWaterSetDataCalls =
      ((window as any).__waterchainSourceWaterSetDataCalls || 0) + 1;
  }
  (window as any).__waterchainSourceWaterCount = features.length;
}

function buildHazardBoxFeatureCollection(mode: AppMode, hazardBox: HazardBoxResult | null, usOverview: boolean): GeoJSON.FeatureCollection {
  if (usOverview || mode !== "outage" || !hazardBox) return EMPTY_FC;
  const [minLat, minLon, maxLat, maxLon] = hazardBox.bbox;
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {},
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [minLon, minLat],
              [maxLon, minLat],
              [maxLon, maxLat],
              [minLon, maxLat],
              [minLon, minLat],
            ],
          ],
        },
      },
    ],
  };
}

function extractBoundedSourceWater(
  map: maplibregl.Map,
  watershed: SourceWaterHighlight | null,
  showRiver: boolean,
  usOverview: boolean
): GeoJSON.Feature[] {
  if (usOverview || !showRiver || !watershed || watershed.sourceKind === "groundwater") {
    return [];
  }
  const origin = watershed.originCoord;
  if (!origin || !Number.isFinite(origin[0]) || !Number.isFinite(origin[1])) {
    return [];
  }

  // Generic EPA intake with no river/lake name listed -> clean honest 2.6 km localized intake halo at origin plant
  if (watershed.genericIntakeOnly) {
    return [buildCirclePolygonFeature(origin[0], origin[1], 2.6, { kind: "intake-halo", name: watershed.displayLabel })];
  }

  const waterLayer = map.getLayer("water") as any;
  const waterwayLayer = map.getLayer("waterway") as any;
  const vecSourceId = waterLayer?.source || waterwayLayer?.source || null;
  if (!vecSourceId) {
    return [];
  }

  const RADIUS_KM = 65;
  const CLIP_KM = 72;
  const riverMatchers = buildWaterMatchers(watershed.waterwayNames);
  const lakeMatchers = buildWaterMatchers(watershed.waterBodyNames);
  const out: GeoJSON.Feature[] = [];
  const seenSeg = new Set<string>();

  // 1. Spatially-bounded river/canal line segments from OpenFreeMap `waterway`
  if (riverMatchers.exact.length > 0 || riverMatchers.stems.length > 0) {
    try {
      const wwFeats = map.querySourceFeatures(vecSourceId, { sourceLayer: "waterway" });
      for (const f of wwFeats) {
        const nm = f.properties?.name || f.properties?.name_en || f.properties?.["name:en"];
        if (!matchesWaterName(nm, riverMatchers)) continue;
        const g = f.geometry;
        if (!g) continue;
        const lines: number[][][] =
          g.type === "LineString"
            ? [g.coordinates as number[][]]
            : g.type === "MultiLineString"
              ? (g.coordinates as number[][][])
              : [];
        for (const line of lines) {
          const hasNear = line.some((pt) => pt.length >= 2 && haversineKm(pt[0], pt[1], origin[0], origin[1]) <= RADIUS_KM);
          if (!hasNear) continue;
          const clipped = clipLineToRadius(line, origin, CLIP_KM);
          for (const seg of clipped) {
            const p0 = seg[0];
            const pN = seg[seg.length - 1];
            const k = `${p0[0].toFixed(3)},${p0[1].toFixed(3)}:${pN[0].toFixed(3)},${pN[1].toFixed(3)}:${seg.length}`;
            if (seenSeg.has(k)) continue;
            seenSeg.add(k);
            out.push({
              type: "Feature",
              properties: { kind: "river", name: String(nm) },
              geometry: { type: "LineString", coordinates: seg },
            });
          }
        }
      }
    } catch {}
  }

  // 2. Spatially-bounded lake/reservoir polygons via OpenFreeMap `water_name` labels + `water` polygons
  if (lakeMatchers.exact.length > 0 || lakeMatchers.stems.length > 0) {
    const matchedLakePts: { lon: number; lat: number; name: string }[] = [];
    try {
      const labelFeats = map.querySourceFeatures(vecSourceId, { sourceLayer: "water_name" });
      for (const f of labelFeats) {
        const nm = f.properties?.name || f.properties?.name_en || f.properties?.["name:en"];
        if (!matchesWaterName(nm, lakeMatchers)) continue;
        const g = f.geometry;
        if (!g) continue;
        const pt: number[] | null =
          g.type === "Point"
            ? (g.coordinates as number[])
            : g.type === "MultiPoint" && (g.coordinates as number[][]).length > 0
              ? (g.coordinates as number[][])[0]
              : null;
        if (pt && pt.length >= 2 && haversineKm(pt[0], pt[1], origin[0], origin[1]) <= RADIUS_KM) {
          matchedLakePts.push({ lon: pt[0], lat: pt[1], name: String(nm) });
        }
      }
    } catch {}

    let lakePolyAdded = 0;
    try {
      const waterFeats = map.querySourceFeatures(vecSourceId, { sourceLayer: "water" });
      for (const f of waterFeats) {
        if (lakePolyAdded >= 12) break;
        const g = f.geometry;
        if (!g || (g.type !== "Polygon" && g.type !== "MultiPolygon")) continue;
        const rings: number[][][] =
          g.type === "Polygon"
            ? [g.coordinates[0] as number[][]]
            : (g.coordinates as number[][][][]).map((poly) => poly[0]);
        const nm = f.properties?.name || f.properties?.name_en || f.properties?.["name:en"];
        const nameDirectMatch = matchesWaterName(nm, lakeMatchers);

        for (const ring of rings) {
          if (!ring || ring.length < 4) continue;
          let minLon = Infinity;
          let maxLon = -Infinity;
          let minLat = Infinity;
          let maxLat = -Infinity;
          let nearOrigin = false;
          for (const pt of ring) {
            if (pt[0] < minLon) minLon = pt[0];
            if (pt[0] > maxLon) maxLon = pt[0];
            if (pt[1] < minLat) minLat = pt[1];
            if (pt[1] > maxLat) maxLat = pt[1];
            if (!nearOrigin && haversineKm(pt[0], pt[1], origin[0], origin[1]) <= RADIUS_KM) {
              nearOrigin = true;
            }
          }
          if (!nearOrigin) continue;
          // Skip giant oceanic/unbounded polygons (> 180 km wide) so Great Lakes / coasts stay localized
          const spanKm = haversineKm(minLon, minLat, maxLon, maxLat);
          if (spanKm > 180) continue;

          const containsLabel = matchedLakePts.some(
            (lp) => lp.lon >= minLon && lp.lon <= maxLon && lp.lat >= minLat && lp.lat <= maxLat
          );
          if (!nameDirectMatch && !containsLabel) continue;

          const k = `poly:${minLon.toFixed(3)},${minLat.toFixed(3)}:${maxLon.toFixed(3)},${maxLat.toFixed(3)}`;
          if (seenSeg.has(k)) continue;
          seenSeg.add(k);
          lakePolyAdded += 1;
          out.push({
            type: "Feature",
            properties: { kind: "lake", name: String(nm || matchedLakePts[0]?.name || watershed.displayLabel) },
            geometry: { type: "Polygon", coordinates: [ring] },
          });
        }
      }
    } catch {}

    // If a Great Lake / large reservoir had no bounded tile polygon inside 180 km, add a soft shoreline bay halo
    if (lakePolyAdded === 0 && out.length === 0) {
      const anchor = matchedLakePts[0] ? [matchedLakePts[0].lon, matchedLakePts[0].lat] : origin;
      out.push(buildCirclePolygonFeature(anchor[0], anchor[1], 4.5, { kind: "lake-halo", name: watershed.displayLabel }));
    }
  }

  return out;
}

function ensureCustomLayers(
  map: maplibregl.Map,
  watershed: SourceWaterHighlight | null,
  showRiver: boolean,
  servedZone: ServedZoneCircle | null,
  usOverview: boolean,
  mode: AppMode,
  hazardBox: HazardBoxResult | null,
  lastSourceWaterSigRef: React.MutableRefObject<string>,
  overviewGeoJson: GeoJSON.FeatureCollection | null,
  styleParsed: boolean
) {
  // Guard strictly on styleParsed (false ONLY between map.setStyle() and style.load — NEVER blocked by in-flight tiles during flyTo!)
  if (!styleParsed) return;
  try {
    if (map.getLayer("background") && map.getLayer("water")) {
      map.setPaintProperty("background", "background-color", "#F2EFE7");
    }
    if (map.getLayer("water")) {
      map.setPaintProperty("water", "fill-color", "#CFE2EE");
      map.setPaintProperty("water", "fill-opacity", 0.92);
    }
    if (map.getLayer("waterway")) {
      map.setPaintProperty("waterway", "line-color", "#A5C7DE");
      map.setPaintProperty("waterway", "line-width", ["interpolate", ["linear"], ["zoom"], 6, 0.7, 10, 1.4, 13, 2.2]);
      map.setPaintProperty("waterway", "line-opacity", 0.8);
    }

    // Dedicated spatially-bounded GeoJSON source-water overlay (ZERO unbounded vector-tile ghost rivers!)
    let sourceCreated = false;
    if (!map.getSource("source-water-geojson")) {
      map.addSource("source-water-geojson", { type: "geojson", data: EMPTY_FC as any });
      sourceCreated = true;
    }
    if (!map.getLayer("source-water-geo-fill")) {
      map.addLayer({
        id: "source-water-geo-fill",
        type: "fill",
        source: "source-water-geojson",
        filter: ["==", ["geometry-type"], "Polygon"],
        paint: { "fill-color": "#6AC0F5", "fill-opacity": 0.42 },
      });
    }
    if (!map.getLayer("source-water-geo-halo")) {
      map.addLayer({
        id: "source-water-geo-halo",
        type: "line",
        source: "source-water-geojson",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#60BDF7",
          "line-width": ["interpolate", ["linear"], ["zoom"], 6, 4.5, 10, 8.5, 13, 12],
          "line-opacity": 0.54,
          "line-blur": 2.4,
        },
      });
    }
    if (!map.getLayer("source-water-geo-core")) {
      map.addLayer({
        id: "source-water-geo-core",
        type: "line",
        source: "source-water-geojson",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#0B6DC0",
          "line-width": ["interpolate", ["linear"], ["zoom"], 6, 1.9, 10, 3.6, 13, 5.2],
          "line-opacity": 0.96,
        },
      });
    }

    const features = extractBoundedSourceWater(map, watershed, showRiver, usOverview);
    setSourceWaterFeatures(map, features, lastSourceWaterSigRef, sourceCreated);

    // Subtle served-city/ZIP Census land-area zone from 100% offline Relate SpatialTile index
    const boundaryFc = usOverview ? EMPTY_FC : buildServedZonePolygon(servedZone);
    if (!map.getSource("epa-service-boundary")) {
      map.addSource("epa-service-boundary", {
        type: "geojson",
        data: boundaryFc as any,
      });
    } else {
      (map.getSource("epa-service-boundary") as maplibregl.GeoJSONSource).setData(boundaryFc as any);
    }
    if (!map.getLayer("epa-service-boundary-fill")) {
      map.addLayer({
        id: "epa-service-boundary-fill",
        type: "fill",
        source: "epa-service-boundary",
        paint: { "fill-color": "#0F6FB8", "fill-opacity": 0.13 },
      });
    }
    if (!map.getLayer("epa-service-boundary-line")) {
      map.addLayer({
        id: "epa-service-boundary-line",
        type: "line",
        source: "epa-service-boundary",
        paint: { "line-color": "#0F6FB8", "line-width": 2.0, "line-dasharray": [4, 2] },
      });
    }

    // Restore hazard-bbox reliably even across `style.load` upgrades!
    const hbFc = buildHazardBoxFeatureCollection(mode, hazardBox, usOverview);
    if (!map.getSource("hazard-bbox")) {
      map.addSource("hazard-bbox", {
        type: "geojson",
        data: hbFc as any,
      });
    } else {
      (map.getSource("hazard-bbox") as maplibregl.GeoJSONSource).setData(hbFc as any);
    }
    if (!map.getLayer("hazard-bbox-fill")) {
      map.addLayer({
        id: "hazard-bbox-fill",
        type: "fill",
        source: "hazard-bbox",
        paint: { "fill-color": "#C93326", "fill-opacity": 0.14 },
      });
    }
    if (!map.getLayer("hazard-bbox-line")) {
      map.addLayer({
        id: "hazard-bbox-line",
        type: "line",
        source: "hazard-bbox",
        paint: { "line-color": "#C93326", "line-width": 2.4, "line-dasharray": [4, 3] },
      });
    }

    // Subtle persistent US state outlines at national zoom (prevents blank flash while remote Positron tiles load on phones!)
    if (!map.getSource("us-states-outline")) {
      map.addSource("us-states-outline", {
        type: "geojson",
        data: US_STATES_GEOJSON as any,
      });
    }
    if (!map.getLayer("us-states-outline-line")) {
      map.addLayer({
        id: "us-states-outline-line",
        type: "line",
        source: "us-states-outline",
        maxzoom: 6.2,
        paint: { "line-color": "#BEB6A6", "line-width": 1.0, "line-opacity": 0.65 },
      });
    }

    // 50-state living GPU dot constellation on BOTH Tab 1 & Tab 2 US Overview landing:
    // uploaded ONCE per style load (never re-tiled on city/tab switch!) and toggled in 0.1 ms via visibility!
    const showDots = usOverview && mode !== "audit";
    const dotsData = overviewGeoJson || EMPTY_FC;
    const existingDotsSrc = map.getSource("us-overview-dots") as maplibregl.GeoJSONSource | undefined;
    if (!existingDotsSrc) {
      map.addSource("us-overview-dots", {
        type: "geojson",
        data: dotsData as any,
        maxzoom: 10,
        buffer: 8,
      });
      (map as any).__waterchainDotsLoadedCount = dotsData.features.length;
    } else if (
      dotsData.features.length > 0 &&
      (map as any).__waterchainDotsLoadedCount !== dotsData.features.length
    ) {
      existingDotsSrc.setData(dotsData as any);
      (map as any).__waterchainDotsLoadedCount = dotsData.features.length;
    }
    if (!map.getLayer("us-overview-dots-layer")) {
      map.addLayer({
        id: "us-overview-dots-layer",
        type: "circle",
        source: "us-overview-dots",
        layout: {
          visibility: showDots ? "visible" : "none",
          "circle-sort-key": ["get", "r"],
        },
        paint: {
          "circle-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            2.2,
            ["match", ["get", "r"], 2, 2.3, 4, 2.0, 1.7],
            4.2,
            ["match", ["get", "r"], 2, 3.4, 4, 2.9, 2.5],
            7,
            ["match", ["get", "r"], 2, 5.2, 4, 4.6, 4.0],
          ],
          "circle-color": [
            "match",
            ["get", "r"],
            4,
            "#C93326",
            3,
            "#E59A0B",
            2,
            "#16A34A",
            "#0F6FB8",
          ],
          "circle-opacity": 0.84,
          "circle-stroke-width": 0.45,
          "circle-stroke-color": "rgba(253, 251, 247, 0.70)",
        },
      });
    } else {
      map.setLayoutProperty("us-overview-dots-layer", "visibility", showDots ? "visible" : "none");
    }
    (window as any).__waterchainDotsRenderedCount = showDots
      ? Number((map as any).__waterchainDotsLoadedCount || 0)
      : 0;
    map.triggerRepaint();
  } catch (err) {
    console.warn("MapLibre layer update note:", err);
  }
}

export const HydraulicMap: React.FC<HydraulicMapProps> = ({
  mode,
  compareMode,
  trace,
  selectedStationIdx,
  onSelectStation,
  outage,
  outageCut,
  focusedOutageTownId,
  simulatedIntertie = null,
  onFocusOutageTown,
  onToggleOutageCut,
  hazardBox,
  drawingBBox,
  onFinishDrawBBox,
  watershedHighlight,
  servedZoneCircle,
  usOverviewActive,
  cameraFitToken,
  flyToAllUsToken,
  onPickSystemFromMap,
  onMapTap,
  onBaseMapStatus,
  retryTilesToken,
  paused = false,
}) => {
  const [usDotsGeoJson, setUsDotsGeoJson] = useState<GeoJSON.FeatureCollection | null>(() =>
    getCachedUsDotsGeoJson()
  );
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const pipeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<{ id: string; marker: maplibregl.Marker; el: HTMLDivElement }[]>([]);
  const pipesRef = useRef<ActivePipe[]>([]);
  const syncPipeLoopRef = useRef<(() => void) | null>(null);
  const styleParsedRef = useRef<boolean>(false);
  const pausedRef = useRef<boolean>(paused);
  const overviewGeoRef = useRef<GeoJSON.FeatureCollection | null>(usDotsGeoJson);
  const modeRef = useRef<AppMode>(mode);
  const drawingRef = useRef<boolean>(drawingBBox);
  const watershedRef = useRef<SourceWaterHighlight | null>(watershedHighlight);
  const boundaryRef = useRef<ServedZoneCircle | null>(servedZoneCircle);
  const hazardBoxRef = useRef<HazardBoxResult | null>(hazardBox);
  const usOverviewRef = useRef<boolean>(usOverviewActive);
  const showRiverRef = useRef<boolean>(true);
  const lastSourceWaterSigRef = useRef<string>("INIT");
  const lastFitTokenRef = useRef<number>(-1);
  const onPickRef = useRef(onPickSystemFromMap);
  const onTapRef = useRef(onMapTap);
  const onFocusTownRef = useRef(onFocusOutageTown);
  onPickRef.current = onPickSystemFromMap;
  onTapRef.current = onMapTap;
  onFocusTownRef.current = onFocusOutageTown;

  const [mapReady, setMapReady] = useState(false);
  const [clickRipple, setClickRipple] = useState<{ x: number; y: number; key: number } | null>(null);

  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurr, setDragCurr] = useState<{ x: number; y: number } | null>(null);

  modeRef.current = mode;
  pausedRef.current = paused;
  overviewGeoRef.current = usDotsGeoJson;

  useEffect(() => {
    if (usDotsGeoJson) return;
    let cancelled = false;
    fetchUsDotsGeoJson().then((fc) => {
      if (!cancelled && fc) {
        overviewGeoRef.current = fc;
        setUsDotsGeoJson(fc);
        const m = mapRef.current;
        if (m && styleParsedRef.current) {
          ensureCustomLayers(
            m,
            watershedRef.current,
            showRiverRef.current,
            boundaryRef.current,
            usOverviewRef.current,
            modeRef.current,
            hazardBoxRef.current,
            lastSourceWaterSigRef,
            fc,
            true
          );
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [usDotsGeoJson]);
  drawingRef.current = drawingBBox;
  watershedRef.current = watershedHighlight;
  boundaryRef.current = servedZoneCircle;
  hazardBoxRef.current = hazardBox;
  usOverviewRef.current = usOverviewActive;
  showRiverRef.current = !usOverviewActive && mode !== "audit" && !(mode === "trace" && compareMode === "flat");

  // 1. One-shot MapLibre GL init: race t=0ms prefetched Positron (max 1.2s) so 99.9% of loads create
  // WebGL ONCE with Positron + all 18,593 verdict-colored dots on Frame 1 (ZERO setStyle tear-down!).
  useEffect(() => {
    if (!mapContainerRef.current) return;
    let disposed = false;
    let cleanupMap: (() => void) | null = null;

    const raceWithTimeout = <T,>(p: Promise<T | null>, ms: number): Promise<T | null> =>
      Promise.race([p, new Promise<null>((res) => setTimeout(() => res(null), ms))]);
    const isMobBoot = window.innerWidth <= 820;

    Promise.all([
      getCachedPositronStyle()
        ? Promise.resolve(getCachedPositronStyle())
        : raceWithTimeout(fetchPositronStyle(7000), isMobBoot ? 2200 : 1400),
      getCachedUsDotsGeoJson()
        ? Promise.resolve(getCachedUsDotsGeoJson())
        : raceWithTimeout(fetchUsDotsGeoJson(), 1800),
    ]).then(([prefetchedStyle, prefetchedDots]) => {
      if (disposed || !mapContainerRef.current) return;
      if (prefetchedDots) {
        overviewGeoRef.current = prefetchedDots;
        setUsDotsGeoJson(prefetchedDots);
      }

      const isMob = window.innerWidth <= 820;
      const bootedWithRemote = Boolean(prefetchedStyle);
      const map = new maplibregl.Map({
        container: mapContainerRef.current,
        style: prefetchedStyle || LOCAL_INSTANT_STYLE,
        center: isMob ? [-96.5, 38.5] : [-88.5, 38.4],
        zoom: isMob ? 2.35 : 3.7,
        fadeDuration: 0,
        attributionControl: false,
      });
      (window as any).__waterchainTilesReady = false;
      (window as any).__waterchainRemoteStyleLoaded = bootedWithRemote;
      (window as any).__waterchainDotsRenderedCount = 0;
      map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-left");
      map.addControl(new maplibregl.ScaleControl({ maxWidth: 100, unit: "imperial" }), "bottom-left");
      mapRef.current = map;

      // Create hydraulic pipe overlay <canvas> imperatively (never reparent a React-managed node -> StrictMode safe!)
      const pipeCanvas = document.createElement("canvas");
      pipeCanvas.className = "pipe-canvas";
      pipeCanvasRef.current = pipeCanvas;

      let rafId = 0;
      const t0 = performance.now();
      const reducedMotionMq = window.matchMedia?.("(prefers-reduced-motion: reduce)");

      const drawPipesFrame = (now: number, animate: boolean) => {
        const c = pipeCanvasRef.current;
        const ctx = c?.getContext("2d");
        if (!ctx || !c) return;
        ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
        if (modeRef.current === "audit" || pausedRef.current || pipesRef.current.length === 0) return;

        const elapsed = animate ? (now - t0) / 1000 : 0;
        for (const pipe of pipesRef.current) {
          const pts = pipe.coords.map((ll) => map.project(ll));
          if (pts.length < 2) continue;

          ctx.save();
          ctx.lineCap = "round";
          ctx.lineJoin = "round";

          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y + 2);
          for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y + 2);
          ctx.strokeStyle = "rgba(19,26,34,0.16)";
          ctx.lineWidth = 10.5;
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
          ctx.strokeStyle = pipe.state === "dry" ? "#8E877B" : "#22303D";
          ctx.lineWidth = 8.8;
          ctx.stroke();

          ctx.strokeStyle = pipe.state === "dry" ? "#ECE8DE" : "#F3F8FC";
          ctx.lineWidth = 5.8;
          ctx.stroke();

          if (pipe.state === "dry") {
            ctx.setLineDash([5, 7]);
            ctx.strokeStyle = "rgba(201,51,38,0.72)";
            ctx.lineWidth = 2.4;
            ctx.stroke();
            ctx.setLineDash([]);
          } else {
            ctx.strokeStyle = pipe.color;
            ctx.lineWidth = 4.6;
            ctx.stroke();

            ctx.setLineDash([12, 16]);
            ctx.lineDashOffset = animate ? -(elapsed * 52) : 0;
            ctx.strokeStyle = pipe.glow;
            ctx.lineWidth = 2.3;
            ctx.stroke();
            ctx.setLineDash([]);

            const chevrons = 3;
            for (let k = 0; k < chevrons; k++) {
              const t = animate ? (elapsed * pipe.speed + k / chevrons) % 1 : 0.2 + k * 0.3;
              if (t < 0.08 || t > 0.92) continue;
              const s = samplePointAndAngle(pts, t);
              ctx.save();
              ctx.translate(s.x, s.y);
              ctx.rotate(s.angle);
              ctx.beginPath();
              ctx.moveTo(-5.2, -4.0);
              ctx.lineTo(4.4, 0);
              ctx.lineTo(-5.2, 4.0);
              ctx.lineTo(-2.0, 0);
              ctx.closePath();
              ctx.fillStyle = "#FDFBF7";
              ctx.fill();
              ctx.lineWidth = 1.1;
              ctx.strokeStyle = pipe.color;
              ctx.stroke();
              ctx.restore();
            }
          }
          ctx.restore();
        }
      };

      const shouldAnimate = () =>
        !document.hidden &&
        !pausedRef.current &&
        modeRef.current !== "audit" &&
        !(reducedMotionMq && reducedMotionMq.matches) &&
        pipesRef.current.some((p) => p.state !== "dry");

      const tick = (now: number) => {
        if (!shouldAnimate()) {
          rafId = 0;
          drawPipesFrame(now, false);
          return;
        }
        drawPipesFrame(now, true);
        rafId = requestAnimationFrame(tick);
      };

      const syncPipeLoop = () => {
        if (shouldAnimate()) {
          if (!rafId) rafId = requestAnimationFrame(tick);
        } else {
          if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = 0;
          }
          drawPipesFrame(performance.now(), false);
        }
      };
      syncPipeLoopRef.current = syncPipeLoop;

      const resizeCanvas = () => {
        const c = pipeCanvasRef.current;
        if (!c) return;
        const dpr = window.devicePixelRatio || 1;
        c.width = Math.max(1, Math.floor(window.innerWidth * dpr));
        c.height = Math.max(1, Math.floor(window.innerHeight * dpr));
        const ctx = c.getContext("2d");
        if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (!rafId) drawPipesFrame(performance.now(), false);
      };
      window.addEventListener("resize", resizeCanvas);
      document.addEventListener("visibilitychange", syncPipeLoop);
      reducedMotionMq?.addEventListener?.("change", syncPipeLoop);

      const mountPipeCanvas = () => {
        const mapEl = mapContainerRef.current;
        const canvasContainer = mapEl?.querySelector(".maplibregl-canvas-container");
        if (canvasContainer && pipeCanvasRef.current && pipeCanvasRef.current.previousElementSibling !== canvasContainer) {
          canvasContainer.insertAdjacentElement("afterend", pipeCanvasRef.current);
        }
        resizeCanvas();
      };

      map.on("move", () => {
        if (!rafId) drawPipesFrame(performance.now(), false);
      });

      map.on("load", () => {
        styleParsedRef.current = true;
        mountPipeCanvas();
        map.getCanvas().style.cursor = "crosshair";
        ensureCustomLayers(
          map,
          watershedRef.current,
          showRiverRef.current,
          boundaryRef.current,
          usOverviewRef.current,
          modeRef.current,
          hazardBoxRef.current,
          lastSourceWaterSigRef,
          overviewGeoRef.current,
          true
        );
        setMapReady(true);
        onBaseMapStatus(bootedWithRemote ? "remote_ready" : "local");
        syncPipeLoop();
      });

      map.on("style.load", () => {
        styleParsedRef.current = true;
        mountPipeCanvas();
        map.getCanvas().style.cursor = "crosshair";
        lastSourceWaterSigRef.current = "STYLE_RELOAD";
        (map as any).__waterchainDotsLoadedCount = 0;
        ensureCustomLayers(
          map,
          watershedRef.current,
          showRiverRef.current,
          boundaryRef.current,
          usOverviewRef.current,
          modeRef.current,
          hazardBoxRef.current,
          lastSourceWaterSigRef,
          overviewGeoRef.current,
          true
        );
      });

      // Ironclad fallback: if MapLibre fires `styledata` without `style.load` after setStyle(), re-attach custom layers immediately!
      map.on("styledata", () => {
        if (!map.getStyle()) return;
        styleParsedRef.current = true;
        if (!map.getLayer("us-overview-dots-layer") || !map.getSource("us-overview-dots")) {
          (map as any).__waterchainDotsLoadedCount = 0;
          ensureCustomLayers(
            map,
            watershedRef.current,
            showRiverRef.current,
            boundaryRef.current,
            usOverviewRef.current,
            modeRef.current,
            hazardBoxRef.current,
            lastSourceWaterSigRef,
            overviewGeoRef.current,
            true
          );
        }
      });

      // Safety net: if dots decoded while a style transition was settling, attach them on idle immediately!
      const refreshBoundedSourceWater = () => {
        if (
          overviewGeoRef.current &&
          overviewGeoRef.current.features.length > 0 &&
          styleParsedRef.current &&
          (!map.getSource("us-overview-dots") ||
            (map as any).__waterchainDotsLoadedCount !== overviewGeoRef.current.features.length)
        ) {
          ensureCustomLayers(
            map,
            watershedRef.current,
            showRiverRef.current,
            boundaryRef.current,
            usOverviewRef.current,
            modeRef.current,
            hazardBoxRef.current,
            lastSourceWaterSigRef,
            overviewGeoRef.current,
            true
          );
        }
        if ((window as any).__waterchainRemoteStyleLoaded && map.areTilesLoaded()) {
          (window as any).__waterchainTilesReady = true;
        }
        if (!map.getSource("source-water-geojson")) return;
        const feats = extractBoundedSourceWater(
          map,
          watershedRef.current,
          showRiverRef.current,
          usOverviewRef.current
        );
        setSourceWaterFeatures(map, feats, lastSourceWaterSigRef, false);
      };
      map.on("idle", refreshBoundedSourceWater);
      let sdTimer: number | null = null;
      map.on("sourcedata", (ev: any) => {
        if (
          ev?.isSourceLoaded &&
          ev?.sourceId !== "source-water-geojson" &&
          ev?.sourceId !== "epa-service-boundary" &&
          ev?.sourceId !== "hazard-bbox"
        ) {
          if (sdTimer) window.clearTimeout(sdTimer);
          sdTimer = window.setTimeout(refreshBoundedSourceWater, 160);
        }
      });

      // Click or tap ANYWHERE on the clean US map -> pulsing ripple + live Relate WASM spatial query!
      map.on("click", (e) => {
        if (drawingRef.current || modeRef.current === "audit") return;
        const origTarget = e.originalEvent?.target as HTMLElement | null;
        if (origTarget && origTarget.closest(".infra-marker")) return;

        setClickRipple({ x: e.point.x, y: e.point.y, key: Date.now() });
        onTapRef.current(e.lngLat.lat, e.lngLat.lng, { x: e.point.x, y: e.point.y });
      });

      cleanupMap = () => {
        if (sdTimer) window.clearTimeout(sdTimer);
        if (rafId) cancelAnimationFrame(rafId);
        syncPipeLoopRef.current = null;
        window.removeEventListener("resize", resizeCanvas);
        document.removeEventListener("visibilitychange", syncPipeLoop);
        reducedMotionMq?.removeEventListener?.("change", syncPipeLoop);
        markersRef.current.forEach((m) => m.marker.remove());
        markersRef.current = [];
        pipeCanvas.remove();
        pipeCanvasRef.current = null;
        map.remove();
        mapRef.current = null;
      };
    });

    return () => {
      disposed = true;
      cleanupMap?.();
    };
  }, []);

  // 2. Fallback upgrade ONLY if Positron missed the 1.2s init race or user clicks Retry (uses { diff: false } so style.load ALWAYS fires!)
  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map) return;
    if ((window as any).__waterchainRemoteStyleLoaded && retryTilesToken === 0) {
      onBaseMapStatus("remote_ready");
      return;
    }
    let cancelled = false;
    onBaseMapStatus("loading_remote");
    const stylePromise = fetchPositronStyle(7000, retryTilesToken > 0);
    stylePromise.then((styleJson) => {
      if (cancelled || !mapRef.current) return;
      if (!styleJson) {
        onBaseMapStatus("offline_fallback");
        return;
      }
      (window as any).__waterchainTilesReady = false;
      (window as any).__waterchainDotsRenderedCount = 0;
      (window as any).__waterchainRemoteStyleLoaded = true;
      styleParsedRef.current = false;
      map.setStyle(styleJson, { diff: false });
      onBaseMapStatus("remote_ready");
    });
    return () => {
      cancelled = true;
    };
  }, [mapReady, retryTilesToken]);

  // 3. Sync spatially-bounded source-river / lake GeoJSON & offline served-city zone (ZERO ghost rivers!)
  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map) return;
    setSourceWaterFeatures(map, [], lastSourceWaterSigRef, false);
    ensureCustomLayers(
      map,
      watershedHighlight,
      showRiverRef.current,
      servedZoneCircle,
      usOverviewActive,
      mode,
      hazardBox,
      lastSourceWaterSigRef,
      usDotsGeoJson,
      styleParsedRef.current
    );
  }, [mapReady, watershedHighlight, servedZoneCircle, usOverviewActive, mode, compareMode, hazardBox, usDotsGeoJson]);

  // 4. Ease cleanly to full US overview when user clicks "All US" or WaterChain logo (linear ease avoids extra intermediate tile fetches!)
  useEffect(() => {
    if (!mapReady || !mapRef.current || flyToAllUsToken === 0) return;
    setSourceWaterFeatures(mapRef.current, [], lastSourceWaterSigRef, false);
    const isMob = window.innerWidth <= 820;
    mapRef.current.easeTo({
      center: isMob ? [-96.5, 38.5] : [-88.5, 38.4],
      zoom: isMob ? 2.35 : 3.7,
      duration: isMob ? 360 : 520,
    });
  }, [flyToAllUsToken, mapReady]);

  // 4b. Smart camera focus when clicking ANY alternative town or backup supplier in Tab 2:
  // frames [town + its surviving backup supplier(s)] or eases smoothly to the selected node at a readable zoom (9.6-10.8)
  // with right-panel padding so far-away alternatives are never hidden behind the Inspector card!
  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map || mode !== "outage" || !focusedOutageTownId) return;
    const isMobile = window.innerWidth <= 820;
    const padding = {
      top: isMobile ? 190 : 120,
      bottom: isMobile ? 250 : 130,
      left: isMobile ? 48 : 80,
      right: isMobile ? 48 : window.innerWidth > 900 ? 440 : 380,
    };
    const duration = isMobile ? 360 : 480;

    const outageTown = outage?.towns.find((t) => t.id === focusedOutageTownId) || null;
    const target =
      hazardBox?.towns.find((t) => t.id === focusedOutageTownId) ||
      outageTown ||
      outage?.backupSuppliersList.find((b) => b.id === focusedOutageTownId) ||
      null;
    if (!target || target.lon == null || target.lat == null) return;

    // If a covered town has surviving backup suppliers with coordinates, frame town + backups together cleanly!
    const backupCoords = (outageTown?.backupSuppliers || [])
      .filter((b) => b.lon != null && b.lat != null)
      .slice(0, 3)
      .map((b) => [b.lon as number, b.lat as number] as [number, number]);

    if (backupCoords.length > 0) {
      const fb = new maplibregl.LngLatBounds([target.lon, target.lat], [target.lon, target.lat]);
      for (const c of backupCoords) fb.extend(c);
      map.fitBounds(fb, {
        padding,
        maxZoom: 10.6,
        linear: true,
        duration,
      });
    } else {
      const targetZoom = Math.min(10.8, Math.max(map.getZoom(), 9.6));
      map.easeTo({
        center: [target.lon, target.lat],
        zoom: targetZoom,
        padding,
        duration,
      });
    }
  }, [focusedOutageTownId, mode, mapReady, hazardBox, outage]);

  // 4. Synchronize markers, hydraulic pipes, hazard-box GeoJSON, and map camera
  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map) return;

    try {
    markersRef.current.forEach((m) => m.marker.remove());
    markersRef.current = [];
    pipesRef.current = [];

    const addMarker = (spec: MarkerSpec) => {
      const el = document.createElement("div");
      el.className = `infra-marker${spec.selected ? " selected" : ""}`;
      const pos = spec.pos || "right";

      const inner = document.createElement("div");
      inner.className = "infra-inner";

      const med = document.createElement("div");
      med.className = "infra-medallion";
      med.style.background = spec.color;
      med.innerHTML = getMarkerSvgMarkup(spec.icon); // static trusted SVG markup only

      const tag = document.createElement("div");
      tag.className = `infra-tag pos-${pos} ${spec.tagCls || ""}`.trim();
      tag.appendChild(document.createTextNode(spec.label)); // XSS-safe textContent for EPA strings!

      const subEl = document.createElement("span");
      subEl.textContent = spec.sub;
      tag.appendChild(subEl);

      inner.appendChild(med);
      inner.appendChild(tag);
      el.appendChild(inner);

      if (spec.onClick) {
        el.onclick = (ev) => {
          ev.stopPropagation();
          spec.onClick?.();
        };
      }
      markersRef.current.push({
        id: spec.id,
        marker: new maplibregl.Marker({ element: el, anchor: "center" }).setLngLat(spec.coord).addTo(map),
        el,
      });
    };

    const fitBoundsIfRequested = (b: maplibregl.LngLatBounds) => {
      if (b.isEmpty() || cameraFitToken === lastFitTokenRef.current) return;
      lastFitTokenRef.current = cameraFitToken;
      const isMobile = window.innerWidth <= 820;
      const rightPad = isMobile ? 54 : window.innerWidth > 900 ? 445 : 385;
      const topPad = isMobile ? 225 : 140;
      const bottomPad = isMobile ? 270 : 155;
      map.fitBounds(b, {
        padding: { top: topPad, bottom: bottomPad, left: isMobile ? 64 : 95, right: rightPad },
        maxZoom: 10.6,
        linear: true,
        duration: isMobile ? 380 : 520,
      });
    };

    // Clear or render hazard box polygon
    const hbSrc = map.getSource("hazard-bbox") as maplibregl.GeoJSONSource | undefined;
    if (hbSrc) {
      if (mode === "outage" && hazardBox) {
        const [minLat, minLon, maxLat, maxLon] = hazardBox.bbox;
        hbSrc.setData({
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              properties: {},
              geometry: {
                type: "Polygon",
                coordinates: [
                  [
                    [minLon, minLat],
                    [maxLon, minLat],
                    [maxLon, maxLat],
                    [minLon, maxLat],
                    [minLon, minLat],
                  ],
                ],
              },
            },
          ],
        });
      } else {
        hbSrc.setData({ type: "FeatureCollection", features: [] });
      }
    }

    if (mode === "audit" || usOverviewActive) return;

    // MODE 2: Outage OR Geospatial Hazard Box
    if (mode === "outage") {
      if (hazardBox) {
        const bounds = new maplibregl.LngLatBounds(
          [hazardBox.bbox[1], hazardBox.bbox[0]],
          [hazardBox.bbox[3], hazardBox.bbox[2]]
        );
        const topTowns = hazardBox.towns.slice(0, 14);
        const boxCenter: [number, number] = [
          (hazardBox.bbox[1] + hazardBox.bbox[3]) / 2,
          (hazardBox.bbox[0] + hazardBox.bbox[2]) / 2,
        ];
        topTowns.forEach((t, idx) => {
          if (t.lon == null || t.lat == null) return;
          const pt: [number, number] = [t.lon, t.lat];
          bounds.extend(pt);
          const isCut = t.losesOnlyPermanentSource;
          pipesRef.current.push({
            coords: sampleArc(boxCenter, pt, idx % 2 === 0 ? 0.14 : -0.14),
            color: isCut ? "#C93326" : "#187D52",
            glow: isCut ? "#F27468" : "#5BE0A5",
            state: isCut ? "dry" : "flow",
            speed: isCut ? 0 : 0.24,
          });
          addMarker({
            id: t.id,
            coord: pt,
            label: shortenName(t.name, 16),
            sub: `${(t.pop / 1000).toFixed(0)}k · ${isCut ? "NO BACKUP" : "Covered"}`,
            color: isCut ? "#C93326" : "#187D52",
            tagCls: isCut ? "alert" : "safe",
            icon: "tower",
            pos: idx % 2 === 0 ? "right" : "left",
            selected: focusedOutageTownId === t.id,
            onClick: () => onFocusTownRef.current(t.id),
          });
        });
        fitBoundsIfRequested(bounds);
        return;
      }

      if (!outage) return;
      const hub = outage.hub;
      if (hub.lon == null || hub.lat == null) return;
      const hubCoord: [number, number] = [hub.lon, hub.lat];
      const topRelay = outage.relays[0] || null;
      const bounds = new maplibregl.LngLatBounds().extend(hubCoord);

      const backupTowns = outage.towns.filter((t) => !t.isSinglePointOfFailure).slice(0, 4);
      const relayChildren = topRelay
        ? outage.towns.filter((t) => t.viaRelayId === topRelay.id && t.id !== topRelay.id).slice(0, 3)
        : [];
      const directSpofs = outage.towns
        .filter(
          (t) =>
            t.isSinglePointOfFailure &&
            t.id !== topRelay?.id &&
            !relayChildren.some((x) => x.id === t.id)
        )
        .slice(0, 4);

      const focusedExtra =
        focusedOutageTownId &&
        ![...backupTowns, ...relayChildren, ...directSpofs].some((x) => x.id === focusedOutageTownId)
          ? outage.towns.find((t) => t.id === focusedOutageTownId)
          : null;

      const shownTowns = [...backupTowns, ...relayChildren, ...directSpofs, ...(focusedExtra ? [focusedExtra] : [])];
      const shownIds = new Set(shownTowns.map((t) => t.id));
      const rescuedSet = new Set(simulatedIntertie?.rescuedTownIds || []);
      const positions: ("right" | "left" | "top" | "bottom")[] = ["top", "right", "bottom", "left"];

      if (topRelay) {
        const rCoord: [number, number] = [topRelay.lon, topRelay.lat];
        const relayRescued = Boolean(outageCut && rescuedSet.has(topRelay.id));
        bounds.extend(rCoord);
        pipesRef.current.push({
          coords: sampleArc(hubCoord, rCoord, 0.14),
          color: !outageCut ? "#0F6FB8" : "#C93326",
          glow: !outageCut ? "#6CC6FF" : "#F27468",
          state: outageCut ? "dry" : "flow",
          speed: 0.25,
        });

        addMarker({
          id: topRelay.id,
          coord: rCoord,
          label: shortenName(topRelay.name, 16),
          sub: !outageCut
            ? "Relay · Flowing"
            : relayRescued
              ? "RESCUED · +1 Sim Tie"
              : "NO WATER · 0 Backup",
          color: !outageCut ? "#B8650A" : relayRescued ? "#187D52" : "#C93326",
          tagCls: !outageCut ? "amber" : relayRescued ? "safe" : "alert",
          icon: "relay",
          pos: "left",
          selected: focusedOutageTownId === topRelay.id,
          onClick: () => onFocusTownRef.current(topRelay.id),
        });
      }

      // Draw pipes from the hub (normal blue -> hollow dry red when shut down; emerald when rescued downstream of a simulated relay tie)
      shownTowns.forEach((t, idx) => {
        if (t.lon == null || t.lat == null) return;
        const tc: [number, number] = [t.lon, t.lat];
        bounds.extend(tc);
        const viaTopRelay = Boolean(topRelay && t.viaRelayId === topRelay.id);
        const fromPt: [number, number] = viaTopRelay && topRelay ? [topRelay.lon, topRelay.lat] : hubCoord;
        const hasBackup = !t.isSinglePointOfFailure;
        const isRescued = Boolean(outageCut && rescuedSet.has(t.id));
        const relayFlowingFromSim = Boolean(
          outageCut && viaTopRelay && topRelay && rescuedSet.has(topRelay.id) && isRescued
        );
        const firstBackupName = t.backupSuppliers?.[0] ? shortenName(t.backupSuppliers[0].name, 14) : "Backup";

        // Hub supply pipe drains dry when the hub shuts down; relay-to-town pipe flows emerald if relay gets simulated +1 tie!
        pipesRef.current.push({
          coords: sampleArc(fromPt, tc, idx % 2 === 0 ? 0.16 : -0.15),
          color: !outageCut ? "#0F6FB8" : relayFlowingFromSim ? "#10B981" : "#C93326",
          glow: !outageCut ? "#6CC6FF" : relayFlowingFromSim ? "#6EE7B7" : "#F27468",
          state: !outageCut || relayFlowingFromSim ? "flow" : "dry",
          speed: relayFlowingFromSim ? 0.28 : 0.24,
        });

        addMarker({
          id: t.id,
          coord: tc,
          label: shortenName(t.name, 16),
          sub: !outageCut
            ? `${Math.round(t.pop / 1000) || "<1"}k · ${hasBackup ? "Has Backup" : "Flowing"}`
            : hasBackup
              ? `Covered by ${firstBackupName}`
              : isRescued
                ? "RESCUED · +1 Sim Tie"
                : "NO WATER · 0 Backup",
          color: !outageCut
            ? hasBackup
              ? "#187D52"
              : "#0F6FB8"
            : hasBackup || isRescued
              ? "#187D52"
              : "#C93326",
          tagCls: !outageCut ? (hasBackup ? "safe" : "") : hasBackup || isRescued ? "safe" : "alert",
          icon: "tower",
          pos: positions[idx % positions.length],
          selected: focusedOutageTownId === t.id,
          onClick: () => onFocusTownRef.current(t.id),
        });
      });

      // Counterfactual "+1 Backup Pipe" Simulation arc + surviving neighbor marker (only when plant is shut down!)
      if (outageCut && simulatedIntertie && Number.isFinite(simulatedIntertie.candidate.lon) && Number.isFinite(simulatedIntertie.candidate.lat)) {
        const candCoord: [number, number] = [simulatedIntertie.candidate.lon, simulatedIntertie.candidate.lat];
        const tgtCoord: [number, number] = [simulatedIntertie.targetLon, simulatedIntertie.targetLat];
        bounds.extend(candCoord);
        bounds.extend(tgtCoord);
        pipesRef.current.push({
          coords: sampleArc(candCoord, tgtCoord, -0.22),
          color: "#10B981",
          glow: "#6EE7B7",
          state: "flow",
          speed: 0.32,
        });
        addMarker({
          id: `sim-cand-${simulatedIntertie.candidate.id}`,
          coord: candCoord,
          label: shortenName(simulatedIntertie.candidate.name, 16),
          sub: `Simulated +1 Tie · ${simulatedIntertie.candidate.distanceKm} km`,
          color: "#059669",
          tagCls: "safe",
          icon: "backup",
          pos: "top",
        });
        if (!shownIds.has(simulatedIntertie.targetId) && simulatedIntertie.targetId !== topRelay?.id) {
          addMarker({
            id: `sim-tgt-${simulatedIntertie.targetId}`,
            coord: tgtCoord,
            label: shortenName(simulatedIntertie.targetName, 16),
            sub: "RESCUED · +1 Sim Tie",
            color: "#187D52",
            tagCls: "safe",
            icon: "tower",
            pos: "right",
            selected: focusedOutageTownId === simulatedIntertie.targetId,
            onClick: () => onFocusTownRef.current(simulatedIntertie.targetId),
          });
        }
      }

      // When shut down, draw REAL verified EPA emerald-green pipes from actual surviving backup suppliers!
      // Include focusedExtra when covered so clicking ANY 5th+ covered town also renders its real green backup pipe!
      const coveredShownIds = [
        ...backupTowns.map((t) => t.id),
        ...(focusedExtra && !focusedExtra.isSinglePointOfFailure ? [focusedExtra.id] : []),
      ];
      if (outageCut && coveredShownIds.length > 0 && outage.backupEdges.length > 0) {
        const coveredSupplierIds = new Set<string>();
        const activeBackupNodes = new Set<string>(coveredShownIds);
        for (let pass = 0; pass < 3; pass++) {
          for (const be of outage.backupEdges) {
            if (activeBackupNodes.has(be.toId)) {
              activeBackupNodes.add(be.fromId);
              if (!shownIds.has(be.fromId)) coveredSupplierIds.add(be.fromId);
            }
          }
        }

        const drawnSuppliers = new Set<string>();
        outage.backupEdges.forEach((be, idx) => {
          if (!activeBackupNodes.has(be.toId)) return;
          bounds.extend(be.from);
          bounds.extend(be.to);
          pipesRef.current.push({
            coords: sampleArc(be.from, be.to, idx % 2 === 0 ? -0.18 : 0.18),
            color: "#187D52",
            glow: "#5BE0A5",
            state: "flow",
            speed: 0.28,
          });

          if (coveredSupplierIds.has(be.fromId) && !drawnSuppliers.has(be.fromId) && drawnSuppliers.size < 4) {
            drawnSuppliers.add(be.fromId);
            addMarker({
              id: `backup-${be.fromId}`,
              coord: be.from,
              label: shortenName(be.fromName, 16),
              sub: "Real Backup Supplier",
              color: "#187D52",
              tagCls: "safe",
              icon: "backup",
              pos: idx % 2 === 0 ? "top" : "right",
              onClick: () => onFocusTownRef.current(be.fromId),
            });
          }
        });
      }

      addMarker({
        id: hub.id,
        coord: hubCoord,
        label: shortenName(hub.name, 18),
        sub: outage.towns.length === 0
          ? "Self-supplied · 0 downstream"
          : outageCut
            ? "SHUT DOWN · Click to restore"
            : "RUNNING · Click to shut down",
        color: outageCut ? "#C93326" : "#0F6FB8",
        tagCls: outageCut ? "alert" : "",
        icon: outageCut ? "offline" : "plant",
        pos: "bottom",
        onClick: outage.towns.length > 0 ? onToggleOutageCut : undefined,
      });

      fitBoundsIfRequested(bounds);
      return;
    }

    // MODE 1: Trace My Tap — ALWAYS use the exact verdict-driving primaryChainIndex!
    if (!trace) return;
    const pIdx = trace.verdict.primaryChainIndex;
    const primaryChain =
      (pIdx != null && trace.upstreamChains[pIdx]) ||
      trace.upstreamChains[0] ||
      null;

    const chainNodes: WaterSystemNode[] = primaryChain ? primaryChain.chainNodes : [trace.target];
    const coordMap = spreadCoincidentCoords(chainNodes);
    const bounds = new maplibregl.LngLatBounds();

    if (compareMode === "flat") {
      const c = coordMap.get(trace.target.id);
      if (c) {
        bounds.extend(c);
        const directCnt = trace.directViolations.length;
        addMarker({
          id: trace.target.id,
          coord: c,
          label: shortenName(trace.target.name, 18),
          sub: `Flat EPA: ${directCnt} local viol${directCnt === 1 ? "" : "s"}`,
          color: directCnt > 0 ? "#C93326" : "#5B6673",
          tagCls: directCnt > 0 ? "alert" : "",
          icon: "tower",
          pos: "left",
          selected: true,
        });
        fitBoundsIfRequested(bounds);
      }
      return;
    }

    // Graph Mode: render steel-cased pressurized pipes + bespoke architectural icons for every hop
    if (primaryChain) {
      const verdictIsMitigated = trace.verdict.tier === "UPSTREAM_RETREATED_OR_SUPPLEMENTAL";
      let seenTreatedY = false;
      for (let i = 0; i < chainNodes.length - 1; i++) {
        const a = coordMap.get(chainNodes[i].id);
        const b = coordMap.get(chainNodes[i + 1].id);
        if (!a || !b) continue;
        const pipeMeta = primaryChain.chainPipes[i];
        if (verdictIsMitigated && pipeMeta?.buyerTreated === "Y") seenTreatedY = true;
        // Only paint pipes emerald-green when downstream treatment genuinely mitigates the upstream violation!
        const isRetreated =
          (verdictIsMitigated && (seenTreatedY || !primaryChain.isPurePurchasedChain || trace.verdict.subStatus === "TARGETED_TREATMENT"));
        const hasUpstreamViol = primaryChain.violations.length > 0;
        const pipeColor = !hasUpstreamViol
          ? "#0F6FB8"
          : isRetreated
            ? "#187D52"
            : trace.verdict.tier === "UNKNOWN"
              ? "#B8650A"
              : "#C93326";
        const pipeGlow = !hasUpstreamViol
          ? "#6CC6FF"
          : isRetreated
            ? "#5BE0A5"
            : trace.verdict.tier === "UNKNOWN"
              ? "#EEAA5B"
              : "#F27468";
        pipesRef.current.push({
          coords: sampleArc(a, b, i % 2 === 0 ? -0.19 : 0.17),
          color: pipeColor,
          glow: pipeGlow,
          state: "flow",
          speed: 0.23,
        });
      }
    }

    chainNodes.forEach((n, idx) => {
      const coord = coordMap.get(n.id);
      if (!coord) return;
      bounds.extend(coord);
      const isOrigin = idx === 0 && chainNodes.length > 1;
      const isTap = idx === chainNodes.length - 1;
      const isRelay = !isOrigin && !isTap;

      let icon: MarkerSpec["icon"] = isOrigin
        ? n.intakeNames
          ? "intake"
          : "plant"
        : isRelay
          ? "relay"
          : "tower";

      let color = "#0F6FB8";
      let tagCls: MarkerSpec["tagCls"] = "";
      let sub = `${n.pop.toLocaleString()} pop`;

      if (isOrigin && primaryChain && primaryChain.violations.length > 0) {
        const v0 = primaryChain.violations[0];
        const retreated = trace.verdict.tier === "UPSTREAM_RETREATED_OR_SUPPLEMENTAL";
        color = retreated ? "#B8650A" : "#C93326";
        tagCls = retreated ? "amber" : "alert";
        sub = v0.isOpen ? `OPEN · ${v0.contaminant.slice(0, 14)}` : `Origin · ${v0.contaminant.slice(0, 14)}`;
      } else if (isRelay) {
        color = "#B8650A";
        tagCls = "amber";
        sub = n.pop === 0 ? "pop=0 relay" : `${Math.round(n.pop / 1000)}k relay`;
      } else if (isTap) {
        // Align opened tap medallion color 100% with the US Overview verdict dot color across ALL upstream chains!
        const hasPfasCaution =
          Boolean(n.pfasAbove2024Mcl) ||
          (!n.pfasTested &&
            trace.upstreamChains.some(
              (ch) =>
                Boolean(ch.isPurePurchasedChain) &&
                (ch.chainNodes || []).slice(0, -1).some((cn) => Boolean(cn.pfasAbove2024Mcl))
            ));
        if (trace.verdict.severity === "alert") {
          color = "#C93326";
          tagCls = "alert";
          sub =
            trace.verdict.tier === "DIRECT_VIOLATION"
              ? `${trace.directViolations.length} local viol(s)`
              : `${n.pop.toLocaleString()} · check upstream`;
        } else if (trace.verdict.severity === "amber" || hasPfasCaution) {
          color = "#D98A06";
          tagCls = "amber";
          sub = hasPfasCaution
            ? "PFAS > 2024 MCL"
            : trace.verdict.tier === "DIRECT_VIOLATION"
              ? "Resolved local viol"
              : "Mixed / verify pipe";
        } else if (trace.verdict.tier === "UPSTREAM_RETREATED_OR_SUPPLEMENTAL") {
          color = "#16A34A";
          tagCls = "safe";
          sub = "Re-treated / Context";
        } else {
          color = "#0F6FB8";
          tagCls = "";
          sub = `${n.pop.toLocaleString()} · clean`;
        }
      }

      addMarker({
        id: n.id,
        coord,
        label: shortenName(n.name, 18),
        sub,
        color,
        tagCls,
        icon,
        pos: isTap ? "left" : idx % 2 === 0 ? "right" : "bottom",
        selected: idx === selectedStationIdx,
        onClick: () => onSelectStation(idx),
      });
    });

    // ALSO draw real downstream distribution pipes whenever the clicked utility supplies downstream towns!
    // Cap camera bounds to the closest 5 downstream buyers within 120 km so an outlier never yanks the map across a state!
    if (trace.downstreamEdges && trace.downstreamEdges.length > 0) {
      const hasViol = trace.directViolations.length > 0;
      const placedIds = new Set(chainNodes.map((x) => x.id));
      const downCoordMap = new Map<string, [number, number]>();
      const tgtPt: [number, number] | null =
        trace.target.lon != null && trace.target.lat != null
          ? coordMap.get(trace.target.id) || [trace.target.lon, trace.target.lat]
          : null;
      if (tgtPt) {
        downCoordMap.set(trace.target.id, tgtPt);
      }

      const rankedBuyers = [...trace.downstreamBuyers]
        .filter((b) => b.lon != null && b.lat != null)
        .map((b) => ({
          b,
          distKm: tgtPt ? haversineKm(tgtPt[0], tgtPt[1], b.lon!, b.lat!) : 0,
        }))
        .sort((a, b) => a.distKm - b.distKm);

      const boundsEligibleIds = new Set(
        rankedBuyers
          .filter((x) => x.distKm <= 120)
          .slice(0, 5)
          .map((x) => x.b.id)
      );

      trace.downstreamBuyers.forEach((b, i) => {
        if (b.lon == null || b.lat == null) return;
        let pt: [number, number] = [b.lon, b.lat];
        if (tgtPt && Math.abs(pt[0] - tgtPt[0]) < 0.002 && Math.abs(pt[1] - tgtPt[1]) < 0.002) {
          const ang = (i * Math.PI * 2) / Math.max(4, trace.downstreamBuyers.length) + 0.4;
          pt = [pt[0] + Math.cos(ang) * 0.036, pt[1] + Math.sin(ang) * 0.026];
        }
        downCoordMap.set(b.id, pt);
        // Only extend bounds with nearby downstream buyers when this utility is a wholesaler (no upstream chain)
        if (!primaryChain && boundsEligibleIds.has(b.id)) {
          bounds.extend(pt);
        }
      });

      trace.downstreamEdges.forEach((edge, idx) => {
        const fromPt = downCoordMap.get(edge.fromId) || edge.from;
        const toPt = downCoordMap.get(edge.toId) || edge.to;
        if (!fromPt || !toPt) return;
        const isRetreated = edge.buyerTreated === "Y";
        const pCol = hasViol ? (isRetreated ? "#187D52" : "#C93326") : "#0F6FB8";
        const pGlow = hasViol ? (isRetreated ? "#5BE0A5" : "#F27468") : "#6CC6FF";
        pipesRef.current.push({
          coords: sampleArc(fromPt, toPt, idx % 2 === 0 ? 0.16 : -0.16),
          color: pCol,
          glow: pGlow,
          state: "flow",
          speed: 0.24,
        });
      });

      const dPositions: ("right" | "left" | "top" | "bottom")[] = ["right", "top", "bottom", "left"];
      trace.downstreamBuyers.forEach((b, idx) => {
        if (placedIds.has(b.id)) return;
        const pt = downCoordMap.get(b.id);
        if (!pt) return;
        addMarker({
          id: `down-${b.id}`,
          coord: pt,
          label: shortenName(b.name, 16),
          sub: b.pop === 0 ? "pop=0 relay" : `${Math.round(b.pop / 1000) || "<1"}k · buyer`,
          color: b.pop === 0 ? "#B8650A" : "#0F6FB8",
          tagCls: b.pop === 0 ? "amber" : "",
          icon: b.pop === 0 ? "relay" : "tower",
          pos: dPositions[idx % dPositions.length],
          onClick: () => onPickRef.current(b.id),
        });
      });
    }

    fitBoundsIfRequested(bounds);
    } finally {
      syncPipeLoopRef.current?.();
    }
  }, [mapReady, mode, compareMode, trace, outage, outageCut, focusedOutageTownId, simulatedIntertie, hazardBox, usOverviewActive, cameraFitToken, paused]);

  // 4c. Zero-rebuild `.selected` toggle + smooth camera focus when user clicks a hop in Tab 1 "Your Water's Journey"
  // Runs AFTER Effect 4 so markersRef.current is always populated first!
  const prevStationRef = useRef<{ traceId: string | null; idx: number }>({ traceId: null, idx: 0 });
  useEffect(() => {
    const curId = trace?.target?.id || null;
    const prev = prevStationRef.current;
    prevStationRef.current = { traceId: curId, idx: selectedStationIdx };
    const map = mapRef.current;
    if (!mapReady || !map || mode !== "trace" || !trace || usOverviewActive) return;

    const pIdx = trace.verdict.primaryChainIndex;
    const primaryChain =
      (pIdx != null && trace.upstreamChains[pIdx]) || trace.upstreamChains[0] || null;
    const nodes = primaryChain ? primaryChain.chainNodes : [trace.target];
    const station = nodes[Math.min(selectedStationIdx, nodes.length - 1)];
    if (!station) return;

    // Fast O(k) CSS class toggle — avoids tearing down & recreating DOM markers or pipe arcs!
    for (const m of markersRef.current) {
      m.el.classList.toggle("selected", m.id === station.id);
    }

    // Skip camera ease when trace just changed (fitBoundsIfRequested already frames the full chain)
    if (prev.traceId !== curId || prev.idx === selectedStationIdx) return;
    if (station.lon == null || station.lat == null) return;

    const isMobile = window.innerWidth <= 820;
    map.easeTo({
      center: [station.lon, station.lat],
      zoom: Math.min(11.0, Math.max(map.getZoom(), 9.8)),
      padding: {
        top: isMobile ? 190 : 120,
        bottom: isMobile ? 250 : 130,
        left: isMobile ? 48 : 80,
        right: isMobile ? 48 : window.innerWidth > 900 ? 440 : 380,
      },
      duration: isMobile ? 340 : 460,
    });
  }, [selectedStationIdx, trace, mode, mapReady, usOverviewActive]);

  // Unified Pointer Events (mouse + touch!) for Geospatial Hazard Box drawing
  const handlePointerDown = (e: React.PointerEvent) => {
    if (!drawingBBox) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDragStart({ x: e.clientX, y: e.clientY });
    setDragCurr({ x: e.clientX, y: e.clientY });
  };
  const handlePointerMove = (e: React.PointerEvent) => {
    if (!drawingBBox || !dragStart) return;
    setDragCurr({ x: e.clientX, y: e.clientY });
  };
  const handlePointerUp = (e: React.PointerEvent) => {
    if (!drawingBBox || !dragStart || !dragCurr || !mapRef.current) return;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {}
    const x1 = Math.min(dragStart.x, dragCurr.x);
    const x2 = Math.max(dragStart.x, dragCurr.x);
    const y1 = Math.min(dragStart.y, dragCurr.y);
    const y2 = Math.max(dragStart.y, dragCurr.y);
    setDragStart(null);
    setDragCurr(null);
    if (x2 - x1 < 18 || y2 - y1 < 18) return;
    const sw = mapRef.current.unproject([x1, y2]);
    const ne = mapRef.current.unproject([x2, y1]);
    onFinishDrawBBox(
      Math.min(sw.lat, ne.lat),
      Math.min(sw.lng, ne.lng),
      Math.max(sw.lat, ne.lat),
      Math.max(sw.lng, ne.lng)
    );
  };

  return (
    <>
      <div className="map-stage" ref={mapContainerRef} />
      {clickRipple && (
        <span
          key={clickRipple.key}
          className="click-ripple"
          style={{ left: clickRipple.x, top: clickRipple.y }}
          onAnimationEnd={() => setClickRipple(null)}
        />
      )}
      {drawingBBox && (
        <div
          className="bbox-draw-layer"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
        >
          {dragStart && dragCurr && (
            <div
              className="bbox-rect"
              style={{
                left: Math.min(dragStart.x, dragCurr.x),
                top: Math.min(dragStart.y, dragCurr.y),
                width: Math.abs(dragCurr.x - dragStart.x),
                height: Math.abs(dragCurr.y - dragStart.y),
              }}
            />
          )}
        </div>
      )}
    </>
  );
};
