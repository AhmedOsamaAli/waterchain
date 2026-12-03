/**
 * Pure, environment-agnostic Relate WASM engine used by BOTH:
 *   1. Production Browser Web Worker (`web/src/workers/relate.worker.ts`)
 *   2. Automated Native .rl <-> Browser WASM Parity Test (`tests/test_wasm_native_parity.mjs`)
 *
 * Loads ALL canonical node labels & relationship types (including WaterSystem,
 * SUPPLIES, Violation, FOR_CONTAMINANT, Contaminant, FilterStandard, REDUCED_BY,
 * WaterSource, FEEDS_INTAKE, TreatmentPlant, OPERATES, TapSample, HAS_TAP_SAMPLE,
 * plus POINT index on WaterSystem.loc) so in-browser Cypher 25 matches native `.rl` 100%.
 */

export const PURCHASED_SOURCES = new Set(["SWP", "GWP", "GUP"]);

const yieldTick = () => new Promise((resolve) => setTimeout(resolve, 0));

const CYPHER_LEX_RE =
  /(`(?:``|[^`])*`)|(?:\/\/[^\r\n\x0b\x0c\x1c-\x1e\x85\u2028\u2029]*|\/\*[\s\S]*?\*\/|'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*")/g;
const WRITE_CYPHER_RE =
  /\b(CREATE|MERGE|DELETE|DETACH|SET|REMOVE|DROP|ALTER|IMPORT|COPY|INSERT|FOREACH|LOAD|USE|SHOW|GRANT|REVOKE|DENY|TERMINATE|STOP)\b/i;
const CALL_TOKEN_RE =
  /`(?:``|[^`])*`|\bCALL\b(?!\s*\{)\s*((?:`(?:``|[^`])+`|[A-Za-z_][A-Za-z0-9_]*)(?:\s*\.\s*(?:`(?:``|[^`])+`|[A-Za-z_][A-Za-z0-9_]*))*)?/gi;
const LEFTOVER_DELIM_RE = /['"`;\\]|\/\*/;
const ALLOWED_CALL_PROCS = new Set(["db.index.fulltext.querynodes"]);

export function validateReadOnlyCypher(cypher) {
  // Single left-to-right lex: preserve backtick identifiers intact while stripping comments & string literals
  const preserved = String(cypher || "").replace(CYPHER_LEX_RE, (_m, bt) => (bt !== undefined ? bt : " "));
  let bare = preserved.replace(/`(?:``|[^`])*`/g, " ").trim();
  if (bare.endsWith(";")) bare = bare.slice(0, -1).trimEnd();
  if (LEFTOVER_DELIM_RE.test(bare)) {
    throw new Error("Read-only explorer: unclosed quote/comment, semicolon, or escape sequence is disabled.");
  }
  if (WRITE_CYPHER_RE.test(bare)) {
    throw new Error("Read-only explorer: mutating Cypher statements are disabled.");
  }
  CALL_TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = CALL_TOKEN_RE.exec(preserved)) !== null) {
    if (m[0].startsWith("`")) continue;
    const rawProc = m[1];
    if (!rawProc) {
      throw new Error("Read-only explorer: malformed or disallowed CALL statement.");
    }
    const normProc = String(rawProc)
      .split(".")
      .map((part) => part.trim().replace(/^`|`$/g, "").replace(/``/g, "`").toLowerCase())
      .join(".");
    if (!ALLOWED_CALL_PROCS.has(normProc)) {
      throw new Error(`Read-only explorer: procedure CALL '${normProc}' is not permitted.`);
    }
  }
}

/**
 * Ultra-fast (~35 ms) catalog-only bootstrap for instant phone & desktop boot:
 * hydrates ONLY the tiny static reference catalog (36 Contaminant + 6 FilterStandard +
 * 115 REDUCED_BY + 342 TreatmentProcess) and creates all Relate indexes so on-demand
 * subgraph hydration can serve every US town, outage, hazard box, and blindspot in 10–120 ms
 * without burning mobile CPU hydrating 95k unused nodes at page load.
 */
export function hydrateCatalogIntoDb(db, raw) {
  // Single batched executeScript (~36 ms vs ~131 ms separate round-trips — 3.6x faster phone boot!)
  db.executeScript(`
    CREATE INDEX ws_id IF NOT EXISTS FOR (w:WaterSystem) ON (w.id);
    CREATE INDEX c_code IF NOT EXISTS FOR (c:Contaminant) ON (c.code);
    CREATE INDEX f_id IF NOT EXISTS FOR (f:FilterStandard) ON (f.id);
    CREATE INDEX v_id IF NOT EXISTS FOR (v:Violation) ON (v.id);
    CREATE INDEX tproc_id IF NOT EXISTS FOR (tp:TreatmentProcess) ON (tp.id);
    CREATE POINT INDEX ws_loc IF NOT EXISTS FOR (w:WaterSystem) ON (w.loc);
  `);

  if ((raw.contaminants || []).length > 0) {
    execDb(
      db,
      `UNWIND $rows AS r CREATE (:Contaminant {id: 'C-' + r.code, code: r.code, name: r.name, group: r.group})`,
      { rows: raw.contaminants }
    );
  }
  if ((raw.filterStandards || []).length > 0) {
    execDb(
      db,
      `UNWIND $rows AS r CREATE (:FilterStandard {id: r.id, name: r.name, standardCode: r.standardCode, category: r.category, summary: r.summary})`,
      { rows: raw.filterStandards }
    );
  }
  if ((raw.reducedBy || []).length > 0) {
    execDb(
      db,
      `UNWIND $rows AS r MATCH (c:Contaminant {code: r.contaminantCode}), (f:FilterStandard {id: r.filterId})
       CREATE (c)-[:REDUCED_BY {works: r.works, note: r.note}]->(f)`,
      { rows: raw.reducedBy }
    );
  }
  if ((raw.treatmentProcesses || []).length > 0) {
    execDb(
      db,
      `UNWIND $rows AS r CREATE (:TreatmentProcess {
        id: r.id, objectiveCode: r.objectiveCode, objectiveName: r.objectiveName,
        processCode: r.processCode, processName: r.processName
      })`,
      { rows: raw.treatmentProcesses }
    );
  }
}

export function execDb(db, cypher, params = null) {
  const t0 = performance.now();
  const raw = db.execute(cypher, params ? JSON.stringify(params) : null);
  const env = JSON.parse(raw);
  if (env.error) {
    throw new Error(
      typeof env.error === "string" ? env.error : env.error.message || JSON.stringify(env.error)
    );
  }
  return {
    rows: env.rows || [],
    elapsedMs: typeof env.elapsed_ms === "number" ? env.elapsed_ms : performance.now() - t0,
  };
}

/**
 * Hydrate a full or seed JSON bundle into a RelateDb instance.
 * Yields between chunks when `yieldBetweenChunks` is true so Web Worker queries
 * stay responsive while Stage-2 hydrates all 17,196 US systems in the background.
 */
export async function hydrateBundleIntoDb(
  db,
  raw,
  { yieldBetweenChunks = false, onProgress = null } = {}
) {
  const chunk = raw.seedOnly ? 600 : 3000;

  onProgress?.(8, `Hydrating ${raw.waterSystems.length.toLocaleString()} US water systems...`);
  for (let i = 0; i < raw.waterSystems.length; i += chunk) {
    execDb(
      db,
      `UNWIND $rows AS r CREATE (:WaterSystem {
        id: r.id, name: r.name, state: r.state, city: r.city, zip: r.zip,
        pop: r.pop, pwsType: r.pwsType, primarySource: r.primarySource,
        isWholesaler: r.isWholesaler, isSchoolOrDaycare: r.isSchoolOrDaycare,
        hasLocalWells: r.hasLocalWells, localWellCount: r.localWellCount,
        tpCount: r.tpCount, serviceAreas: r.serviceAreas, officePhone: r.officePhone,
        country: r.country, lat: r.lat, lon: r.lon, geoSource: r.geoSource,
        servedCities: r.servedCities, servedZips: r.servedZips, intakeNames: r.intakeNames,
        treatmentObjectives: coalesce(r.treatmentObjectives, ''),
        treatmentProcessCodes: coalesce(r.treatmentProcessCodes, ''),
        treatmentProcesses: coalesce(r.treatmentProcesses, ''),
        pfasTested: coalesce(r.pfasTested, false),
        pfasAbove2024Mcl: coalesce(r.pfasAbove2024Mcl, false),
        pfasMaxPpt: coalesce(r.pfasMaxPpt, 0.0),
        pfasSummary: coalesce(r.pfasSummary, ''),
        sigDeficiencyCount: coalesce(r.sigDeficiencyCount, 0),
        sigDeficiencyDate: coalesce(r.sigDeficiencyDate, ''),
        sigDeficiencyAreas: coalesce(r.sigDeficiencyAreas, ''),
        loc: CASE WHEN r.lat IS NOT NULL AND r.lon IS NOT NULL THEN point({latitude: r.lat, longitude: r.lon}) ELSE NULL END
      })`,
      { rows: raw.waterSystems.slice(i, i + chunk) }
    );
    if (yieldBetweenChunks) await yieldTick();
  }
  execDb(db, "CREATE INDEX ws_id IF NOT EXISTS FOR (w:WaterSystem) ON (w.id)");

  onProgress?.(24, `Connecting ${raw.supplies.length.toLocaleString()} wholesale pipes...`);
  for (let i = 0; i < raw.supplies.length; i += chunk) {
    execDb(
      db,
      `UNWIND $rows AS r MATCH (s:WaterSystem {id: r.start}), (b:WaterSystem {id: r.end})
       CREATE (s)-[:SUPPLIES {
         avail: r.avail, buyerTreated: r.buyerTreated, sellerTreatment: r.sellerTreatment,
         facilityName: r.facilityName, connCount: r.connCount,
         isMutualAid: r.isMutualAid, isMultiHopCycle: r.isMultiHopCycle
       }]->(b)`,
      { rows: raw.supplies.slice(i, i + chunk) }
    );
    if (yieldBetweenChunks) await yieldTick();
  }

  for (let i = 0; i < (raw.emergencyBackups || []).length; i += chunk) {
    execDb(
      db,
      `UNWIND $rows AS r MATCH (s:WaterSystem {id: r.start}), (b:WaterSystem {id: r.end})
       CREATE (s)-[:EMERGENCY_BACKUP {
         avail: r.avail, facilityName: r.facilityName, connCount: r.connCount
       }]->(b)`,
      { rows: raw.emergencyBackups.slice(i, i + chunk) }
    );
    if (yieldBetweenChunks) await yieldTick();
  }

  onProgress?.(42, `Loading ${raw.violations.length.toLocaleString()} EPA health violations...`);
  const vById = new Map(raw.violations.map((v) => [v.id, v]));
  const vRows = raw.hasViolation
    .map(([pwsid, vid]) => {
      const v = vById.get(vid);
      return v ? { pwsid, ...v } : null;
    })
    .filter(Boolean);
  for (let i = 0; i < vRows.length; i += chunk) {
    execDb(
      db,
      `UNWIND $rows AS r MATCH (w:WaterSystem {id: r.pwsid})
       CREATE (w)-[:HAS_VIOLATION]->(:Violation {
         id: r.id, violationId: r.violationId, contaminantCode: r.contaminantCode,
         contaminant: r.contaminant, category: r.category, measure: r.measure,
         mcl: r.mcl, unit: r.unit, beginDate: r.beginDate, endDate: r.endDate,
         status: r.status, rtcDate: r.rtcDate, enfCode: r.enfCode, enfDesc: r.enfDesc,
         hasSox: r.hasSox, hasPublicNotice: r.hasPublicNotice, isOpen: r.isOpen,
         pnTier: r.pnTier, ruleCode: r.ruleCode
       })`,
      { rows: vRows.slice(i, i + chunk) }
    );
    if (yieldBetweenChunks) await yieldTick();
  }

  onProgress?.(54, "Indexing NSF/ANSI contaminant filter graph (FOR_CONTAMINANT + REDUCED_BY)...");
  execDb(
    db,
    `UNWIND $rows AS r CREATE (:Contaminant {id: 'C-' + r.code, code: r.code, name: r.name, group: r.group})`,
    { rows: raw.contaminants }
  );
  execDb(
    db,
    `UNWIND $rows AS r CREATE (:FilterStandard {id: r.id, name: r.name, standardCode: r.standardCode, category: r.category, summary: r.summary})`,
    { rows: raw.filterStandards }
  );
  execDb(db, "CREATE INDEX c_code IF NOT EXISTS FOR (c:Contaminant) ON (c.code)");
  execDb(db, "CREATE INDEX f_id IF NOT EXISTS FOR (f:FilterStandard) ON (f.id)");
  execDb(db, "CREATE INDEX v_id IF NOT EXISTS FOR (v:Violation) ON (v.id)");

  for (let i = 0; i < raw.forContaminant.length; i += chunk) {
    execDb(
      db,
      `UNWIND $rows AS r MATCH (v:Violation {id: r[0]}), (c:Contaminant {code: r[1]})
       CREATE (v)-[:FOR_CONTAMINANT]->(c)`,
      { rows: raw.forContaminant.slice(i, i + chunk) }
    );
    if (yieldBetweenChunks) await yieldTick();
  }
  execDb(
    db,
    `UNWIND $rows AS r MATCH (c:Contaminant {code: r.contaminantCode}), (f:FilterStandard {id: r.filterId})
     CREATE (c)-[:REDUCED_BY {works: r.works, note: r.note}]->(f)`,
    { rows: raw.reducedBy }
  );
  if (yieldBetweenChunks) await yieldTick();

  onProgress?.(66, `Linking ${raw.waterSources.length.toLocaleString()} EPA river intakes & wells...`);
  const srcById = new Map(raw.waterSources.map((s) => [s.id, s]));
  const srcRows = raw.feedsIntake
    .map(([sid, pwsid]) => {
      const s = srcById.get(sid);
      return s ? { pwsid, ...s } : null;
    })
    .filter(Boolean);
  for (let i = 0; i < srcRows.length; i += chunk) {
    execDb(
      db,
      `UNWIND $rows AS r MATCH (w:WaterSystem {id: r.pwsid})
       CREATE (:WaterSource {id: r.id, name: r.name, facilityType: r.facilityType, waterType: r.waterType})-[:FEEDS_INTAKE]->(w)`,
      { rows: srcRows.slice(i, i + chunk) }
    );
    if (yieldBetweenChunks) await yieldTick();
  }

  onProgress?.(78, `Loading ${raw.treatmentPlants.length.toLocaleString()} active TreatmentPlant facilities...`);
  const tpById = new Map(raw.treatmentPlants.map((t) => [t.id, t]));
  const tpRows = raw.operates
    .map(([pwsid, tid]) => {
      const t = tpById.get(tid);
      return t ? { pwsid, ...t } : null;
    })
    .filter(Boolean);
  for (let i = 0; i < tpRows.length; i += chunk) {
    execDb(
      db,
      `UNWIND $rows AS r MATCH (w:WaterSystem {id: r.pwsid})
       CREATE (w)-[:OPERATES]->(:TreatmentPlant {id: r.id, name: r.name})`,
      { rows: tpRows.slice(i, i + chunk) }
    );
    if (yieldBetweenChunks) await yieldTick();
  }

  // Hydrate EPA sdwis.treatment (:TreatmentProcess) nodes + [:HAS_TREATMENT_PROCESS] edges for 100% Native <-> WASM schema parity!
  if ((raw.treatmentProcesses || []).length > 0) {
    onProgress?.(83, `Linking ${(raw.hasTreatmentProcess || []).length.toLocaleString()} EPA treatment processes...`);
    execDb(
      db,
      `UNWIND $rows AS r CREATE (:TreatmentProcess {
        id: r.id, objectiveCode: r.objectiveCode, objectiveName: r.objectiveName,
        processCode: r.processCode, processName: r.processName
      })`,
      { rows: raw.treatmentProcesses }
    );
    execDb(db, "CREATE INDEX tproc_id IF NOT EXISTS FOR (tp:TreatmentProcess) ON (tp.id)");
    if (yieldBetweenChunks) await yieldTick();

    for (let i = 0; i < (raw.hasTreatmentProcess || []).length; i += chunk) {
      execDb(
        db,
        `UNWIND $rows AS r MATCH (w:WaterSystem {id: r[0]}), (tp:TreatmentProcess {id: r[1]})
         CREATE (w)-[:HAS_TREATMENT_PROCESS]->(tp)`,
        { rows: raw.hasTreatmentProcess.slice(i, i + chunk) }
      );
      if (yieldBetweenChunks) await yieldTick();
    }
  }

  onProgress?.(88, `Loading ${raw.tapSamples.length.toLocaleString()} Lead/Copper tap samples...`);
  const tsById = new Map(raw.tapSamples.map((t) => [t.id || t.sampleId, t]));
  const tsRows = raw.hasTapSample
    .map(([pwsid, tid]) => {
      const t = tsById.get(tid);
      return t ? { pwsid, ...t } : null;
    })
    .filter(Boolean);
  for (let i = 0; i < tsRows.length; i += chunk) {
    execDb(
      db,
      `UNWIND $rows AS r MATCH (w:WaterSystem {id: r.pwsid})
       CREATE (w)-[:HAS_TAP_SAMPLE]->(:TapSample {
         id: r.id, sampleId: r.sampleId, contaminantCode: r.contaminantCode,
         measure: r.measure, measureVal: r.measureVal, unit: r.unit,
         samplingEndDate: r.samplingEndDate, exceedsActionLevel: r.exceedsActionLevel
       })`,
      { rows: tsRows.slice(i, i + chunk) }
    );
    if (yieldBetweenChunks) await yieldTick();
  }

  // Hydrate 100% Offline Spatial-Tile Graph Index: (:SpatialTile)-[:COVERS]->(:ServiceArea)<-[:SERVES_AREA]-(:WaterSystem)
  if (raw.serviceAreas && raw.serviceAreas.length > 0) {
    onProgress?.(93, `Building offline SpatialTile index (${raw.serviceAreas.length.toLocaleString()} served areas)...`);
    for (let i = 0; i < raw.serviceAreas.length; i += chunk) {
      execDb(
        db,
        `UNWIND $rows AS r CREATE (:ServiceArea {
          id: r.id, kind: r.kind, name: r.name, state: r.state,
          lat: r.lat, lon: r.lon, radiusKm: r.radiusKm
        })`,
        { rows: raw.serviceAreas.slice(i, i + chunk) }
      );
      if (yieldBetweenChunks) await yieldTick();
    }
    execDb(db, "CREATE INDEX sa_id IF NOT EXISTS FOR (sa:ServiceArea) ON (sa.id)");

    for (let i = 0; i < (raw.spatialTiles || []).length; i += chunk) {
      execDb(
        db,
        `UNWIND $rows AS r CREATE (:SpatialTile {key: r.key})`,
        { rows: raw.spatialTiles.slice(i, i + chunk) }
      );
      if (yieldBetweenChunks) await yieldTick();
    }
    execDb(db, "CREATE INDEX tile_key IF NOT EXISTS FOR (t:SpatialTile) ON (t.key)");

    for (let i = 0; i < (raw.servesArea || []).length; i += chunk) {
      execDb(
        db,
        `UNWIND $rows AS r MATCH (w:WaterSystem {id: r[0]}), (sa:ServiceArea {id: r[1]})
         CREATE (w)-[:SERVES_AREA]->(sa)`,
        { rows: raw.servesArea.slice(i, i + chunk) }
      );
      if (yieldBetweenChunks) await yieldTick();
    }

    for (let i = 0; i < (raw.covers || []).length; i += chunk) {
      execDb(
        db,
        `UNWIND $rows AS r MATCH (t:SpatialTile {key: r[0]}), (sa:ServiceArea {id: r[1]})
         CREATE (t)-[:COVERS]->(sa)`,
        { rows: raw.covers.slice(i, i + chunk) }
      );
      if (yieldBetweenChunks) await yieldTick();
    }
  }

  execDb(db, "CREATE POINT INDEX ws_loc IF NOT EXISTS FOR (w:WaterSystem) ON (w.loc)");
  onProgress?.(100, `50-State Relate WASM Ready (${raw.waterSystems.length.toLocaleString()} systems)`);
}

export function sortViolationsDeterministically(viols) {
  return [...(viols || [])].sort((a, b) => {
    const oa = a.isOpen ? 0 : 1;
    const ob = b.isOpen ? 0 : 1;
    if (oa !== ob) return oa - ob;
    const da = String(a.beginDate || "");
    const db = String(b.beginDate || "");
    if (da !== db) return db < da ? -1 : 1;
    const va = String(a.violationId || "");
    const vb = String(b.violationId || "");
    return va < vb ? -1 : va > vb ? 1 : 0;
  });
}

export function annotateTapSamplesTemporally(tapSamples, directViolations, upstreamChains) {
  const allViols = [
    ...(directViolations || []),
    ...(upstreamChains || []).flatMap((c) => c.violations || []),
  ];
  const leadOpenDates = allViols
    .filter((v) => ["5000", "5200", "1030", "1022"].includes(v.contaminantCode) && v.beginDate && v.isOpen)
    .map((v) => String(v.beginDate))
    .sort();
  const leadDates = allViols
    .filter((v) => ["5000", "5200", "1030", "1022"].includes(v.contaminantCode) && v.beginDate)
    .map((v) => String(v.beginDate))
    .sort();
  const openAnyDates = allViols
    .filter((v) => v.beginDate && v.isOpen)
    .map((v) => String(v.beginDate))
    .sort();
  const anyDates = allViols
    .filter((v) => v.beginDate)
    .map((v) => String(v.beginDate))
    .sort();
  const refDate =
    leadOpenDates[leadOpenDates.length - 1] ||
    leadDates[leadDates.length - 1] ||
    openAnyDates[openAnyDates.length - 1] ||
    anyDates[anyDates.length - 1] ||
    "";

  return [...(tapSamples || [])]
    .map((ts) => {
      const sDate = String(ts.samplingEndDate || "");
      if (refDate && sDate && sDate < refDate) {
        return {
          ...ts,
          preDatesViolation: true,
          temporalStatus: "PRE_DATES_VIOLATION",
          temporalNote: `Historical sample (${sDate}) pre-dates latest violation (${refDate}) — does not prove post-violation clearance.`,
        };
      }
      if (refDate && sDate) {
        return {
          ...ts,
          preDatesViolation: false,
          temporalStatus: "POST_VIOLATION",
          temporalNote: `Sample (${sDate}) collected on/after latest violation start (${refDate}).`,
        };
      }
      return {
        ...ts,
        preDatesViolation: false,
        temporalStatus: "BASELINE",
        temporalNote: "Latest baseline tap sample recorded in EPA SDWA.",
      };
    })
    .sort((a, b) => {
      const ca = String(a.contaminantCode || "");
      const cb = String(b.contaminantCode || "");
      if (ca !== cb) return ca < cb ? -1 : 1;
      const sa = String(a.samplingEndDate || "");
      const sb = String(b.samplingEndDate || "");
      return sa < sb ? -1 : sa > sb ? 1 : 0;
    });
}

const DBP_CODES = new Set(["2950", "2456", "0400", "2920", "1009", "1011"]);
const DISINFECTANT_CODES = new Set(["0999", "1006", "1008"]);
const ASBESTOS_CODES = new Set(["1094"]);
const MICROBIAL_CODES = new Set(["8000", "3014", "3000", "3013", "0200", "0300", "0700", "0800", "0100"]);
const LEAD_COPPER_CODES = new Set(["5000", "5200", "1030", "1022", "PB90", "CU90"]);
const RADIONUCLIDE_CODES = new Set(["4000", "4006", "4010", "4020", "4030", "4101"]);
const INORGANIC_CODES = new Set([
  "1005", "1040", "1041", "1025", "1010", "1045", "1074",
  "1015", "1020", "1035", "1085", "1024", "1038",
]);

const CHEM_TARGET_RULES = {
  dbp: [new Set(["B", "O"]), new Set(["100", "101", "102", "105", "110", "115", "120", "125", "341", "480", "640"])],
  disinfectant: [new Set(["O", "B", "T"]), new Set(["120", "121", "125", "341", "640"])],
  asbestos: [new Set(["P", "C"]), new Set(["345", "346", "347", "348", "349", "520", "640"])],
  microbial: [
    new Set(["D", "P"]),
    new Set(["345", "346", "347", "348", "349", "400", "401", "403", "420", "421", "423", "461", "540", "541", "543", "720"]),
  ],
  lead_copper: [new Set(["C"]), new Set(["440", "441", "442", "443", "444", "445", "447", "449", "460", "640", "740"])],
  inorganics: [new Set(["I", "F", "M", "S"]), new Set(["121", "341", "460", "480", "640"])],
  radionuclides: [new Set(["R", "S"]), new Set(["460", "480", "640"])],
  organics: [new Set(["O", "B"]), new Set(["100", "101", "102", "105", "110", "115", "120", "125", "341", "460", "640"])],
};

export function classifyChemClass(code, name = "") {
  const c = String(code || "").trim().toUpperCase();
  const n = String(name || "").toUpperCase();
  if (DISINFECTANT_CODES.has(c) || n.includes("CHLORAMINE") || n.includes("CHLORINE DIOXIDE") || n.trim() === "CHLORINE") {
    return "disinfectant";
  }
  if (ASBESTOS_CODES.has(c) || n.includes("ASBESTOS")) {
    return "asbestos";
  }
  if (DBP_CODES.has(c) || ["TTHM", "TRIHALOMETHANE", "HAA5", "HALOACETIC", "DISINFECTION BYPRODUCT", "CHLORITE", "BROMATE", "CARBON, TOTAL"].some((k) => n.includes(k))) {
    return "dbp";
  }
  if (MICROBIAL_CODES.has(c) || ["COLIFORM", "E. COLI", "SURFACE WATER TREATMENT", "GROUNDWATER RULE", "TURBIDITY", "CRYPTOSPORIDIUM"].some((k) => n.includes(k))) {
    return "microbial";
  }
  if (LEAD_COPPER_CODES.has(c) || ["LEAD", "COPPER"].some((k) => n.includes(k))) {
    return "lead_copper";
  }
  if (RADIONUCLIDE_CODES.has(c) || ["RADIUM", "URANIUM", "ALPHA", "BETA", "RADIONUCLIDE"].some((k) => n.includes(k))) {
    return "radionuclides";
  }
  if (INORGANIC_CODES.has(c) || ["ARSENIC", "NITRATE", "NITRITE", "FLUORIDE", "BARIUM", "SELENIUM", "CHROMIUM", "MERCURY", "CADMIUM", "ANTIMONY", "CYANIDE"].some((k) => n.includes(k))) {
    return "inorganics";
  }
  return "organics";
}

export function assessDownstreamTreatment(target, ch, viols) {
  const chainNodes = ch.chainNodes || [];
  const downNodes = chainNodes.length >= 2 ? chainNodes.slice(1) : [target];
  const hasDownstreamTp =
    downNodes.some((n) => Number(n.tpCount || 0) > 0) || Number(target.tpCount || 0) > 0;

  const objs = new Set();
  const procs = new Set();
  const procNames = [];
  for (const n of downNodes) {
    for (const oc of String(n.treatmentObjectives || "").split("|")) {
      if (oc.trim()) objs.add(oc.trim().toUpperCase());
    }
    for (const pc of String(n.treatmentProcessCodes || "").split("|")) {
      if (pc.trim()) procs.add(pc.trim());
    }
    for (const pn of String(n.treatmentProcesses || "").split(" | ")) {
      const s = pn.trim();
      if (s && !procNames.includes(s)) procNames.push(s);
    }
  }
  const hasProcessData = objs.size > 0 || procs.size > 0;
  const sortedViols = sortViolationsDeterministically(viols || []);
  const uncoveredViols = [];
  const uncoveredClasses = [];
  for (const v of sortedViols) {
    const vCls = classifyChemClass(v.contaminantCode || "", v.contaminant || "");
    const [reqObjs, reqProcs] = CHEM_TARGET_RULES[vCls];
    let covered = false;
    for (const oc of objs) if (reqObjs.has(oc)) covered = true;
    for (const pc of procs) if (reqProcs.has(pc)) covered = true;
    if (!covered) {
      uncoveredViols.push(v);
      if (!uncoveredClasses.includes(vCls)) uncoveredClasses.push(vCls);
    }
  }
  const primaryV = uncoveredViols[0] || sortedViols[0] || {};
  const chemClass = classifyChemClass(primaryV.contaminantCode || "", primaryV.contaminant || "");
  const targetsPrimary = hasProcessData && uncoveredViols.length === 0;

  return {
    hasDownstreamTp,
    hasProcessData,
    targetsPrimary,
    chemClass,
    uncoveredViolation: uncoveredViols[0] || null,
    uncoveredHasOpen: uncoveredViols.some((v) => Boolean(v.isOpen)),
    uncoveredClasses,
    processNames: procNames.slice(0, 6),
    objectiveCodes: [...objs].sort(),
  };
}

function pickDefaultChainIndex(upstreamChains) {
  if (!upstreamChains || upstreamChains.length === 0) return null;
  const ownSources = new Set(["SW", "GW", "GU"]);
  let bestIdx = 0;
  let bestKey = null;
  for (let idx = 0; idx < upstreamChains.length; idx++) {
    const ch = upstreamChains[idx];
    const nodes = ch.chainNodes || [];
    const orig = nodes[0] || {};
    const isOwn = ownSources.has(orig.primarySource) || Boolean(orig.intakeNames) ? 1 : 0;
    const isPure = ch.isPurePurchasedChain ? 1 : 0;
    const pop = Number(orig.pop || 0);
    const hops = Number(ch.hops || 99);
    const key = [isOwn, isPure, pop, -hops, -idx];
    if (!bestKey) {
      bestKey = key;
      bestIdx = idx;
    } else {
      for (let k = 0; k < key.length; k++) {
        if (key[k] !== bestKey[k]) {
          if (key[k] > bestKey[k]) {
            bestKey = key;
            bestIdx = idx;
          }
          break;
        }
      }
    }
  }
  return bestIdx;
}

export function classifyVerdict(target, directViolations, upstreamChains) {
  const directSorted = sortViolationsDeterministically(directViolations);
  const caveats = [];
  if (target.hasLocalWells) {
    caveats.push(
      `Blended local supply: ${target.name} also operates ${target.localWellCount} active local groundwater well(s) in addition to purchased wholesale water.`
    );
  }
  if (target.tpCount > 0) {
    const tprocs = String(target.treatmentProcesses || "").trim();
    if (tprocs) {
      caveats.push(
        `Local EPA treatment processes (${target.tpCount} plant(s)): ${tprocs} (EPA lists process presence, not operating dosage).`
      );
    } else {
      caveats.push(
        `Local treatment facilities: ${target.name} lists ${target.tpCount} active EPA treatment plant(s) — confirm with the utility whether they treat purchased water or local wells.`
      );
    }
  }
  if (
    upstreamChains.some((ch) =>
      (ch.violations || []).some((v) => classifyChemClass(v.contaminantCode, v.contaminant) === "lead_copper")
    )
  ) {
    caveats.push(
      "Lead & Copper plumbing context: lead and copper primarily enter water from local service lines and household plumbing; an upstream Lead & Copper Rule notice matters because corrosive water chemistry can travel through wholesale pipes — check local tap lab tests."
    );
  }

  const directSellers = new Set();
  const violBranches = new Set();
  for (const ch of upstreamChains) {
    if (ch.chainNodes && ch.chainNodes.length >= 2) {
      const sellerId = ch.chainNodes[ch.chainNodes.length - 2].id;
      directSellers.add(sellerId);
      if (ch.violations && ch.violations.length > 0) violBranches.add(sellerId);
    }
  }
  if (directSellers.size >= 2 && violBranches.size > 0 && violBranches.size < directSellers.size) {
    caveats.push(
      `BLENDED_MULTI_SOURCE: ${target.name} receives permanent wholesale water from ${directSellers.size} distinct direct suppliers (${directSellers.size - violBranches.size} clean branch(es) and ${violBranches.size} branch(es) with upstream violations).`
    );
  }

  if (upstreamChains.some((c) => !c.isPurePurchasedChain)) {
    caveats.push(
      "Secondary wholesale connection: this utility produces its own primary water and only uses this pipe as a supplemental link."
    );
  }
  if (upstreamChains.some((c) => c.pipeTreatedFlags.some((f) => f === "U" || f === "P"))) {
    caveats.push(
      "Incomplete EPA pipe flag: at least one wholesale pipe leaves EPA's source-treatment flag blank ('U') or mixed ('P')."
    );
  }
  if (target.pfasAbove2024Mcl && target.pfasSummary) {
    caveats.push(
      `EPA UCMR 5 PFAS detection: ${target.pfasSummary} (EPA April 2024 final MCL compliance starts 2029, so PFAS does not appear in SDWA violations yet — NSF-53 Activated Carbon or NSF-58 RO reduces PFAS).`
    );
  } else if (!target.pfasTested) {
    let upPfas = null;
    for (const ch of upstreamChains) {
      if (!ch.isPurePurchasedChain) continue;
      for (const n of (ch.chainNodes || []).slice(0, -1)) {
        if (n.pfasAbove2024Mcl && n.pfasSummary) {
          upPfas = n;
          break;
        }
      }
      if (upPfas) break;
    }
    if (upPfas) {
      caveats.push(
        `Upstream EPA UCMR 5 PFAS blind spot: ${target.name} was not tested in UCMR 5, but upstream supplier ${upPfas.name} (${upPfas.id}) detected ${upPfas.pfasSummary} (EPA 2024 PFAS compliance starts 2029; NSF-53 Carbon or NSF-58 RO reduces PFAS).`
      );
    }
  }
  if (Number(target.sigDeficiencyCount || 0) > 0) {
    caveats.push(
      `EPA Sanitary Survey inspection: ${target.sigDeficiencyCount} physical Significant Deficiency finding(s) recorded in 2022–2026 (latest ${target.sigDeficiencyDate || "recent"}: ${target.sigDeficiencyAreas || "see EPA ECHO"}).`
    );
  }

  const openDirect = directSorted.filter((v) => v.isOpen);
  if (directSorted.length > 0) {
    return {
      tier: "DIRECT_VIOLATION",
      subStatus: openDirect.length > 0 ? "OPEN" : "RESOLVED",
      treatmentReason: "DIRECT",
      label: openDirect.length > 0 ? "Direct EPA Health Violation (Open)" : "Direct EPA Health Violation (Resolved)",
      severity: openDirect.length > 0 ? "alert" : "amber",
      summary:
        openDirect.length > 0
          ? `${target.name} has ${directSorted.length} direct EPA health-based violation(s) (2022–2026), including ${openDirect.length} still open.`
          : `${target.name} has ${directSorted.length} direct EPA health-based violation(s) (2022–2026), all marked Resolved/Archived by regulators.`,
      caveats,
      primaryChainIndex: pickDefaultChainIndex(upstreamChains),
    };
  }

  const untreatedOpen = [];
  const untreatedResolved = [];
  const unknownChains = [];
  const retreatedChains = [];
  const supplementalChains = [];

  for (let idx = 0; idx < upstreamChains.length; idx++) {
    const ch = upstreamChains[idx];
    if (!ch.violations.length) continue;
    const flags = ch.pipeTreatedFlags.map((f) => String(f || "U").toUpperCase());
    const anyY = flags.includes("Y");
    const allExplicitN = flags.length > 0 && flags.every((f) => f === "N");
    const hasPartialP = flags.includes("P");
    const hasOpen = ch.violations.some((v) => v.isOpen);
    const tInfo = assessDownstreamTreatment(target, ch, ch.violations);

    if (!ch.isPurePurchasedChain) {
      supplementalChains.push({ idx, ch });
      continue;
    }

    if (anyY) {
      if (tInfo.hasProcessData && tInfo.targetsPrimary) {
        retreatedChains.push({ idx, ch, subStatus: "TARGETED_TREATMENT", tInfo });
      } else if (tInfo.hasProcessData && !tInfo.targetsPrimary) {
        (tInfo.uncoveredHasOpen ? untreatedOpen : untreatedResolved).push({ idx, ch, reason: "NON_TARGETED_TREATMENT_ONLY", tInfo });
      } else if (!tInfo.hasDownstreamTp) {
        (hasOpen ? untreatedOpen : untreatedResolved).push({ idx, ch, reason: "SELLER_TREATED_FLAG_NO_LOCAL_TP", tInfo });
      } else {
        retreatedChains.push({ idx, ch, subStatus: "RETREATED", tInfo });
      }
    } else if (allExplicitN) {
      (hasOpen ? untreatedOpen : untreatedResolved).push({ idx, ch, reason: "EXPLICIT_UNTREATED", tInfo });
    } else if (hasPartialP) {
      if (!tInfo.hasDownstreamTp && !tInfo.hasProcessData) {
        (hasOpen ? untreatedOpen : untreatedResolved).push({ idx, ch, reason: "SELLER_TREATED_FLAG_NO_LOCAL_TP", tInfo });
      } else if (tInfo.hasProcessData && !tInfo.targetsPrimary) {
        (tInfo.uncoveredHasOpen ? untreatedOpen : untreatedResolved).push({ idx, ch, reason: "NON_TARGETED_TREATMENT_ONLY", tInfo });
      } else {
        unknownChains.push({ idx, ch, subStatus: "PARTIAL_PIPE_TREATMENT", tInfo });
      }
    } else {
      if (tInfo.hasProcessData && tInfo.targetsPrimary) {
        retreatedChains.push({ idx, ch, subStatus: "TARGETED_TREATMENT", tInfo });
      } else if (tInfo.hasProcessData && !tInfo.targetsPrimary) {
        (tInfo.uncoveredHasOpen ? untreatedOpen : untreatedResolved).push({ idx, ch, reason: "BLANK_FLAG_NON_TARGETED_TP", tInfo });
      } else if (!tInfo.hasDownstreamTp) {
        (hasOpen ? untreatedOpen : untreatedResolved).push({ idx, ch, reason: "BLANK_FLAG_ZERO_LOCAL_TP", tInfo });
      } else {
        unknownChains.push({ idx, ch, subStatus: "UPSTREAM_TREATMENT_UNKNOWN", tInfo });
      }
    }
  }

  const buildUntreatedSummary = (top, reason, tInfo, isOpen) => {
    const topV =
      (reason === "NON_TARGETED_TREATMENT_ONLY" || reason === "BLANK_FLAG_NON_TARGETED_TP") &&
      tInfo.uncoveredViolation
        ? tInfo.uncoveredViolation
        : (top.violations || [])[0] || {};
    const contam = topV.contaminant || "a regulated contaminant";
    const stateWord = isOpen ? "an open/unaddressed" : "a resolved 2022–2026";
    const hopsTxt = `${top.hops} hop${top.hops !== 1 ? "s" : ""} away`;
    const procsTxt = tInfo.processNames.slice(0, 3).join(", ");
    if (reason === "SELLER_TREATED_FLAG_NO_LOCAL_TP") {
      return `${target.name} shows 0 local EPA violations, but upstream supplier ${top.upstreamName} (${hopsTxt}) had ${stateWord} ${contam} violation. Although EPA marks the wholesale pipe as treated by the seller, EPA lists 0 active downstream treatment plants along this route.`;
    }
    if (reason === "NON_TARGETED_TREATMENT_ONLY" || reason === "BLANK_FLAG_NON_TARGETED_TP") {
      return `${target.name} shows 0 local EPA violations, but upstream supplier ${top.upstreamName} (${hopsTxt}) had ${stateWord} ${contam} violation. Downstream plant processes on file in EPA (${procsTxt}) do not target ${contam} — check local tap results.`;
    }
    if (reason === "BLANK_FLAG_ZERO_LOCAL_TP") {
      return `${target.name} shows 0 local EPA violations, but upstream supplier ${top.upstreamName} (${hopsTxt}) had ${stateWord} ${contam} violation. EPA left the pipe treatment flag blank and lists 0 active downstream treatment plants along this route.`;
    }
    return `${target.name} shows 0 local EPA violations, but upstream supplier ${top.upstreamName} (${hopsTxt}) had ${stateWord} ${contam} violation with no downstream re-treatment recorded along the wholesale chain.`;
  };

  if (untreatedOpen.length > 0) {
    const { idx, ch: top, reason, tInfo } = untreatedOpen[0];
    return {
      tier: "UPSTREAM_UNTREATED",
      subStatus: "OPEN",
      treatmentReason: reason,
      label: "Upstream Violation (OPEN) · Check Recommended",
      severity: "alert",
      summary: buildUntreatedSummary(top, reason, tInfo, true),
      caveats,
      primaryChainIndex: idx,
    };
  }
  if (untreatedResolved.length > 0) {
    const { idx, ch: top, reason, tInfo } = untreatedResolved[0];
    return {
      tier: "UPSTREAM_UNTREATED",
      subStatus: "RESOLVED",
      treatmentReason: reason,
      label: "Upstream Violation (Resolved) · Check Recommended",
      severity: "alert",
      summary: buildUntreatedSummary(top, reason, tInfo, false),
      caveats,
      primaryChainIndex: idx,
    };
  }
  if (unknownChains.length > 0) {
    const { idx, ch: top, subStatus } = unknownChains[0];
    const hopsTxt = `${top.hops} hop${top.hops !== 1 ? "s" : ""} away`;
    const isPartial = subStatus === "PARTIAL_PIPE_TREATMENT";
    return {
      tier: "UNKNOWN",
      subStatus,
      treatmentReason: subStatus,
      label: isPartial ? "Partially Treated Wholesale Connection" : "Unknown — EPA Treatment Process Not Listed",
      severity: "amber",
      summary: isPartial
        ? `Upstream supplier ${top.upstreamName} (${hopsTxt}) had a 2022–2026 EPA health violation, and EPA records multiple pipes along this connection where some are treated and others are untreated.`
        : `Upstream supplier ${top.upstreamName} (${hopsTxt}) had a 2022–2026 EPA health violation. Downstream operates a treatment plant, but EPA left both the pipe flag and treatment process list blank — confirm directly with your utility.`,
      caveats,
      primaryChainIndex: idx,
    };
  }
  if (retreatedChains.length > 0) {
    const { idx, ch: top, subStatus, tInfo } = retreatedChains[0];
    const hopsTxt = `${top.hops} hop${top.hops !== 1 ? "s" : ""} away`;
    const topV = (top.violations || [])[0] || {};
    const contam = topV.contaminant || "this contaminant";
    const procsTxt = tInfo.processNames.slice(0, 3).join(", ");
    const isTargeted = subStatus === "TARGETED_TREATMENT" && Boolean(procsTxt);
    return {
      tier: "UPSTREAM_RETREATED_OR_SUPPLEMENTAL",
      subStatus,
      treatmentReason: subStatus,
      label: isTargeted ? "Targeted Downstream Treatment On File" : "Downstream Treatment Plant Recorded — Verify Process",
      severity: "safe",
      summary: isTargeted
        ? `Upstream supplier ${top.upstreamName} (${hopsTxt}) had a 2022–2026 ${contam} notice, and EPA's treatment registry lists downstream processes targeting this contaminant class (${procsTxt}).`
        : `Upstream supplier ${top.upstreamName} (${hopsTxt}) had a 2022–2026 ${contam} notice. EPA records downstream treatment at an active treatment plant, though specific processes are not listed in EPA's registry — verify with your utility.`,
      caveats,
      primaryChainIndex: idx,
    };
  }
  if (supplementalChains.length > 0) {
    const { idx, ch: top } = supplementalChains[0];
    return {
      tier: "UPSTREAM_RETREATED_OR_SUPPLEMENTAL",
      subStatus: "SUPPLEMENTAL",
      treatmentReason: "SUPPLEMENTAL",
      label: "Context Only — Own-Source Secondary Link",
      severity: "safe",
      summary: `${target.name} produces its own primary water and only connects to ${top.upstreamName} as a secondary wholesale link (not sole-source dependency).`,
      caveats,
      primaryChainIndex: idx,
    };
  }

  return {
    tier: "NO_RECORDED_VIOLATION",
    subStatus: "CLEAN_WINDOW",
    treatmentReason: "CLEAN",
    label: "No 2022–2026 Health Violations Recorded",
    severity: "safe",
    summary: `No 2022–2026 health-based EPA violations were recorded for ${target.name} or its permanent upstream wholesale suppliers.`,
    caveats,
    primaryChainIndex: pickDefaultChainIndex(upstreamChains),
  };
}

export function runTraceQuery(db, pwsid, { submissionQuarter = "2026Q3", sourceHashes = {} } = {}) {
  const pid = pwsid.trim().toUpperCase();
  let totalMs = 0;

  // Sequential WITH-collect stages eliminate 5-way OPTIONAL MATCH Cartesian product (O(V+T+S+P+M))!
  const qTarget = `
    MATCH (w:WaterSystem {id: $pwsid})
    OPTIONAL MATCH (w)-[:HAS_VIOLATION]->(v:Violation)
    WITH w, collect(DISTINCT CASE WHEN v IS NULL THEN NULL ELSE {
      id: v.id, violationId: v.violationId, contaminantCode: v.contaminantCode,
      contaminant: v.contaminant, category: v.category, measure: v.measure,
      mcl: v.mcl, unit: v.unit, beginDate: v.beginDate, endDate: v.endDate,
      status: v.status, rtcDate: v.rtcDate, enfCode: v.enfCode, enfDesc: v.enfDesc,
      hasSox: v.hasSox, hasPublicNotice: v.hasPublicNotice, isOpen: v.isOpen, pnTier: v.pnTier
    } END) AS directViolations
    OPTIONAL MATCH (w)-[:HAS_TAP_SAMPLE]->(ts:TapSample)
    WITH w, directViolations, collect(DISTINCT CASE WHEN ts IS NULL THEN NULL ELSE {
      sampleId: ts.sampleId, contaminantCode: ts.contaminantCode, measure: ts.measure,
      measureVal: ts.measureVal, unit: ts.unit, samplingEndDate: ts.samplingEndDate,
      exceedsActionLevel: ts.exceedsActionLevel
    } END) AS tapSamples
    OPTIONAL MATCH (ws:WaterSource)-[:FEEDS_INTAKE]->(w)
    WITH w, directViolations, tapSamples, collect(DISTINCT CASE WHEN ws IS NULL THEN NULL ELSE {
      id: ws.id, name: ws.name, facilityType: ws.facilityType, waterType: ws.waterType
    } END) AS waterSources
    OPTIONAL MATCH (w)-[:OPERATES]->(tp:TreatmentPlant)
    WITH w, directViolations, tapSamples, waterSources,
         collect(DISTINCT CASE WHEN tp IS NULL THEN NULL ELSE {id: tp.id, name: tp.name} END) AS treatmentPlants
    OPTIONAL MATCH (m:WaterSystem)-[mr:SUPPLIES]->(w) WHERE mr.isMutualAid = true
    RETURN w.id AS id, w.name AS name, w.state AS state, w.city AS city, w.zip AS zip,
           w.pop AS pop, w.pwsType AS pwsType, w.primarySource AS primarySource,
           w.isWholesaler AS isWholesaler, w.isSchoolOrDaycare AS isSchoolOrDaycare,
           w.hasLocalWells AS hasLocalWells, w.localWellCount AS localWellCount,
           w.tpCount AS tpCount, w.serviceAreas AS serviceAreas,
           w.officePhone AS officePhone, w.country AS country,
           w.lat AS lat, w.lon AS lon, w.geoSource AS geoSource,
           w.intakeNames AS intakeNames,
           w.treatmentObjectives AS treatmentObjectives,
           w.treatmentProcessCodes AS treatmentProcessCodes,
           w.treatmentProcesses AS treatmentProcesses,
           coalesce(w.pfasTested, false) AS pfasTested,
           coalesce(w.pfasAbove2024Mcl, false) AS pfasAbove2024Mcl,
           coalesce(w.pfasMaxPpt, 0.0) AS pfasMaxPpt,
           coalesce(w.pfasSummary, '') AS pfasSummary,
           coalesce(w.sigDeficiencyCount, 0) AS sigDeficiencyCount,
           coalesce(w.sigDeficiencyDate, '') AS sigDeficiencyDate,
           coalesce(w.sigDeficiencyAreas, '') AS sigDeficiencyAreas,
           directViolations,
           tapSamples,
           waterSources,
           treatmentPlants,
           collect(DISTINCT CASE WHEN m IS NULL THEN NULL ELSE {id: m.id, name: m.name} END) AS mutualAidPeers
  `;
  const rT = execDb(db, qTarget, { pwsid: pid });
  totalMs += rT.elapsedMs;
  if (!rT.rows.length) {
    throw new Error(`WaterSystem ${pid} not found in active Relate WASM store.`);
  }
  const row = rT.rows[0];
  const directViolations = sortViolationsDeterministically((row.directViolations || []).filter(Boolean));
  const rawTapSamples = (row.tapSamples || []).filter(Boolean);
  const waterSources = (row.waterSources || []).filter(Boolean);
  const treatmentPlants = (row.treatmentPlants || []).filter(Boolean);
  const mutualAidPeers = (row.mutualAidPeers || []).filter(Boolean);
  const target = {
    id: row.id,
    name: row.name,
    state: row.state || "",
    city: row.city || "",
    zip: row.zip || "",
    pop: row.pop || 0,
    pwsType: row.pwsType || "",
    primarySource: row.primarySource || "",
    isWholesaler: Boolean(row.isWholesaler),
    isSchoolOrDaycare: Boolean(row.isSchoolOrDaycare),
    hasLocalWells: Boolean(row.hasLocalWells),
    localWellCount: row.localWellCount || 0,
    tpCount: row.tpCount || 0,
    serviceAreas: row.serviceAreas || "",
    officePhone: row.officePhone || "",
    country: row.country || "US",
    lat: row.lat,
    lon: row.lon,
    geoSource: row.geoSource || "",
    intakeNames: row.intakeNames || "",
    treatmentObjectives: row.treatmentObjectives || "",
    treatmentProcessCodes: row.treatmentProcessCodes || "",
    treatmentProcesses: row.treatmentProcesses || "",
    pfasTested: Boolean(row.pfasTested),
    pfasAbove2024Mcl: Boolean(row.pfasAbove2024Mcl),
    pfasMaxPpt: Number(row.pfasMaxPpt || 0),
    pfasSummary: row.pfasSummary || "",
    sigDeficiencyCount: Number(row.sigDeficiencyCount || 0),
    sigDeficiencyDate: row.sigDeficiencyDate || "",
    sigDeficiencyAreas: row.sigDeficiencyAreas || "",
  };

  const qUp = `MATCH (target:WaterSystem {id: $pwsid})
MATCH p = (target)<-[rels:SUPPLIES*1..5]-(src:WaterSystem)
WHERE all(r IN rels WHERE r.isMutualAid = false)
  AND src.id <> target.id
  AND all(i IN range(0, size(nodes(p)) - 2) WHERE none(j IN range(i + 1, size(nodes(p)) - 1) WHERE nodes(p)[i].id = nodes(p)[j].id))
WITH p, src, reverse(nodes(p)) AS orderedNodes, reverse(rels) AS orderedRels
WITH p, src, orderedNodes, orderedRels,
     all(n IN tail(orderedNodes) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP']) AS isPurePurchasedChain
OPTIONAL MATCH (src)-[:HAS_VIOLATION]->(v:Violation)
RETURN length(p) AS hops,
       isPurePurchasedChain,
       [n IN orderedNodes | {
         id: n.id, name: n.name, state: n.state, city: n.city, zip: n.zip, pop: n.pop,
         pwsType: n.pwsType, primarySource: n.primarySource, isWholesaler: n.isWholesaler,
         isSchoolOrDaycare: n.isSchoolOrDaycare, hasLocalWells: n.hasLocalWells,
         localWellCount: n.localWellCount, tpCount: n.tpCount, serviceAreas: n.serviceAreas,
         officePhone: n.officePhone, country: n.country, lat: n.lat, lon: n.lon,
         geoSource: n.geoSource, intakeNames: n.intakeNames,
         treatmentObjectives: n.treatmentObjectives,
         treatmentProcessCodes: n.treatmentProcessCodes,
         treatmentProcesses: n.treatmentProcesses,
         pfasTested: coalesce(n.pfasTested, false),
         pfasAbove2024Mcl: coalesce(n.pfasAbove2024Mcl, false),
         pfasMaxPpt: coalesce(n.pfasMaxPpt, 0.0),
         pfasSummary: coalesce(n.pfasSummary, ''),
         sigDeficiencyCount: coalesce(n.sigDeficiencyCount, 0),
         sigDeficiencyDate: coalesce(n.sigDeficiencyDate, ''),
         sigDeficiencyAreas: coalesce(n.sigDeficiencyAreas, '')
       }] AS chainNodes,
       [r IN orderedRels | {
         buyerTreated: r.buyerTreated, sellerTreatment: r.sellerTreatment,
         facilityName: r.facilityName, connCount: r.connCount, isMultiHopCycle: r.isMultiHopCycle
       }] AS chainPipes,
       src.id AS upstreamId,
       src.name AS upstreamName,
       collect(DISTINCT CASE WHEN v IS NULL THEN NULL ELSE {
         id: v.id, violationId: v.violationId, contaminantCode: v.contaminantCode,
         contaminant: v.contaminant, category: v.category, measure: v.measure,
         mcl: v.mcl, unit: v.unit, beginDate: v.beginDate, endDate: v.endDate,
         status: v.status, rtcDate: v.rtcDate, enfCode: v.enfCode, enfDesc: v.enfDesc,
         hasSox: v.hasSox, hasPublicNotice: v.hasPublicNotice, isOpen: v.isOpen, pnTier: v.pnTier
       } END) AS violations
ORDER BY hops ASC, src.id ASC`;

  const rUp = execDb(db, qUp, { pwsid: pid });
  totalMs += rUp.elapsedMs;

  const upstreamChains = rUp.rows.map((r) => ({
    hops: r.hops,
    isPurePurchasedChain: Boolean(r.isPurePurchasedChain),
    upstreamId: r.upstreamId,
    upstreamName: r.upstreamName,
    chainNodes: r.chainNodes || [],
    chainPipes: r.chainPipes || [],
    pipeTreatedFlags: (r.chainPipes || []).map((p) => p.buyerTreated || "U"),
    violations: sortViolationsDeterministically((r.violations || []).filter(Boolean)),
  }));

  const tapSamples = annotateTapSamplesTemporally(rawTapSamples, directViolations, upstreamChains);

  const originIds = Array.from(new Set(upstreamChains.map((c) => c.upstreamId)));
  let originWaterSources = [];
  if (originIds.length > 0) {
    const rOrigSrc = execDb(
      db,
      `MATCH (ws:WaterSource)-[:FEEDS_INTAKE]->(w:WaterSystem)
       WHERE w.id IN $ids
       RETURN DISTINCT ws.id AS id, ws.name AS name, ws.facilityType AS facilityType, ws.waterType AS waterType`,
      { ids: originIds }
    );
    totalMs += rOrigSrc.elapsedMs;
    originWaterSources = rOrigSrc.rows;
  }

  const contamCodes = Array.from(
    new Set(
      [
        ...directViolations.map((v) => v.contaminantCode),
        ...upstreamChains.flatMap((c) => c.violations.map((v) => v.contaminantCode)),
      ].filter(Boolean)
    )
  );
  let filterGuidance = [];
  if (contamCodes.length > 0) {
    const rF = execDb(
      db,
      `MATCH (c:Contaminant)-[rb:REDUCED_BY]->(f:FilterStandard)
       WHERE c.code IN $codes
       RETURN c.code AS contaminantCode, c.name AS contaminant, c.group AS group,
              f.id AS filterId, f.name AS filterName, f.standardCode AS standardCode,
              rb.works AS works, rb.note AS note
       ORDER BY c.code ASC, rb.works DESC`,
      { codes: contamCodes }
    );
    totalMs += rF.elapsedMs;
    filterGuidance = rF.rows;
  }

  const verdict = classifyVerdict(target, directViolations, upstreamChains);

  const seenMap = new Map();
  seenMap.set(target.id, target.name);
  for (const ch of upstreamChains) {
    for (const n of ch.chainNodes) {
      if (!seenMap.has(n.id)) seenMap.set(n.id, n.name);
    }
  }
  const evidenceLinks = Array.from(seenMap.entries()).map(([id, name]) => ({
    pwsid: id,
    name,
    echoDetailedFacilityReport: `https://echo.epa.gov/detailed-facility-report?fid=${id}`,
    envirofactsViolationsJson: `https://data.epa.gov/efservice/VIOLATION/PWSID/${id}/JSON`,
    envirofactsFacilitiesJson: `https://data.epa.gov/efservice/WATER_SYSTEM_FACILITY/PWSID/${id}/JSON`,
  }));

  // Also fetch downstream buyers & pipes (up to 2 hops) so clicking ANY wholesale/origin dot renders real distribution pipes!
  const qDown = `
    MATCH (target:WaterSystem {id: $pwsid})
    MATCH p = (target)-[rels:SUPPLIES*1..2]->(d:WaterSystem)
    WHERE all(r IN rels WHERE r.isMutualAid = false)
      AND all(n IN tail(nodes(p)) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP'])
    WITH target, d, min(length(p)) AS hops,
         collect({
           fromId: nodes(p)[-2].id,
           toId: d.id,
           fromLon: nodes(p)[-2].lon,
           fromLat: nodes(p)[-2].lat,
           toLon: d.lon,
           toLat: d.lat,
           buyerTreated: rels[-1].buyerTreated
         }) AS segs
    WITH collect({
           id: d.id, name: d.name, state: d.state, city: d.city, pop: d.pop,
           primarySource: d.primarySource, lat: d.lat, lon: d.lon, hops: hops,
           seg: segs[0]
         }) AS allDown
    RETURN size(allDown) AS totalCount,
           reduce(s = 0, x IN allDown | s + coalesce(x.pop, 0)) AS totalPop,
           allDown
  `;
  const rDown = execDb(db, qDown, { pwsid: pid });
  totalMs += rDown.elapsedMs;
  const downRow = rDown.rows[0] || { totalCount: 0, totalPop: 0, allDown: [] };
  const allDownSorted = [...(downRow.allDown || [])].sort(
    (a, b) => (a.hops - b.hops) || ((b.pop || 0) - (a.pop || 0))
  );

  // Pick top 8 downstream buyers (prioritizing relays feeding top pop + largest towns) and keep parent relays for hop-2 edges
  const byDownId = new Map(allDownSorted.map((x) => [x.id, x]));
  const pickedIds = new Set();
  const topDown = [];
  for (const item of allDownSorted) {
    if (topDown.length >= 8) break;
    if (!pickedIds.has(item.id)) {
      pickedIds.add(item.id);
      topDown.push(item);
      if (item.seg?.fromId && item.seg.fromId !== pid && !pickedIds.has(item.seg.fromId) && byDownId.has(item.seg.fromId)) {
        pickedIds.add(item.seg.fromId);
        topDown.push(byDownId.get(item.seg.fromId));
      }
    }
  }

  const downstreamBuyers = topDown.map((x) => ({
    id: x.id,
    name: x.name,
    state: x.state || "",
    city: x.city || "",
    pop: x.pop || 0,
    primarySource: x.primarySource || "",
    lat: x.lat,
    lon: x.lon,
    hops: x.hops,
  }));

  const downEdgeDedup = new Map();
  for (const x of topDown) {
    const seg = x.seg;
    if (seg && seg.fromLon != null && seg.fromLat != null && seg.toLon != null && seg.toLat != null) {
      const k = `${seg.fromId}->${seg.toId}`;
      if (!downEdgeDedup.has(k)) {
        downEdgeDedup.set(k, {
          fromId: seg.fromId,
          toId: seg.toId,
          from: [seg.fromLon, seg.fromLat],
          to: [seg.toLon, seg.toLat],
          buyerTreated: seg.buyerTreated || "U",
        });
      }
    }
  }
  const downstreamEdges = Array.from(downEdgeDedup.values());

  return {
    target,
    verdict,
    directViolations,
    upstreamChains,
    downstreamBuyers,
    downstreamEdges,
    downstreamTotalCount: Number(downRow.totalCount || 0),
    downstreamTotalPop: Number(downRow.totalPop || 0),
    waterSources,
    originWaterSources,
    treatmentPlants,
    tapSamples,
    mutualAidPeers,
    filterGuidance,
    evidenceLinks,
    cypher: (upstreamChains.length > 0 ? qUp : qDown).replace("$pwsid", `'${pid}'`),
    elapsedMs: Number(totalMs.toFixed(2)),
    sourceHashes,
    submissionQuarter,
  };
}

export function runOutageQuery(db, wholesalerId) {
  const hid = wholesalerId.trim().toUpperCase();
  let totalMs = 0;

  const rHub = execDb(
    db,
    `MATCH (w:WaterSystem {id: $id})
     OPTIONAL MATCH (ws:WaterSource)-[:FEEDS_INTAKE]->(w)
     RETURN w.id AS id, w.name AS name, w.state AS state, w.city AS city, w.zip AS zip,
            w.pop AS pop, w.pwsType AS pwsType, w.primarySource AS primarySource,
            w.isWholesaler AS isWholesaler, w.isSchoolOrDaycare AS isSchoolOrDaycare,
            w.hasLocalWells AS hasLocalWells, w.localWellCount AS localWellCount,
            w.tpCount AS tpCount, w.serviceAreas AS serviceAreas,
            w.officePhone AS officePhone, w.country AS country,
            w.lat AS lat, w.lon AS lon, w.geoSource AS geoSource, w.intakeNames AS intakeNames,
            collect(DISTINCT CASE WHEN ws IS NULL THEN NULL ELSE {
              id: ws.id, name: ws.name, facilityType: ws.facilityType, waterType: ws.waterType
            } END) AS srcs`,
    { id: hid }
  );
  totalMs += rHub.elapsedMs;
  if (!rHub.rows.length) throw new Error(`Wholesaler ${hid} not found`);
  const hr = rHub.rows[0];
  const hubWaterSources = (hr.srcs || []).filter(Boolean);
  const hub = { ...hr };
  delete hub.srcs;

  // True post-outage surviving reachability + exact real EPA backup suppliers & surviving pipes
  // (matches queries/03_outage_spof.cypher — node-simple, d.id <> hub.id, 100% real EPA data!)
  // NOTE: Downstream pipe geometry (`qEdges`) is fetched ONCE in a dedicated lightweight query
  // instead of repeating 350+ edges across all 321 Chicago rows (eliminates ~99% JSON serialization lag!).
  const qEdges = `MATCH (hub:WaterSystem {id: $wholesalerId})
MATCH p = (hub)-[rels:SUPPLIES*1..5]->(d:WaterSystem)
WHERE all(r IN rels WHERE r.isMutualAid = false)
  AND d.id <> hub.id
  AND all(i IN range(0, size(nodes(p)) - 2) WHERE none(j IN range(i + 1, size(nodes(p)) - 1) WHERE nodes(p)[i].id = nodes(p)[j].id))
  AND all(n IN tail(nodes(p)) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP'])
RETURN DISTINCT
       nodes(p)[-2].id AS fromId,
       d.id AS toId,
       nodes(p)[-2].lat AS fromLat,
       nodes(p)[-2].lon AS fromLon,
       d.lat AS toLat,
       d.lon AS toLon,
       nodes(p)[1].id AS hop1Id`;

  const qOutage = `MATCH (hub:WaterSystem {id: $wholesalerId})
MATCH p = (hub)-[rels:SUPPLIES*1..5]->(d:WaterSystem)
WHERE all(r IN rels WHERE r.isMutualAid = false)
  AND d.id <> hub.id
  AND all(i IN range(0, size(nodes(p)) - 2) WHERE none(j IN range(i + 1, size(nodes(p)) - 1) WHERE nodes(p)[i].id = nodes(p)[j].id))
  AND all(n IN tail(nodes(p)) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP'])
WITH hub, collect(DISTINCT d) AS impacted
WITH hub, impacted, [x IN impacted | x.id] + [hub.id] AS cutSubtreeIds
UNWIND impacted AS d
OPTIONAL MATCH sp = (d)<-[sr:SUPPLIES*1..5]-(alt:WaterSystem)
WHERE all(r IN sr WHERE r.isMutualAid = false)
  AND NOT alt.id IN cutSubtreeIds
  AND none(n IN nodes(sp) WHERE n.id = hub.id)
  AND all(i IN range(0, size(nodes(sp)) - 2) WHERE none(j IN range(i + 1, size(nodes(sp)) - 1) WHERE nodes(sp)[i].id = nodes(sp)[j].id))
  AND all(n IN tail(reverse(nodes(sp))) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP'])
WITH d,
     count(DISTINCT alt) AS survivingAlternateSources,
     [x IN collect(DISTINCT CASE WHEN alt IS NULL THEN NULL ELSE {
       id: alt.id, name: alt.name, lat: alt.lat, lon: alt.lon
     } END) WHERE x IS NOT NULL] AS backupSuppliers,
     [x IN collect(DISTINCT CASE WHEN sp IS NULL THEN NULL ELSE [
       n IN reverse(nodes(sp)) | {id: n.id, name: n.name, lat: n.lat, lon: n.lon}
     ] END) WHERE x IS NOT NULL] AS backupPaths,
     cutSubtreeIds
OPTIONAL MATCH (em:WaterSystem)-[eb:EMERGENCY_BACKUP]->(d)
WHERE NOT em.id IN cutSubtreeIds
WITH d, survivingAlternateSources, backupSuppliers, backupPaths,
     [x IN collect(DISTINCT CASE WHEN em IS NULL THEN NULL ELSE {
       id: em.id, name: em.name, avail: eb.avail, lat: em.lat, lon: em.lon
     } END) WHERE x IS NOT NULL] AS emergencyBackupSuppliers
RETURN d.id AS id, d.name AS name, d.state AS state, d.city AS city,
       d.pop AS pop, d.isSchoolOrDaycare AS isSchoolOrDaycare,
       d.hasLocalWells AS hasLocalWells, d.localWellCount AS localWellCount,
       d.lat AS lat, d.lon AS lon,
       survivingAlternateSources AS independentBackupSuppliers,
       (survivingAlternateSources = 0) AS isSinglePointOfFailure,
       backupSuppliers,
       backupPaths,
       emergencyBackupSuppliers
ORDER BY isSinglePointOfFailure DESC, d.pop DESC, d.id ASC`;

  const rOut = execDb(db, qOutage, { wholesalerId: hid });
  totalMs += rOut.elapsedMs;
  const rEdges = rOut.rows.length > 0 ? execDb(db, qEdges, { wholesalerId: hid }) : { rows: [], elapsedMs: 0 };
  totalMs += rEdges.elapsedMs;

  const rawEdgeRows = rEdges.rows || [];
  const viaRelayByTown = new Map();
  const edgeDedup = new Map();

  for (const er of rawEdgeRows) {
    if (er.hop1Id && er.hop1Id !== er.toId && !viaRelayByTown.has(er.toId)) {
      viaRelayByTown.set(er.toId, er.hop1Id);
    }
    const key = `${er.fromId}->${er.toId}`;
    if (!edgeDedup.has(key) && er.fromLon != null && er.fromLat != null && er.toLon != null && er.toLat != null) {
      edgeDedup.set(key, {
        fromId: er.fromId,
        toId: er.toId,
        from: [er.fromLon, er.fromLat],
        to: [er.toLon, er.toLat],
      });
    }
  }

  const backupEdgeDedup = new Map();
  const backupSupplierDedup = new Map();

  const towns = rOut.rows.map((r) => {
    const rawSuppliers = (r.backupSuppliers || []).filter(Boolean);
    rawSuppliers.sort((a, b) => String(a.id).localeCompare(String(b.id)));
    for (const sup of rawSuppliers) {
      if (!backupSupplierDedup.has(sup.id)) {
        backupSupplierDedup.set(sup.id, {
          id: sup.id,
          name: sup.name,
          lat: sup.lat ?? null,
          lon: sup.lon ?? null,
        });
      }
    }

    // Collect real verified EPA surviving pipe segments along every backup path (sorted shortest-first)
    const rawPaths = (r.backupPaths || []).filter((p) => Array.isArray(p) && p.length >= 2);
    rawPaths.sort((a, b) => a.length - b.length);
    for (const pathNodes of rawPaths.slice(0, 3)) {
      for (let i = 0; i < pathNodes.length - 1; i++) {
        const a = pathNodes[i];
        const b = pathNodes[i + 1];
        if (!a || !b || a.lon == null || a.lat == null || b.lon == null || b.lat == null) continue;
        const ek = `${a.id}->${b.id}`;
        if (!backupEdgeDedup.has(ek)) {
          backupEdgeDedup.set(ek, {
            fromId: a.id,
            fromName: a.name,
            toId: b.id,
            toName: b.name,
            from: [a.lon, a.lat],
            to: [b.lon, b.lat],
          });
        }
      }
    }

    return {
      id: r.id,
      name: r.name,
      state: r.state || "",
      city: r.city || "",
      pop: r.pop || 0,
      isSchoolOrDaycare: Boolean(r.isSchoolOrDaycare),
      hasLocalWells: Boolean(r.hasLocalWells),
      localWellCount: Number(r.localWellCount || 0),
      lat: r.lat,
      lon: r.lon,
      independentBackupSuppliers: r.independentBackupSuppliers || 0,
      isSinglePointOfFailure: Boolean(r.isSinglePointOfFailure),
      viaRelayId: viaRelayByTown.get(r.id) || null,
      backupSuppliers: rawSuppliers.map((s) => ({
        id: s.id,
        name: s.name,
        lat: s.lat ?? null,
        lon: s.lon ?? null,
      })),
      emergencyBackupSuppliers: (r.emergencyBackupSuppliers || [])
        .filter(Boolean)
        .sort((a, b) => String(a.id).localeCompare(String(b.id)))
        .map((e) => ({
          id: e.id,
          name: e.name,
          avail: e.avail || "E",
          lat: e.lat ?? null,
          lon: e.lon ?? null,
        })),
    };
  });

  const relayCounts = new Map();
  for (const t of towns) {
    if (t.viaRelayId && t.isSinglePointOfFailure) {
      const cur = relayCounts.get(t.viaRelayId) || { count: 0, pop: 0 };
      cur.count += 1;
      cur.pop += t.pop;
      relayCounts.set(t.viaRelayId, cur);
    }
  }
  const townMap = new Map(towns.map((t) => [t.id, t]));
  const relays = Array.from(relayCounts.entries())
    .map(([rid, stats]) => {
      const n = townMap.get(rid);
      return n && n.lat != null && n.lon != null
        ? { id: rid, name: n.name, pop: n.pop, lat: n.lat, lon: n.lon, downstreamCount: stats.count, downstreamPop: stats.pop }
        : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.downstreamPop - a.downstreamPop)
    .slice(0, 5);

  const spofs = towns.filter((t) => t.isSinglePointOfFailure);
  const backups = towns.filter((t) => !t.isSinglePointOfFailure);

  return {
    hub,
    hubWaterSources,
    towns,
    edges: Array.from(edgeDedup.values()),
    backupEdges: Array.from(backupEdgeDedup.values()),
    backupSuppliersList: Array.from(backupSupplierDedup.values()),
    relays,
    spofTowns: spofs.length,
    spofPop: spofs.reduce((s, x) => s + x.pop, 0),
    backupTowns: backups.length,
    backupPop: backups.reduce((s, x) => s + x.pop, 0),
    schoolsAtRisk: spofs.filter((x) => x.isSchoolOrDaycare).length,
    cypher: qOutage.replace("$wholesalerId", `'${hid}'`),
    elapsedMs: Number(totalMs.toFixed(2)),
  };
}

export function runHazardBoxQuery(db, minLat, minLon, maxLat, maxLon) {
  // Exact uncapped totals + zero-downstream preservation (matches queries/04_geospatial_hazard_box.cypher!)
  const qBox = `MATCH (origin:WaterSystem)
WHERE point.withinBBox(
        origin.loc,
        point({latitude: $minLat, longitude: $minLon}),
        point({latitude: $maxLat, longitude: $maxLon})
      )
WITH collect(DISTINCT origin) AS insideSystems,
     collect(DISTINCT origin.id) AS insideIds
UNWIND insideSystems AS src
OPTIONAL MATCH p = (src)-[rels:SUPPLIES*1..5]->(d:WaterSystem)
WHERE all(r IN rels WHERE r.isMutualAid = false)
  AND d.id <> src.id
  AND all(i IN range(0, size(nodes(p)) - 2) WHERE none(j IN range(i + 1, size(nodes(p)) - 1) WHERE nodes(p)[i].id = nodes(p)[j].id))
  AND all(n IN tail(nodes(p)) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP'])
WITH insideIds, [x IN collect(DISTINCT d) WHERE x IS NOT NULL] AS downstreamAll
WITH insideIds, downstreamAll, [x IN downstreamAll | x.id] + insideIds AS impactedIds
UNWIND (CASE WHEN size(downstreamAll) = 0 THEN [NULL] ELSE downstreamAll END) AS d
OPTIONAL MATCH sp = (d)<-[sr:SUPPLIES*1..5]-(alt:WaterSystem)
WHERE d IS NOT NULL
  AND all(r IN sr WHERE r.isMutualAid = false)
  AND NOT alt.id IN impactedIds
  AND none(n IN nodes(sp) WHERE n.id IN insideIds)
  AND all(i IN range(0, size(nodes(sp)) - 2) WHERE none(j IN range(i + 1, size(nodes(sp)) - 1) WHERE nodes(sp)[i].id = nodes(sp)[j].id))
  AND all(n IN tail(reverse(nodes(sp))) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP'])
WITH insideIds, d, count(DISTINCT alt) AS backupCount
WITH insideIds,
     [x IN collect(CASE WHEN d IS NULL THEN NULL ELSE {
       id: d.id, name: d.name, state: d.state, pop: d.pop, lat: d.lat, lon: d.lon,
       outsideHazardBox: NOT (d.id IN insideIds),
       backupCount: backupCount,
       losesOnlyPermanentSource: (backupCount = 0)
     } END) WHERE x IS NOT NULL] AS allImpacted
WITH size(insideIds) AS totalSystemsInBox,
     size(allImpacted) AS totalDownstreamSystems,
     size([x IN allImpacted WHERE x.outsideHazardBox]) AS totalOutsideDownstreamSystems,
     reduce(s = 0, x IN allImpacted | s + CASE WHEN x.outsideHazardBox THEN x.pop ELSE 0 END) AS totalOutsideDownstreamPop,
     size([x IN allImpacted WHERE x.outsideHazardBox AND x.losesOnlyPermanentSource]) AS totalOutsideSpofSystems,
     reduce(s = 0, x IN allImpacted | s + CASE WHEN x.outsideHazardBox AND x.losesOnlyPermanentSource THEN x.pop ELSE 0 END) AS totalOutsideSpofPop,
     allImpacted
UNWIND (CASE WHEN size(allImpacted) = 0 THEN [NULL] ELSE allImpacted END) AS item
RETURN totalSystemsInBox,
       totalDownstreamSystems,
       totalOutsideDownstreamSystems,
       totalOutsideDownstreamPop,
       totalOutsideSpofSystems,
       totalOutsideSpofPop,
       CASE WHEN item IS NULL THEN NULL ELSE item.id END AS id,
       CASE WHEN item IS NULL THEN NULL ELSE item.name END AS name,
       CASE WHEN item IS NULL THEN NULL ELSE item.state END AS state,
       CASE WHEN item IS NULL THEN 0 ELSE item.pop END AS pop,
       CASE WHEN item IS NULL THEN NULL ELSE item.lat END AS lat,
       CASE WHEN item IS NULL THEN NULL ELSE item.lon END AS lon,
       CASE WHEN item IS NULL THEN false ELSE item.outsideHazardBox END AS outsideHazardBox,
       CASE WHEN item IS NULL THEN 0 ELSE item.backupCount END AS backupCount,
       CASE WHEN item IS NULL THEN false ELSE item.losesOnlyPermanentSource END AS losesOnlyPermanentSource
ORDER BY outsideHazardBox DESC, losesOnlyPermanentSource DESC, pop DESC, id ASC
LIMIT 100`;

  const res = execDb(db, qBox, { minLat, minLon, maxLat, maxLon });
  const r0 = res.rows[0] || {};
  const towns = res.rows
    .filter((r) => r.id != null)
    .map((r) => ({
      id: r.id,
      name: r.name,
      state: r.state || "",
      pop: r.pop || 0,
      lat: r.lat,
      lon: r.lon,
      outsideHazardBox: Boolean(r.outsideHazardBox),
      backupCount: r.backupCount || 0,
      losesOnlyPermanentSource: Boolean(r.losesOnlyPermanentSource),
    }));
  return {
    bbox: [minLat, minLon, maxLat, maxLon],
    insideCount: Number(r0.totalSystemsInBox || 0),
    totalDownstreamCount: Number(r0.totalDownstreamSystems || towns.length),
    outsideCount: Number(r0.totalOutsideDownstreamSystems || 0),
    outsidePop: Number(r0.totalOutsideDownstreamPop || 0),
    outsideSpofCount: Number(r0.totalOutsideSpofSystems || 0),
    outsideSpofPop: Number(r0.totalOutsideSpofPop || 0),
    towns,
    cypher: qBox
      .replace("$minLat", minLat.toFixed(4))
      .replace("$minLon", minLon.toFixed(4))
      .replace("$maxLat", maxLat.toFixed(4))
      .replace("$maxLon", maxLon.toFixed(4)),
    elapsedMs: Number(res.elapsedMs.toFixed(2)),
  };
}

export function runBlindspotsQuery(db) {
  const q = `MATCH (w:WaterSystem)-[:HAS_VIOLATION]->(v:Violation)
WHERE w.pop = 0
WITH w, count(DISTINCT v) AS violationCount,
     count(DISTINCT CASE WHEN v.isOpen THEN v END) AS openViolationCount
MATCH p = (w)-[rels:SUPPLIES*1..5]->(d:WaterSystem)
WHERE all(r IN rels WHERE r.isMutualAid = false)
  AND all(n IN tail(nodes(p)) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP'])
WITH w, violationCount, openViolationCount, collect(DISTINCT d) AS downstreamSystems
WITH w, violationCount, openViolationCount, downstreamSystems,
     size(downstreamSystems) AS townsFed,
     reduce(s = 0, x IN downstreamSystems | s + x.pop) AS realResidents,
     size([x IN downstreamSystems WHERE x.isSchoolOrDaycare = true]) AS schoolsFed
WHERE realResidents > 0
RETURN w.id AS wholesalerId, w.name AS wholesalerName, w.state AS state,
       w.pop AS epaListedPop, violationCount, openViolationCount,
       townsFed, schoolsFed, realResidents, w.intakeNames AS waterSources
ORDER BY realResidents DESC
LIMIT 25`;
  const res = execDb(db, q);
  return { rows: res.rows, elapsedMs: Number(res.elapsedMs.toFixed(2)), cypher: q };
}

export function hasSystemQuery(db, pwsid) {
  const pid = String(pwsid || "").trim().toUpperCase();
  if (!pid) return false;
  const r = execDb(db, "MATCH (w:WaterSystem {id: $id}) RETURN w.id AS id LIMIT 1", { id: pid });
  return r.rows.length > 0;
}

const TILE_DEG = 0.25;

export function getSpatialTileKeys(lat, lon, ringRadius = 1) {
  const lb = Math.floor(lat / TILE_DEG);
  const ob = Math.floor(lon / TILE_DEG);
  const keys = [];
  for (let dl = -ringRadius; dl <= ringRadius; dl++) {
    for (let dox = -ringRadius; dox <= ringRadius; dox++) {
      keys.push(`${lb + dl}:${ob + dox}`);
    }
  }
  return keys;
}

/**
 * 100% Offline Graph-Native O(1) Spatial-Tile Lookup (`SpatialTile -> ServiceArea <- WaterSystem`).
 * Uses Relate's indexed range seek on `SpatialTile(key)` covering a 3x3 grid (expanding once
 * to 5x5 if sparse, strictly capped at 80 km / 50 mi with ZERO cross-country teleport!).
 */
export function runSpatialTileLookupQuery(db, lat, lon, maxDistanceKm = 80) {
  const qTile = `UNWIND $tileKeys AS tk
MATCH (t:SpatialTile {key: tk})
MATCH (t)-[:COVERS]->(sa:ServiceArea)<-[:SERVES_AREA]-(w:WaterSystem)
WITH DISTINCT w, sa,
     point.distance(
       point({latitude: sa.lat, longitude: sa.lon}),
       point({latitude: $lat, longitude: $lon})
     ) AS rawDistM
WHERE rawDistM <= $maxDistKm * 1000.0
WITH w, sa, round(rawDistM / 100.0) / 10.0 AS distanceKm
WITH w, sa, distanceKm,
     (distanceKm <= sa.radiusKm + 1.5) AS insideServedZone,
     (sa.kind IN ['City', 'ZIP']) AS isSpecificPlace,
     (w.pop > 0) AS servesResidents
ORDER BY insideServedZone DESC, isSpecificPlace DESC, distanceKm ASC, sa.radiusKm ASC, sa.id ASC
WITH w, servesResidents,
     head(collect({
       sa: sa,
       distanceKm: distanceKm,
       insideServedZone: insideServedZone,
       isSpecificPlace: isSpecificPlace
     })) AS best
WITH w, servesResidents, best.sa AS sa, best.distanceKm AS distanceKm,
     best.insideServedZone AS insideServedZone, best.isSpecificPlace AS isSpecificPlace
ORDER BY insideServedZone DESC, isSpecificPlace DESC,
         CASE WHEN insideServedZone THEN w.pop ELSE 0 END DESC,
         servesResidents DESC, distanceKm ASC, w.pop DESC, w.id ASC
RETURN w.id AS id,
       w.name AS name,
       w.state AS state,
       w.city AS city,
       w.zip AS zip,
       w.pop AS pop,
       w.primarySource AS primarySource,
       w.lat AS lat,
       w.lon AS lon,
       sa.name AS matchedPlace,
       sa.kind AS matchKind,
       sa.lat AS areaLat,
       sa.lon AS areaLon,
       sa.radiusKm AS areaRadiusKm,
       insideServedZone,
       distanceKm
LIMIT 8`;

  let totalMs = 0;
  for (const ring of [1, 2]) {
    const tileKeys = getSpatialTileKeys(lat, lon, ring);
    const res = execDb(db, qTile, { tileKeys, lat, lon, maxDistKm: maxDistanceKm });
    totalMs += res.elapsedMs;
    if (res.rows.length > 0) {
      // Deduplicate by utility id (keeping best-matched served area per utility)
      const seen = new Set();
      const hits = [];
      for (const r of res.rows) {
        if (!seen.has(r.id)) {
          seen.add(r.id);
          hits.push(r);
        }
      }
      return {
        hits,
        elapsedMs: Number(totalMs.toFixed(2)),
        maxDistanceKm,
        tileKeys,
        cypher: qTile,
      };
    }
  }
  return { hits: [], elapsedMs: Number(totalMs.toFixed(2)), maxDistanceKm, tileKeys: getSpatialTileKeys(lat, lon, 2), cypher: qTile };
}

export function runNearestSystemQuery(db, lat, lon, maxDistanceKm = 80) {
  return runSpatialTileLookupQuery(db, lat, lon, maxDistanceKm);
}

/**
 * Real Q08 Counterfactual "+1 Backup Pipe" Planner (matches queries/08_planner_intertie_candidates.cypher).
 * Given a failed wholesale hub and a cut-off town/relay (`targetId`), finds real nearby surviving
 * US water utilities within 35 km (`point.distance`) outside the failed hub's cascade AND computes
 * the exact number of single-point-of-failure utilities & residents rescued by adding 1 backup tie.
 */
export function runPlannerCandidatesQuery(db, wholesalerId, targetId) {
  const hid = String(wholesalerId || "").trim().toUpperCase();
  const tid = String(targetId || "").trim().toUpperCase();
  let totalMs = 0;

  // Compute exact SPOF towns rescued by feeding `targetId` (excludes downstream towns that
  // ALREADY have an independent surviving permanent path bypassing `wholesalerId`!).
  // CRITICAL: Anchor the variable-length walk on bound `d` (`(d)<-[sr:SUPPLIES*1..5]-(src)`)
  // so Relate expands backward from `d` in O(1) ms instead of scanning all 18,593 `src` nodes!
  const qTarget = `MATCH (hub:WaterSystem {id: $wholesalerId})
MATCH (t:WaterSystem {id: $targetId})
OPTIONAL MATCH p = (t)-[rels:SUPPLIES*0..5]->(d:WaterSystem)
WHERE all(r IN rels WHERE r.isMutualAid = false)
  AND all(n IN tail(nodes(p)) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP'])
WITH hub, t, collect(DISTINCT d) AS reach
UNWIND reach AS d
WITH hub, t, d
WHERE d IS NOT NULL
OPTIONAL MATCH surviving = (d)<-[sr:SUPPLIES*1..5]-(src:WaterSystem)
WHERE src.id <> hub.id
  AND NOT (src.primarySource IN ['SWP', 'GWP', 'GUP'])
  AND all(r IN sr WHERE r.isMutualAid = false)
  AND none(n IN nodes(surviving) WHERE n.id = hub.id)
  AND all(n IN tail(reverse(nodes(surviving))) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP'])
WITH t, d, count(DISTINCT src) AS survivingBackups
RETURN t.id AS id, t.name AS name, t.lat AS lat, t.lon AS lon, t.pop AS pop,
       collect(CASE WHEN survivingBackups = 0 THEN {id: d.id, pop: d.pop} ELSE NULL END) AS spofRescued`;
  const rTgt = execDb(db, qTarget, { wholesalerId: hid, targetId: tid });
  totalMs += rTgt.elapsedMs;
  if (!rTgt.rows.length) throw new Error(`Target system ${tid} not found`);
  const tgt = rTgt.rows[0];

  const qCand = `MATCH (hub:WaterSystem {id: $wholesalerId})
MATCH (relay:WaterSystem {id: $relayId})
OPTIONAL MATCH p = (hub)-[rels:SUPPLIES*1..5]->(d:WaterSystem)
WHERE all(r IN rels WHERE r.isMutualAid = false)
  AND all(n IN tail(nodes(p)) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP'])
WITH hub, relay, [hub.id] + [x IN collect(DISTINCT d.id) WHERE x IS NOT NULL] AS cutIds
MATCH (cand:WaterSystem)
WHERE NOT cand.id IN cutIds
  AND cand.pop > 0
  AND cand.loc IS NOT NULL
  AND relay.loc IS NOT NULL
WITH relay, cand, point.distance(cand.loc, relay.loc) AS distM
WHERE distM <= 35000
WITH cand,
     round(distM / 100.0) / 10.0 AS distanceKm,
     NOT (cand.primarySource IN ['SWP', 'GWP', 'GUP']) AS isIndependentOrigin
RETURN cand.id AS id,
       cand.name AS name,
       cand.state AS state,
       cand.city AS city,
       cand.pop AS pop,
       cand.primarySource AS primarySource,
       isIndependentOrigin,
       cand.lat AS lat,
       cand.lon AS lon,
       distanceKm
ORDER BY isIndependentOrigin DESC, distanceKm ASC, cand.pop DESC
LIMIT 5`;
  const rCand = execDb(db, qCand, { wholesalerId: hid, targetId: tid, relayId: tid });
  totalMs += rCand.elapsedMs;

  const rescuedMap = new Map();
  for (const d of tgt.spofRescued || []) {
    if (d && d.id) rescuedMap.set(d.id, Number(d.pop || 0));
  }
  const rescuedTownIds = Array.from(rescuedMap.keys());
  const rescuedPop = Array.from(rescuedMap.values()).reduce((a, b) => a + b, 0);

  return {
    wholesalerId: hid,
    targetId: tgt.id,
    targetName: tgt.name,
    targetLat: Number(tgt.lat),
    targetLon: Number(tgt.lon),
    rescuedTownIds,
    rescuedCount: rescuedTownIds.length,
    rescuedPop,
    candidates: (rCand.rows || []).map((c) => ({
      id: c.id,
      name: c.name,
      state: c.state || "",
      city: c.city || "",
      pop: Number(c.pop || 0),
      primarySource: c.primarySource || "",
      isIndependentOrigin: Boolean(c.isIndependentOrigin),
      lat: Number(c.lat),
      lon: Number(c.lon),
      distanceKm: Number(c.distanceKm),
    })),
    cypher: qCand.replace("$wholesalerId", `'${hid}'`).replace("$relayId", `'${tid}'`),
    elapsedMs: Number(totalMs.toFixed(2)),
  };
}

/**
 * O(V+E) pre-selector for state-sharded Q08 planner execution:
 * excludes the failed hub's full pure-purchased cascade (`cutSet`) BEFORE selecting
 * the top surviving utilities within 36 km, guaranteeing 100% parity with full-graph Q08
 * even on 321-town mega-hubs like Chicago (IL0316000) while keeping WASM hydration tiny!
 */
export function selectPlannerCandidateIds(fullIdx, wholesalerId, targetId, maxCandidates = 15) {
  const hid = String(wholesalerId || "").trim().toUpperCase();
  const tid = String(targetId || "").trim().toUpperCase();
  const tgtNode = fullIdx?.wsById?.get(tid);
  if (!tgtNode || typeof tgtNode.lat !== "number" || typeof tgtNode.lon !== "number") return [];

  // Exact forward pure-purchased non-mutual-aid cascade up to 5 hops (matches Q08 cutIds!)
  const cutSet = new Set([hid]);
  const q = [[hid, 0]];
  for (let qi = 0; qi < q.length; qi++) {
    const [u, d] = q[qi];
    if (d >= 5) continue;
    for (const nxt of fullIdx.supFwd.get(u) || []) {
      const e = fullIdx.supByKey.get(`${u}->${nxt}`);
      if (!e || e.isMutualAid) continue;
      const nw = fullIdx.wsById.get(nxt);
      if (!nw || !PURCHASED_SOURCES.has(String(nw.primarySource || ""))) continue;
      if (!cutSet.has(nxt)) {
        cutSet.add(nxt);
        q.push([nxt, d + 1]);
      }
    }
  }

  const nearby = [];
  for (const w of fullIdx.wsById.values()) {
    if (!w || cutSet.has(w.id) || Number(w.pop || 0) <= 0) continue;
    if (typeof w.lat !== "number" || typeof w.lon !== "number") continue;
    if (Math.abs(w.lat - tgtNode.lat) > 0.36) continue;
    const dist = haversineKm(w.lat, w.lon, tgtNode.lat, tgtNode.lon);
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
  return nearby.slice(0, maxCandidates).map((x) => x.id);
}

/**
 * Build an O(1) in-memory 50-state adjacency & SpatialTile index from the full JSON bundle
 * (~25 ms) so clicks, searches, traces, outages, and disaster boxes across ALL 50 states work
 * immediately at t < 1.5s via on-demand Relate WASM subgraph hydration (zero "still hydrating" waits!).
 */
export function buildFullGraphIndex(raw) {
  const wsById = new Map();
  for (const w of raw.waterSystems || []) wsById.set(w.id, w);

  const saById = new Map();
  for (const sa of raw.serviceAreas || []) saById.set(sa.id, sa);

  const tileToSaIds = new Map();
  for (const [tk, saId] of raw.covers || []) {
    let arr = tileToSaIds.get(tk);
    if (!arr) {
      arr = [];
      tileToSaIds.set(tk, arr);
    }
    arr.push(saId);
  }

  const saToWsIds = new Map();
  for (const [wsId, saId] of raw.servesArea || []) {
    let arr = saToWsIds.get(saId);
    if (!arr) {
      arr = [];
      saToWsIds.set(saId, arr);
    }
    arr.push(wsId);
  }

  const supFwd = new Map();
  const supRev = new Map();
  const supByKey = new Map();
  for (const e of raw.supplies || []) {
    supByKey.set(`${e.start}->${e.end}`, e);
    if (!supFwd.has(e.start)) supFwd.set(e.start, []);
    supFwd.get(e.start).push(e.end);
    if (!supRev.has(e.end)) supRev.set(e.end, []);
    supRev.get(e.end).push(e.start);
  }

  const emergRev = new Map();
  const emergByKey = new Map();
  for (const e of raw.emergencyBackups || []) {
    emergByKey.set(`${e.start}->${e.end}`, e);
    if (!emergRev.has(e.end)) emergRev.set(e.end, []);
    emergRev.get(e.end).push(e.start);
  }

  const vById = new Map();
  for (const v of raw.violations || []) vById.set(v.id, v);
  const violIdsByWs = new Map();
  for (const [wsId, vid] of raw.hasViolation || []) {
    if (!violIdsByWs.has(wsId)) violIdsByWs.set(wsId, []);
    violIdsByWs.get(wsId).push(vid);
  }
  const contamByViolId = new Map();
  for (const [vid, cc] of raw.forContaminant || []) {
    contamByViolId.set(vid, cc);
  }

  const srcById = new Map();
  for (const s of raw.waterSources || []) srcById.set(s.id, s);
  const srcIdsByWs = new Map();
  for (const [sid, wsId] of raw.feedsIntake || []) {
    if (!srcIdsByWs.has(wsId)) srcIdsByWs.set(wsId, []);
    srcIdsByWs.get(wsId).push(sid);
  }

  const tpById = new Map();
  for (const t of raw.treatmentPlants || []) tpById.set(t.id, t);
  const tpIdsByWs = new Map();
  for (const [wsId, tid] of raw.operates || []) {
    if (!tpIdsByWs.has(wsId)) tpIdsByWs.set(wsId, []);
    tpIdsByWs.get(wsId).push(tid);
  }

  const tsById = new Map();
  for (const t of raw.tapSamples || []) tsById.set(t.id || t.sampleId, t);
  const tapIdsByWs = new Map();
  for (const [wsId, tid] of raw.hasTapSample || []) {
    if (!tapIdsByWs.has(wsId)) tapIdsByWs.set(wsId, []);
    tapIdsByWs.get(wsId).push(tid);
  }

  const tprocIdsByWs = new Map();
  for (const [wsId, tpid] of raw.hasTreatmentProcess || []) {
    if (!tprocIdsByWs.has(wsId)) tprocIdsByWs.set(wsId, []);
    tprocIdsByWs.get(wsId).push(tpid);
  }

  const pop0ViolatingIds = [];
  for (const [wsId, vids] of violIdsByWs.entries()) {
    const w = wsById.get(wsId);
    if (w && Number(w.pop || 0) === 0 && vids.length > 0) {
      pop0ViolatingIds.push(wsId);
    }
  }

  return {
    wsById,
    saById,
    tileToSaIds,
    saToWsIds,
    supFwd,
    supRev,
    supByKey,
    emergRev,
    emergByKey,
    vById,
    violIdsByWs,
    contamByViolId,
    srcById,
    srcIdsByWs,
    tpById,
    tpIdsByWs,
    tprocIdsByWs,
    pop0ViolatingIds,
    tsById,
    tapIdsByWs,
  };
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371.0088;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Exact 50-state SpatialTile lookup matching `09_offline_spatial_tile_lookup.cypher` 1:1
 * in <1 ms before Stage-2 full Relate hydration completes.
 */
export function runSpatialTileIndexLookup(fullIdx, lat, lon, maxDistanceKm = 80) {
  const t0 = performance.now();
  for (const ring of [1, 2]) {
    const tileKeys = getSpatialTileKeys(lat, lon, ring);
    const saIds = new Set();
    for (const tk of tileKeys) {
      const list = fullIdx.tileToSaIds.get(tk);
      if (list) for (const id of list) saIds.add(id);
    }
    if (saIds.size === 0) continue;

    // Group candidate ServiceAreas per WaterSystem keeping each system's best match
    const bestByWs = new Map();
    for (const saId of saIds) {
      const sa = fullIdx.saById.get(saId);
      if (!sa || sa.lat == null || sa.lon == null) continue;
      const distKm = Math.round(haversineKm(sa.lat, sa.lon, lat, lon) * 10) / 10;
      if (distKm > maxDistanceKm) continue;
      const insideServedZone = distKm <= (sa.radiusKm || 4) + 1.5;
      const isSpecificPlace = sa.kind === "City" || sa.kind === "ZIP";
      const wsIds = fullIdx.saToWsIds.get(saId) || [];
      for (const wsId of wsIds) {
        const w = fullIdx.wsById.get(wsId);
        if (!w) continue;
        const cand = {
          id: w.id,
          name: w.name,
          state: w.state || "",
          city: w.city || "",
          zip: w.zip || "",
          pop: w.pop || 0,
          primarySource: w.primarySource || "",
          lat: w.lat,
          lon: w.lon,
          matchedPlace: sa.name,
          matchKind: sa.kind,
          areaLat: sa.lat,
          areaLon: sa.lon,
          areaRadiusKm: sa.radiusKm,
          insideServedZone,
          distanceKm: distKm,
          _isSpecific: isSpecificPlace,
          _saId: sa.id,
        };
        const prev = bestByWs.get(wsId);
        if (!prev) {
          bestByWs.set(wsId, cand);
        } else {
          const better =
            Number(cand.insideServedZone) - Number(prev.insideServedZone) ||
            Number(cand._isSpecific) - Number(prev._isSpecific) ||
            prev.distanceKm - cand.distanceKm ||
            (prev.areaRadiusKm || 0) - (cand.areaRadiusKm || 0) ||
            (cand._saId < prev._saId ? 1 : cand._saId > prev._saId ? -1 : 0);
          if (better > 0) bestByWs.set(wsId, cand);
        }
      }
    }

    if (bestByWs.size > 0) {
      const ranked = Array.from(bestByWs.values()).sort((a, b) => {
        if (a.insideServedZone !== b.insideServedZone) return a.insideServedZone ? -1 : 1;
        if (a._isSpecific !== b._isSpecific) return a._isSpecific ? -1 : 1;
        const popInA = a.insideServedZone ? a.pop : 0;
        const popInB = b.insideServedZone ? b.pop : 0;
        if (popInA !== popInB) return popInB - popInA;
        const srA = a.pop > 0 ? 1 : 0;
        const srB = b.pop > 0 ? 1 : 0;
        if (srA !== srB) return srB - srA;
        if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
        if (a.pop !== b.pop) return b.pop - a.pop;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
      const hits = ranked.slice(0, 8).map(({ _isSpecific, _saId, ...clean }) => clean);
      return {
        hits,
        elapsedMs: Number((performance.now() - t0).toFixed(2)),
        maxDistanceKm,
        tileKeys,
        cypher: "// Resolved via 50-state offline SpatialTile index while full Cypher store completes",
      };
    }
  }
  return {
    hits: [],
    elapsedMs: Number((performance.now() - t0).toFixed(2)),
    maxDistanceKm,
    tileKeys: getSpatialTileKeys(lat, lon, 2),
    cypher: "",
  };
}

/**
 * Internal helper: inserts ONLY missing WaterSystem nodes and their direct metadata
 * (Violations, Contaminants, WaterSources, TreatmentPlants, TreatmentProcesses, TapSamples)
 * without running a 5-hop neighbor BFS. Preserves full hydration invariants so any node later
 * expanded via `hydrateSubgraphIntoDb` receives all its supply/backup edges with zero duplicates.
 */
function hydrateMissingWaterSystemNodes(db, state, fullIdx, ids) {
  const newWs = [];
  for (const id of ids) {
    if (!state.wsIds.has(id)) {
      const w = fullIdx.wsById.get(id);
      if (w) newWs.push(w);
    }
  }
  if (newWs.length === 0) return 0;

  execDb(
    db,
    `UNWIND $rows AS r CREATE (:WaterSystem {
      id: r.id, name: r.name, state: r.state, city: r.city, zip: r.zip,
      pop: r.pop, pwsType: r.pwsType, primarySource: r.primarySource,
      isWholesaler: r.isWholesaler, isSchoolOrDaycare: r.isSchoolOrDaycare,
      hasLocalWells: r.hasLocalWells, localWellCount: r.localWellCount,
      tpCount: r.tpCount, serviceAreas: r.serviceAreas, officePhone: r.officePhone,
      country: r.country, lat: r.lat, lon: r.lon, geoSource: r.geoSource,
      servedCities: r.servedCities, servedZips: r.servedZips, intakeNames: r.intakeNames,
      treatmentObjectives: coalesce(r.treatmentObjectives, ''),
      treatmentProcessCodes: coalesce(r.treatmentProcessCodes, ''),
      treatmentProcesses: coalesce(r.treatmentProcesses, ''),
      pfasTested: coalesce(r.pfasTested, false),
      pfasAbove2024Mcl: coalesce(r.pfasAbove2024Mcl, false),
      pfasMaxPpt: coalesce(r.pfasMaxPpt, 0.0),
      pfasSummary: coalesce(r.pfasSummary, ''),
      sigDeficiencyCount: coalesce(r.sigDeficiencyCount, 0),
      sigDeficiencyDate: coalesce(r.sigDeficiencyDate, ''),
      sigDeficiencyAreas: coalesce(r.sigDeficiencyAreas, ''),
      loc: CASE WHEN r.lat IS NOT NULL AND r.lon IS NOT NULL THEN point({latitude: r.lat, longitude: r.lon}) ELSE NULL END
    })`,
    { rows: newWs }
  );
  for (const w of newWs) state.wsIds.add(w.id);

  const vRows = [];
  const fcRows = [];
  const srcRows = [];
  const tpRows = [];
  const tprocRows = [];
  const tsRows = [];
  for (const w of newWs) {
    for (const vid of fullIdx.violIdsByWs.get(w.id) || []) {
      const v = fullIdx.vById.get(vid);
      if (v) {
        vRows.push({ pwsid: w.id, ...v });
        const cc = fullIdx.contamByViolId.get(vid);
        if (cc) fcRows.push([vid, cc]);
      }
    }
    for (const sid of fullIdx.srcIdsByWs.get(w.id) || []) {
      const s = fullIdx.srcById.get(sid);
      if (s) srcRows.push({ pwsid: w.id, ...s });
    }
    for (const tid of fullIdx.tpIdsByWs.get(w.id) || []) {
      const tp = fullIdx.tpById.get(tid);
      if (tp) tpRows.push({ pwsid: w.id, ...tp });
    }
    for (const tpid of fullIdx.tprocIdsByWs?.get(w.id) || []) {
      tprocRows.push([w.id, tpid]);
    }
    for (const tid of fullIdx.tapIdsByWs.get(w.id) || []) {
      const ts = fullIdx.tsById.get(tid);
      if (ts) tsRows.push({ pwsid: w.id, ...ts });
    }
  }

  if (vRows.length > 0) {
    execDb(
      db,
      `UNWIND $rows AS r MATCH (w:WaterSystem {id: r.pwsid})
       CREATE (w)-[:HAS_VIOLATION]->(:Violation {
         id: r.id, violationId: r.violationId, contaminantCode: r.contaminantCode,
         contaminant: r.contaminant, category: r.category, measure: r.measure,
         mcl: r.mcl, unit: r.unit, beginDate: r.beginDate, endDate: r.endDate,
         status: r.status, rtcDate: r.rtcDate, enfCode: r.enfCode, enfDesc: r.enfDesc,
         hasSox: r.hasSox, hasPublicNotice: r.hasPublicNotice, isOpen: r.isOpen,
         pnTier: r.pnTier, ruleCode: r.ruleCode
       })`,
      { rows: vRows }
    );
  }
  if (fcRows.length > 0) {
    execDb(
      db,
      `UNWIND $rows AS r MATCH (v:Violation {id: r[0]}), (c:Contaminant {code: r[1]})
       CREATE (v)-[:FOR_CONTAMINANT]->(c)`,
      { rows: fcRows }
    );
  }
  if (srcRows.length > 0) {
    execDb(
      db,
      `UNWIND $rows AS r MATCH (w:WaterSystem {id: r.pwsid})
       CREATE (:WaterSource {id: r.id, name: r.name, facilityType: r.facilityType, waterType: r.waterType})-[:FEEDS_INTAKE]->(w)`,
      { rows: srcRows }
    );
  }
  if (tpRows.length > 0) {
    execDb(
      db,
      `UNWIND $rows AS r MATCH (w:WaterSystem {id: r.pwsid})
       CREATE (w)-[:OPERATES]->(:TreatmentPlant {id: r.id, name: r.name})`,
      { rows: tpRows }
    );
  }
  if (tprocRows.length > 0) {
    execDb(
      db,
      `UNWIND $rows AS r MATCH (w:WaterSystem {id: r[0]}), (tp:TreatmentProcess {id: r[1]})
       CREATE (w)-[:HAS_TREATMENT_PROCESS]->(tp)`,
      { rows: tprocRows }
    );
  }
  if (tsRows.length > 0) {
    execDb(
      db,
      `UNWIND $rows AS r MATCH (w:WaterSystem {id: r.pwsid})
       CREATE (w)-[:HAS_TAP_SAMPLE]->(:TapSample {
         id: r.id, sampleId: r.sampleId, contaminantCode: r.contaminantCode,
         measure: r.measure, measureVal: r.measureVal, unit: r.unit,
         samplingEndDate: r.samplingEndDate, exceedsActionLevel: r.exceedsActionLevel
       })`,
      { rows: tsRows }
    );
  }
  return newWs.length;
}

/**
 * Lightweight node-only hydrator for Q08 planner candidates (~2 ms for 15 surviving candidates).
 * Hydrates each candidate's full node + metadata without expanding 5-hop unrelated networks.
 */
export function hydrateStandaloneNodesIntoDb(db, state, fullIdx, nodeIds) {
  const unique = new Set();
  for (const rawId of nodeIds || []) {
    const pid = String(rawId || "").trim().toUpperCase();
    if (pid && fullIdx.wsById.has(pid)) unique.add(pid);
  }
  if (unique.size === 0) return 0;
  return hydrateMissingWaterSystemNodes(db, state, fullIdx, unique);
}

/**
 * On-demand Relate WASM subgraph hydrator (~8–25 ms per clicked town):
 * collects the exact connected 5-hop upstream + 5-hop downstream + surviving-backup +
 * emergency-backup neighborhood for `seedPwsids` and inserts ONLY missing nodes/edges
 * into `db` via real Cypher so `runTraceQuery` / `runOutageQuery` / `runHazardBoxQuery`
 * execute 100% identically to the full 50-state Relate store!
 */
export function hydrateSubgraphIntoDb(db, state, fullIdx, seedPwsids) {
  const needed = new Set();
  for (const rawId of seedPwsids || []) {
    const pid = String(rawId || "").trim().toUpperCase();
    if (pid && fullIdx.wsById.has(pid)) needed.add(pid);
  }
  if (needed.size === 0) return 0;

  // 1. Upstream up to 5 hops from seeds
  const upQ = Array.from(needed).map((id) => [id, 0]);
  const seenUp = new Set(needed);
  while (upQ.length > 0) {
    const [u, d] = upQ.shift();
    if (d >= 5) continue;
    for (const p of fullIdx.supRev.get(u) || []) {
      needed.add(p);
      if (!seenUp.has(p)) {
        seenUp.add(p);
        upQ.push([p, d + 1]);
      }
    }
  }

  // 2. Downstream up to 5 hops from seeds + their surviving-backup upstream (5 hops) + emergency backups
  const dnQ = Array.from(seedPwsids || [])
    .map((id) => String(id || "").trim().toUpperCase())
    .filter((id) => fullIdx.wsById.has(id))
    .map((id) => [id, 0]);
  const seenDn = new Set(dnQ.map(([id]) => id));
  const dnList = [];
  while (dnQ.length > 0) {
    const [u, d] = dnQ.shift();
    dnList.push(u);
    if (d >= 5) continue;
    for (const nxt of fullIdx.supFwd.get(u) || []) {
      needed.add(nxt);
      if (!seenDn.has(nxt)) {
        seenDn.add(nxt);
        dnQ.push([nxt, d + 1]);
      }
    }
  }
  const bkQ = dnList.map((id) => [id, 0]);
  const seenBk = new Set(dnList);
  for (const id of dnList) {
    for (const em of fullIdx.emergRev.get(id) || []) needed.add(em);
  }
  while (bkQ.length > 0) {
    const [u, d] = bkQ.shift();
    if (d >= 5) continue;
    for (const p of fullIdx.supRev.get(u) || []) {
      needed.add(p);
      if (!seenBk.has(p)) {
        seenBk.add(p);
        bkQ.push([p, d + 1]);
      }
    }
  }

  // 3. Insert ONLY missing WaterSystem nodes and their metadata
  const insertedCount = hydrateMissingWaterSystemNodes(db, state, fullIdx, needed);

  // 4. Insert ANY missing SUPPLIES & EMERGENCY_BACKUP edges connecting nodes now inside `needed` & `state.wsIds`
  const newSup = [];
  const newEmerg = [];
  for (const id of needed) {
    for (const nxt of fullIdx.supFwd.get(id) || []) {
      if (state.wsIds.has(nxt)) {
        const k = `${id}->${nxt}`;
        if (!state.supKeys.has(k)) {
          const e = fullIdx.supByKey.get(k);
          if (e) {
            state.supKeys.add(k);
            newSup.push(e);
          }
        }
      }
    }
    for (const prev of fullIdx.supRev.get(id) || []) {
      if (state.wsIds.has(prev)) {
        const k = `${prev}->${id}`;
        if (!state.supKeys.has(k)) {
          const e = fullIdx.supByKey.get(k);
          if (e) {
            state.supKeys.add(k);
            newSup.push(e);
          }
        }
      }
    }
    for (const em of fullIdx.emergRev.get(id) || []) {
      if (state.wsIds.has(em)) {
        const k = `${em}->${id}`;
        if (!state.emergKeys.has(k)) {
          const e = fullIdx.emergByKey.get(k);
          if (e) {
            state.emergKeys.add(k);
            newEmerg.push(e);
          }
        }
      }
    }
  }

  if (newSup.length > 0) {
    execDb(
      db,
      `UNWIND $rows AS r MATCH (s:WaterSystem {id: r.start}), (b:WaterSystem {id: r.end})
       CREATE (s)-[:SUPPLIES {
         avail: r.avail, buyerTreated: r.buyerTreated, sellerTreatment: r.sellerTreatment,
         facilityName: r.facilityName, connCount: r.connCount,
         isMutualAid: r.isMutualAid, isMultiHopCycle: r.isMultiHopCycle
       }]->(b)`,
      { rows: newSup }
    );
  }
  if (newEmerg.length > 0) {
    execDb(
      db,
      `UNWIND $rows AS r MATCH (s:WaterSystem {id: r.start}), (b:WaterSystem {id: r.end})
       CREATE (s)-[:EMERGENCY_BACKUP {
         avail: r.avail, facilityName: r.facilityName, connCount: r.connCount
       }]->(b)`,
      { rows: newEmerg }
    );
  }

  return insertedCount;
}

/**
 * Build compact WebGL GeoJSON feature array for ALL loaded WaterSystems
 * so MapLibre renders up to 17,196 clickable dots in one GPU layer.
 */
export function buildAllSystemsGeoJson(raw) {
  const directViolPws = new Set();
  const openViolPws = new Set();
  const vById = new Map(raw.violations.map((v) => [v.id, v]));
  for (const [pwsid, vid] of raw.hasViolation) {
    directViolPws.add(pwsid);
    if (vById.get(vid)?.isOpen) openViolPws.add(pwsid);
  }
  const features = [];
  for (const w of raw.waterSystems) {
    if (w.lat == null || w.lon == null) continue;
    let riskCat = "clean";
    if (openViolPws.has(w.id) || directViolPws.has(w.id)) riskCat = "alert";
    else if (w.pop === 0 && w.isWholesaler) riskCat = "amber";
    else if (PURCHASED_SOURCES.has(w.primarySource)) riskCat = "water";
    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [w.lon, w.lat] },
      properties: {
        id: w.id,
        name: w.name,
        state: w.state,
        city: w.city || "",
        pop: w.pop || 0,
        primarySource: w.primarySource || "",
        riskCat,
      },
    });
  }
  return { type: "FeatureCollection", features };
}
