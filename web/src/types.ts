export type AppMode = "trace" | "outage" | "audit";

export interface WaterSystemNode {
  id: string;
  name: string;
  state: string;
  city: string;
  zip: string;
  pop: number;
  pwsType: string;
  primarySource: string;
  isWholesaler: boolean;
  isSchoolOrDaycare: boolean;
  hasLocalWells: boolean;
  localWellCount: number;
  tpCount: number;
  serviceAreas: string;
  officePhone: string;
  country: string;
  lat: number | null;
  lon: number | null;
  geoSource: string;
  intakeNames: string;
  treatmentObjectives?: string;
  treatmentProcessCodes?: string;
  treatmentProcesses?: string;
  pfasTested?: boolean;
  pfasAbove2024Mcl?: boolean;
  pfasMaxPpt?: number;
  pfasSummary?: string;
  sigDeficiencyCount?: number;
  sigDeficiencyDate?: string;
  sigDeficiencyAreas?: string;
}

export interface PipeEdge {
  buyerTreated: string;
  sellerTreatment: string;
  facilityName: string;
  connCount: number;
  isMultiHopCycle: boolean;
}

export interface ViolationRecord {
  id: string;
  violationId: string;
  contaminantCode: string;
  contaminant: string;
  category: string;
  measure: string;
  mcl: string;
  unit: string;
  beginDate: string;
  endDate: string;
  status: string;
  rtcDate: string;
  enfCode: string;
  enfDesc: string;
  hasSox: boolean;
  hasPublicNotice: boolean;
  isOpen: boolean;
  pnTier: string;
}

export interface WaterSourceRecord {
  id: string;
  name: string;
  facilityType: string;
  waterType: string;
}

export interface TapSampleRecord {
  id?: string;
  sampleId: string;
  contaminantCode: string;
  measure: string;
  measureVal: number;
  unit: string;
  samplingEndDate: string;
  exceedsActionLevel: boolean;
  preDatesViolation?: boolean;
  temporalStatus?: "PRE_DATES_VIOLATION" | "POST_VIOLATION" | "BASELINE";
  temporalNote?: string;
}

export interface FilterGuidanceRecord {
  contaminantCode: string;
  contaminant: string;
  group: string;
  filterId: string;
  filterName: string;
  standardCode: string;
  works: boolean;
  note: string;
}

export interface UpstreamChain {
  hops: number;
  isPurePurchasedChain: boolean;
  upstreamId: string;
  upstreamName: string;
  chainNodes: WaterSystemNode[];
  chainPipes: PipeEdge[];
  pipeTreatedFlags: string[];
  violations: ViolationRecord[];
}

export interface VerdictResult {
  tier:
    | "DIRECT_VIOLATION"
    | "UPSTREAM_UNTREATED"
    | "UPSTREAM_RETREATED_OR_SUPPLEMENTAL"
    | "UNKNOWN"
    | "NO_RECORDED_VIOLATION";
  subStatus: string;
  treatmentReason?: string;
  label: string;
  severity: "alert" | "amber" | "safe";
  summary: string;
  caveats: string[];
  primaryChainIndex?: number | null;
}

export interface EvidenceLink {
  pwsid: string;
  name: string;
  echoDetailedFacilityReport: string;
  envirofactsViolationsJson: string;
  envirofactsFacilitiesJson: string;
}

export interface DownstreamBuyerNode {
  id: string;
  name: string;
  state: string;
  city: string;
  pop: number;
  primarySource: string;
  lat: number | null;
  lon: number | null;
  hops: number;
}

export interface DownstreamPipeEdge {
  fromId: string;
  toId: string;
  from: [number, number];
  to: [number, number];
  buyerTreated: string;
}

export interface TraceResult {
  target: WaterSystemNode;
  verdict: VerdictResult;
  directViolations: ViolationRecord[];
  upstreamChains: UpstreamChain[];
  downstreamBuyers: DownstreamBuyerNode[];
  downstreamEdges: DownstreamPipeEdge[];
  downstreamTotalCount: number;
  downstreamTotalPop: number;
  waterSources: WaterSourceRecord[];
  originWaterSources: WaterSourceRecord[];
  treatmentPlants: { id: string; name: string }[];
  tapSamples: TapSampleRecord[];
  mutualAidPeers: { id: string; name: string }[];
  filterGuidance: FilterGuidanceRecord[];
  evidenceLinks: EvidenceLink[];
  cypher: string;
  elapsedMs: number;
  sourceHashes: Record<string, string>;
  submissionQuarter: string;
}

