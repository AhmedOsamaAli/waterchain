import type { RelateDb } from "@relate/relate-wasm";
import type {
  BlindspotRow,
  HazardBoxResult,
  NearestSystemHit,
  OutageResult,
  PlannerCandidatesResult,
  TraceResult,
} from "../types";

export const PURCHASED_SOURCES: Set<string>;
export function validateReadOnlyCypher(cypher: string): void;
export function hydrateCatalogIntoDb(db: RelateDb, raw: any): void;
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

export function runPlannerCandidatesQuery(
  db: RelateDb,
  wholesalerId: string,
  targetId: string
): PlannerCandidatesResult;

export function selectPlannerCandidateIds(
  fullIdx: FullGraphIndex,
  wholesalerId: string,
  targetId: string,
  maxCandidates?: number
): string[];

export function hydrateStandaloneNodesIntoDb(
  db: RelateDb,
  state: { wsIds: Set<string>; supKeys: Set<string>; emergKeys: Set<string> },
  fullIdx: FullGraphIndex,
  nodeIds: string[]
): number;

export interface FullGraphIndex {
  wsById: Map<string, any>;
  saById: Map<string, any>;
  tileToSaIds: Map<string, string[]>;
  saToWsIds: Map<string, string[]>;
  supFwd: Map<string, string[]>;
  supRev: Map<string, string[]>;
  supByKey: Map<string, any>;
  emergRev: Map<string, string[]>;
  emergByKey: Map<string, any>;
  vById: Map<string, any>;
  violIdsByWs: Map<string, string[]>;
  contamByViolId: Map<string, string>;
  srcById: Map<string, any>;
  srcIdsByWs: Map<string, string[]>;
  tpById: Map<string, any>;
  tpIdsByWs: Map<string, string[]>;
  tprocIdsByWs: Map<string, string[]>;
  pop0ViolatingIds: string[];
  tsById: Map<string, any>;
  tapIdsByWs: Map<string, string[]>;
}

export function buildFullGraphIndex(raw: any): FullGraphIndex;

export function runSpatialTileIndexLookup(
  fullIdx: FullGraphIndex,
  lat: number,
  lon: number,
  maxDistanceKm?: number
): { hits: NearestSystemHit[]; elapsedMs: number; maxDistanceKm: number; tileKeys: string[]; cypher: string };

export function hydrateSubgraphIntoDb(
  db: RelateDb,
  state: { wsIds: Set<string>; supKeys: Set<string>; emergKeys: Set<string> },
  fullIdx: FullGraphIndex,
  seedPwsids: string[]
): number;

export function buildAllSystemsGeoJson(raw: any): GeoJSON.FeatureCollection;
