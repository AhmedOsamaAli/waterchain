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
  const chunk = raw.seedOnly ? 500 : 1200;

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

export function classifyVerdict(target, directViolations, upstreamChains) {
  const directSorted = sortViolationsDeterministically(directViolations);
  const caveats = [];
  if (target.hasLocalWells) {
    caveats.push(
      `Blended local supply: ${target.name} also operates ${target.localWellCount} active local groundwater well(s) in addition to purchased wholesale water.`
    );
  }
  if (target.tpCount > 0) {
    caveats.push(
      `Local EPA treatment facility record: ${target.name} operates ${target.tpCount} active Treatment Plant (TP) record(s) — confirm with the utility whether those treat purchased water or local wells.`
    );
  }

  // Detect BLENDED_MULTI_SOURCE across multiple direct permanent sellers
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
      "Supplemental intertie present: this utility has its own primary water source and only uses a supplemental intertie."
    );
  }
  if (upstreamChains.some((c) => c.pipeTreatedFlags.some((f) => f === "U" || f === "P"))) {
    caveats.push(
      "Incomplete EPA metadata: at least one wholesale pipe leaves IS_SOURCE_TREATED_IND blank ('U') or partial ('P')."
    );
  }

  const openDirect = directSorted.filter((v) => v.isOpen);
  if (directSorted.length > 0) {
    return {
      tier: "DIRECT_VIOLATION",
      subStatus: openDirect.length > 0 ? "OPEN" : "RESOLVED",
      label: openDirect.length > 0 ? "Direct EPA Health Violation (Open)" : "Direct EPA Health Violation (Resolved)",
      severity: openDirect.length > 0 ? "alert" : "amber",
      summary:
        openDirect.length > 0
          ? `${target.name} has ${directSorted.length} direct EPA health-based violation(s) (2022–2026), including ${openDirect.length} still open.`
          : `${target.name} has ${directSorted.length} direct EPA health-based violation(s) (2022–2026), all marked Resolved/Archived by regulators.`,
      caveats,
      primaryChainIndex: upstreamChains.length > 0 ? 0 : null,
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
    const hasOpen = ch.violations.some((v) => v.isOpen);

    if (!ch.isPurePurchasedChain) {
      supplementalChains.push({ idx, ch });
    } else if (anyY) {
      retreatedChains.push({ idx, ch });
    } else if (allExplicitN) {
      if (hasOpen) untreatedOpen.push({ idx, ch });
      else untreatedResolved.push({ idx, ch });
    } else {
      // Strictly preserves uncertainty for ['N','U'], ['U'], or ['P'] without later 'Y'
      unknownChains.push({ idx, ch });
    }
  }

  if (untreatedOpen.length > 0) {
    const { idx, ch: top } = untreatedOpen[0];
    return {
      tier: "UPSTREAM_UNTREATED",
      subStatus: "OPEN",
      label: "Upstream Violation (OPEN) · Check Recommended",
      severity: "alert",
      summary: `${target.name} shows 0 local EPA violations, but upstream wholesaler ${top.upstreamName} (${top.hops} hop${top.hops > 1 ? "s" : ""} away) carries an OPEN/UNADDRESSED EPA health violation with explicit IS_SOURCE_TREATED_IND='N' along every hop.`,
      caveats,
      primaryChainIndex: idx,
    };
  }
  if (untreatedResolved.length > 0) {
    const { idx, ch: top } = untreatedResolved[0];
    return {
      tier: "UPSTREAM_UNTREATED",
      subStatus: "RESOLVED",
      label: "Upstream Violation (Resolved) · Check Recommended",
      severity: "alert",
      summary: `${target.name} shows 0 local EPA violations, but upstream wholesaler ${top.upstreamName} (${top.hops} hop${top.hops > 1 ? "s" : ""} away) had a resolved 2022–2026 health violation with explicit IS_SOURCE_TREATED_IND='N' along every hop.`,
      caveats,
      primaryChainIndex: idx,
    };
  }
  if (unknownChains.length > 0) {
    const { idx, ch: top } = unknownChains[0];
    return {
      tier: "UNKNOWN",
      subStatus: "UPSTREAM_TREATMENT_UNKNOWN",
      label: "Unknown — EPA Treatment Flag Blank",
      severity: "amber",
      summary: `Upstream supplier ${top.upstreamName} (${top.hops} hop${top.hops > 1 ? "s" : ""} away) had a 2022–2026 health violation, and at least one pipe has a blank/partial downstream treatment flag ([${top.pipeTreatedFlags.join(", ")}]). Public EPA records do not prove whether re-treatment occurred.`,
      caveats,
      primaryChainIndex: idx,
    };
  }
  if (retreatedChains.length > 0) {
    const { idx, ch: top } = retreatedChains[0];
    return {
      tier: "UPSTREAM_RETREATED_OR_SUPPLEMENTAL",
      subStatus: "RETREATED",
      label: "Downstream Treatment Recorded — Verify Target",
      severity: "safe",
      summary: `Upstream supplier ${top.upstreamName} (${top.hops} hop${top.hops > 1 ? "s" : ""} away) had a 2022–2026 EPA notice. Downstream treatment is recorded in EPA (IS_SOURCE_TREATED_IND='Y') — verify with your utility whether treatment specifically targets this contaminant.`,
      caveats,
      primaryChainIndex: idx,
    };
  }
  if (supplementalChains.length > 0) {
    const { idx, ch: top } = supplementalChains[0];
    return {
      tier: "UPSTREAM_RETREATED_OR_SUPPLEMENTAL",
      subStatus: "SUPPLEMENTAL",
      label: "Context Only — Own-Source Supplemental Intertie",
      severity: "safe",
      summary: `${target.name} produces its own primary water (${target.primarySource}) and only links to ${top.upstreamName} via a supplemental intertie (not sole-source dependency).`,
      caveats,
      primaryChainIndex: idx,
    };
  }

  return {
    tier: "NO_RECORDED_VIOLATION",
    subStatus: "CLEAN_WINDOW",
    label: "No 2022–2026 Health Violations Recorded",
    severity: "safe",
    summary: `No 2022–2026 health-based EPA violations were recorded for ${target.name} or its permanent upstream wholesale suppliers.`,
    caveats,
    primaryChainIndex: upstreamChains.length > 0 ? 0 : null,
  };
}