export interface SearchHit {
  id: string;
  name: string;
  state: string;
  city: string;
  zip: string;
  pop: number;
  primarySource: string;
  isSchoolOrDaycare: boolean;
  lat: number | null;
  lon: number | null;
}

export interface BackupSupplierInfo {
  id: string;
  name: string;
  lat: number | null;
  lon: number | null;
}

export interface BackupPipeEdge {
  fromId: string;
  fromName: string;
  toId: string;
  toName: string;
  from: [number, number];
  to: [number, number];
}

export interface EmergencyBackupInfo {
  id: string;
  name: string;
  avail: string;
  lat: number | null;
  lon: number | null;
}

export interface OutageTown {
  id: string;
  name: string;
  state: string;
  city: string;
  pop: number;
  isSchoolOrDaycare: boolean;
  hasLocalWells: boolean;
  localWellCount: number;
  lat: number | null;
  lon: number | null;
  independentBackupSuppliers: number;
  isSinglePointOfFailure: boolean;
  viaRelayId: string | null;
  backupSuppliers: BackupSupplierInfo[];
  emergencyBackupSuppliers?: EmergencyBackupInfo[];
}

export interface PlannerBackupCandidate {
  id: string;
  name: string;
  state: string;
  city: string;
  pop: number;
  primarySource: string;
  isIndependentOrigin: boolean;
  lat: number;
  lon: number;
  distanceKm: number;
}

export interface PlannerCandidatesResult {
  wholesalerId: string;
  targetId: string;
  targetName: string;
  targetLat: number;
  targetLon: number;
  rescuedTownIds: string[];
  rescuedCount: number;
  rescuedPop: number;
  candidates: PlannerBackupCandidate[];
  cypher: string;
  elapsedMs: number;
}

export interface SimulatedIntertie {
  candidate: PlannerBackupCandidate;
  targetId: string;
  targetName: string;
  targetLat: number;
  targetLon: number;
  rescuedTownIds: string[];
  rescuedCount: number;
  rescuedPop: number;
  cypher: string;
  elapsedMs: number;
}

export interface NearestSystemHit {
  id: string;
  name: string;
  state: string;
  city: string;
  zip: string;
  pop: number;
  primarySource: string;
  lat: number;
  lon: number;
  matchedPlace?: string;
  matchKind?: string;
  areaLat?: number;
  areaLon?: number;
  areaRadiusKm?: number;
  insideServedZone?: boolean;
  distanceKm: number;
}

export interface ServedZoneCircle {
  lat: number;
  lon: number;
  radiusKm: number;
  name: string;
  kind: string;
}

export interface OutageResult {
  hub: WaterSystemNode;
  hubWaterSources: WaterSourceRecord[];
  towns: OutageTown[];
  edges: { fromId: string; toId: string; from: [number, number]; to: [number, number] }[];
  backupEdges: BackupPipeEdge[];
  backupSuppliersList: BackupSupplierInfo[];
  relays: { id: string; name: string; pop: number; lat: number; lon: number; downstreamCount: number; downstreamPop: number }[];
  spofTowns: number;
  spofPop: number;
  backupTowns: number;
  backupPop: number;
  schoolsAtRisk: number;
  cypher: string;
  elapsedMs: number;
}

export interface HazardBoxResult {
  bbox: [number, number, number, number];
  insideCount: number;
  totalDownstreamCount: number;
  towns: {
    id: string;
    name: string;
    state: string;
    pop: number;
    lat: number;
    lon: number;
    outsideHazardBox: boolean;
    backupCount: number;
    losesOnlyPermanentSource: boolean;
  }[];
  outsideCount: number;
  outsidePop: number;
  outsideSpofCount: number;
  outsideSpofPop: number;
  cypher: string;
  elapsedMs: number;
}

export interface BlindspotRow {
  wholesalerId: string;
  wholesalerName: string;
  state: string;
  epaListedPop: number;
  violationCount: number;
  openViolationCount: number;
  townsFed: number;
  schoolsFed: number;
  realResidents: number;
  waterSources: string | null;
}

export interface WorkerStatus {
  stage: "booting" | "seed" | "hydrating" | "full" | "error";
  progressPct: number;
  systemsLoaded: number;
  message: string;
}
