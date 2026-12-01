import type { RelateDb } from "@relate/relate-wasm";
import type {
  BlindspotRow,
  HazardBoxResult,
  NearestSystemHit,
  OutageResult,
  TraceResult,
} from "../types";

export const PURCHASED_SOURCES: Set<string>;
export function execDb(
  db: RelateDb,
  cypher: string,
  params?: Record<string, unknown> | null
): { rows: Record<string, any>[]; elapsedMs: number };

export function hydrateBundleIntoDb(
  db: RelateDb,
  raw: any,
  options?: {
    yieldBetweenChunks?: boolean;
    onProgress?: ((pct: number, msg: string) => void) | null;
  }
): Promise<void>;

export function runTraceQuery(
  db: RelateDb,
  pwsid: string,
  meta?: { submissionQuarter?: string; sourceHashes?: Record<string, string> }
): TraceResult;

export function runOutageQuery(db: RelateDb, wholesalerId: string): OutageResult;

export function runHazardBoxQuery(
  db: RelateDb,
  minLat: number,
  minLon: number,
  maxLat: number,
  maxLon: number
): HazardBoxResult;

export function runBlindspotsQuery(
  db: RelateDb
): { rows: BlindspotRow[]; elapsedMs: number; cypher: string };

export function hasSystemQuery(db: RelateDb, pwsid: string): boolean;

export function getSpatialTileKeys(lat: number, lon: number, ringRadius?: number): string[];

export function runSpatialTileLookupQuery(
  db: RelateDb,
  lat: number,
  lon: number,
  maxDistanceKm?: number
): { hits: NearestSystemHit[]; elapsedMs: number; maxDistanceKm: number; tileKeys: string[]; cypher: string };

export function runNearestSystemQuery(
  db: RelateDb,
  lat: number,
  lon: number,
  maxDistanceKm?: number
): { hits: NearestSystemHit[]; elapsedMs: number; maxDistanceKm: number; tileKeys: string[]; cypher: string };

export function buildAllSystemsGeoJson(raw: any): GeoJSON.FeatureCollection;