export function runTraceQuery(db, pwsid, { submissionQuarter = "2026Q3", sourceHashes = {} } = {}) {
  const pid = pwsid.trim().toUpperCase();
  let totalMs = 0;

  const qTarget = `
    MATCH (w:WaterSystem {id: $pwsid})
    OPTIONAL MATCH (w)-[:HAS_VIOLATION]->(v:Violation)
    OPTIONAL MATCH (w)-[:HAS_TAP_SAMPLE]->(ts:TapSample)
    OPTIONAL MATCH (ws:WaterSource)-[:FEEDS_INTAKE]->(w)
    OPTIONAL MATCH (w)-[:OPERATES]->(tp:TreatmentPlant)
    OPTIONAL MATCH (m:WaterSystem)-[mr:SUPPLIES]->(w) WHERE mr.isMutualAid = true
    RETURN w.id AS id, w.name AS name, w.state AS state, w.city AS city, w.zip AS zip,
           w.pop AS pop, w.pwsType AS pwsType, w.primarySource AS primarySource,
           w.isWholesaler AS isWholesaler, w.isSchoolOrDaycare AS isSchoolOrDaycare,
           w.hasLocalWells AS hasLocalWells, w.localWellCount AS localWellCount,
           w.tpCount AS tpCount, w.serviceAreas AS serviceAreas,
           w.officePhone AS officePhone, w.country AS country,
           w.lat AS lat, w.lon AS lon, w.geoSource AS geoSource,
           w.intakeNames AS intakeNames,
           collect(DISTINCT CASE WHEN v IS NULL THEN NULL ELSE {
             id: v.id, violationId: v.violationId, contaminantCode: v.contaminantCode,
             contaminant: v.contaminant, category: v.category, measure: v.measure,
             mcl: v.mcl, unit: v.unit, beginDate: v.beginDate, endDate: v.endDate,
             status: v.status, rtcDate: v.rtcDate, enfCode: v.enfCode, enfDesc: v.enfDesc,
             hasSox: v.hasSox, hasPublicNotice: v.hasPublicNotice, isOpen: v.isOpen, pnTier: v.pnTier
           } END) AS directViolations,
           collect(DISTINCT CASE WHEN ts IS NULL THEN NULL ELSE {
             sampleId: ts.sampleId, contaminantCode: ts.contaminantCode, measure: ts.measure,
             measureVal: ts.measureVal, unit: ts.unit, samplingEndDate: ts.samplingEndDate,
             exceedsActionLevel: ts.exceedsActionLevel
           } END) AS tapSamples,
           collect(DISTINCT CASE WHEN ws IS NULL THEN NULL ELSE {
             id: ws.id, name: ws.name, facilityType: ws.facilityType, waterType: ws.waterType
           } END) AS waterSources,
           collect(DISTINCT CASE WHEN tp IS NULL THEN NULL ELSE {id: tp.id, name: tp.name} END) AS treatmentPlants,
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
         geoSource: n.geoSource, intakeNames: n.intakeNames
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
  const qOutage = `MATCH (hub:WaterSystem {id: $wholesalerId})
MATCH p = (hub)-[rels:SUPPLIES*1..5]->(d:WaterSystem)
WHERE all(r IN rels WHERE r.isMutualAid = false)
  AND d.id <> hub.id
  AND all(i IN range(0, size(nodes(p)) - 2) WHERE none(j IN range(i + 1, size(nodes(p)) - 1) WHERE nodes(p)[i].id = nodes(p)[j].id))
  AND all(n IN tail(nodes(p)) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP'])
WITH hub, collect(DISTINCT d) AS impacted,
     collect(DISTINCT {
       fromId: nodes(p)[-2].id, toId: d.id,
       fromLat: nodes(p)[-2].lat, fromLon: nodes(p)[-2].lon,
       toLat: d.lat, toLon: d.lon,
       hop1Id: nodes(p)[1].id
     }) AS edgeRows
WITH hub, impacted, edgeRows, [x IN impacted | x.id] + [hub.id] AS cutSubtreeIds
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
     edgeRows
RETURN d.id AS id, d.name AS name, d.state AS state, d.city AS city,
       d.pop AS pop, d.isSchoolOrDaycare AS isSchoolOrDaycare,
       d.hasLocalWells AS hasLocalWells, d.localWellCount AS localWellCount,
       d.lat AS lat, d.lon AS lon,
       survivingAlternateSources AS independentBackupSuppliers,
       (survivingAlternateSources = 0) AS isSinglePointOfFailure,
       backupSuppliers,
       backupPaths,
       edgeRows
ORDER BY isSinglePointOfFailure DESC, d.pop DESC, d.id ASC`;

  const rOut = execDb(db, qOutage, { wholesalerId: hid });
  totalMs += rOut.elapsedMs;

  const rawEdgeRows = rOut.rows[0]?.edgeRows || [];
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
     round(
       point.distance(
         point({latitude: sa.lat, longitude: sa.lon}),
         point({latitude: $lat, longitude: $lon})
       ) / 100.0
     ) / 10.0 AS distanceKm
WHERE distanceKm <= $maxDistKm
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
