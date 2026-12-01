"""Canonical 4-tier honest verdict engine and Relate trace orchestrator.

Scientifically honest water-supply evaluation:
- Never claims tap water is "unsafe" solely from an upstream violation.
- Separates pure purchased-primary chains (SWP/GWP/GUP) from own-source
  supplemental interties and bidirectional mutual-aid connections.
- Surfaces middleman re-treatment (buyerTreated='Y', active TreatmentPlants),
  official EPA cleanup/return-to-compliance (SOX, CALCULATED_RTC_DATE),
  recent downstream Lead/Copper tap samples (PB90/CU90), and local well blends.
- Makes UNKNOWN a first-class verdict when EPA treatment flags are blank ('U')
  or data is insufficient.
"""

from __future__ import annotations

from dataclasses import dataclass, field, asdict
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from waterchain.relate_runner import DEFAULT_DB_PATH, run_cypher

PURCHASED_PRIMARY_SOURCES = {"SWP", "GWP", "GUP"}


def echo_facility_url(pwsid: str) -> str:
    return f"https://echo.epa.gov/detailed-facility-report?fid={pwsid}"


def envirofacts_violations_url(pwsid: str) -> str:
    return f"https://data.epa.gov/efservice/VIOLATION/PWSID/{pwsid}/JSON"


def envirofacts_facilities_url(pwsid: str) -> str:
    return f"https://data.epa.gov/efservice/WATER_SYSTEM_FACILITY/PWSID/{pwsid}/JSON"


def sort_violations_deterministically(viols: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Deterministic ordering: open first, then newest beginDate desc, then violationId asc."""
    def _key(v: Dict[str, Any]):
        is_open = bool(v.get("isOpen"))
        bd = str(v.get("beginDate") or "")
        inv_bd = "".join(chr(255 - ord(c)) for c in bd.ljust(10, "0"))
        vid = str(v.get("violationId") or "")
        return (0 if is_open else 1, inv_bd, vid)

    return sorted(viols, key=_key)


def annotate_tap_samples_temporally(
    tap_samples: List[Dict[str, Any]],
    direct_violations: List[Dict[str, Any]],
    upstream_chains: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """Compare each local PB90/CU90 tap sample date against the LATEST relevant violation date.

    Uses `max()` (prioritizing open Lead/Copper or open violations when present) so a historical
    sample collected between an older 2022 violation and a newer 2025 violation is never falsely
    marked as post-violation clearance!
    """
    all_viols = list(direct_violations) + [
        v for ch in upstream_chains for v in (ch.get("violations") or [])
    ]
    lead_open_dates = [
        str(v.get("beginDate") or "")
        for v in all_viols
        if v.get("contaminantCode") in ("5000", "5200", "1030", "1022") and v.get("beginDate") and v.get("isOpen")
    ]
    lead_dates = [
        str(v.get("beginDate") or "")
        for v in all_viols
        if v.get("contaminantCode") in ("5000", "5200", "1030", "1022") and v.get("beginDate")
    ]
    open_any_dates = [str(v.get("beginDate") or "") for v in all_viols if v.get("beginDate") and v.get("isOpen")]
    any_dates = [str(v.get("beginDate") or "") for v in all_viols if v.get("beginDate")]

    if lead_open_dates:
        ref_date = max(lead_open_dates)
    elif lead_dates:
        ref_date = max(lead_dates)
    elif open_any_dates:
        ref_date = max(open_any_dates)
    elif any_dates:
        ref_date = max(any_dates)
    else:
        ref_date = ""

    out: List[Dict[str, Any]] = []
    for ts in tap_samples:
        rec = dict(ts)
        s_date = str(rec.get("samplingEndDate") or "")
        if ref_date and s_date and s_date < ref_date:
            rec["preDatesViolation"] = True
            rec["temporalStatus"] = "PRE_DATES_VIOLATION"
            rec["temporalNote"] = (
                f"Historical sample ({s_date}) pre-dates latest violation ({ref_date}) — does not prove post-violation clearance."
            )
        elif ref_date and s_date:
            rec["preDatesViolation"] = False
            rec["temporalStatus"] = "POST_VIOLATION"
            rec["temporalNote"] = f"Sample ({s_date}) collected on/after latest violation start ({ref_date})."
        else:
            rec["preDatesViolation"] = False
            rec["temporalStatus"] = "BASELINE"
            rec["temporalNote"] = "Latest baseline tap sample recorded in EPA SDWA."
        out.append(rec)
    out.sort(key=lambda x: (str(x.get("contaminantCode") or ""), str(x.get("samplingEndDate") or "")))
    return out


def classify_verdict(
    target: Dict[str, Any],
    direct_violations: List[Dict[str, Any]],
    upstream_chains: List[Dict[str, Any]],
    cleanup_updates: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Compute the canonical 4-tier honest verdict from verified graph evidence."""
    direct_sorted = sort_violations_deterministically(direct_violations)
    updates = sorted(
        list(cleanup_updates or []),
        key=lambda u: str(u.get("recordedAt") or ""),
        reverse=True,
    )
    latest_sync = updates[0] if updates else None
    caveats = _collect_caveats(target, upstream_chains, latest_sync)

    open_direct = [v for v in direct_sorted if v.get("isOpen")]
    if direct_sorted:
        return {
            "tier": "DIRECT_VIOLATION",
            "subStatus": "OPEN" if open_direct else "RESOLVED",
            "label": "Direct EPA Health Violation (Open)" if open_direct else "Direct EPA Health Violation (Resolved)",
            "severity": "alert" if open_direct else "amber",
            "summary": (
                f"{target['name']} has {len(direct_sorted)} recorded direct EPA health-based "
                f"violation(s) (2022-2026), including {len(open_direct)} still open/unaddressed."
                if open_direct
                else f"{target['name']} has {len(direct_sorted)} direct EPA health-based "
                f"violation(s) (2022-2026), all marked Resolved/Archived by regulators."
            ),
            "caveats": caveats,
            "latestSyncUpdate": latest_sync,
            "primaryChainIndex": 0 if upstream_chains else None,
        }

    untreated_open: List[Tuple[int, Dict[str, Any]]] = []
    untreated_resolved: List[Tuple[int, Dict[str, Any]]] = []
    unknown_chains: List[Tuple[int, Dict[str, Any]]] = []
    retreated_chains: List[Tuple[int, Dict[str, Any]]] = []
    supplemental_chains: List[Tuple[int, Dict[str, Any]]] = []

    for idx, ch in enumerate(upstream_chains):
        viols = sort_violations_deterministically(ch.get("violations") or [])
        if not viols:
            continue
        is_pure = bool(ch.get("isPurePurchasedChain"))
        flags = [str(f or "U").upper() for f in (ch.get("pipeTreatedFlags") or [])]
        any_treated_y = any(f == "Y" for f in flags)
        all_explicit_n = len(flags) > 0 and all(f == "N" for f in flags)
        has_open = any(bool(v.get("isOpen")) for v in viols)

        if not is_pure:
            supplemental_chains.append((idx, ch))
        elif any_treated_y:
            retreated_chains.append((idx, ch))
        elif all_explicit_n:
            if has_open:
                untreated_open.append((idx, ch))
            else:
                untreated_resolved.append((idx, ch))
        else:
            # Preserves treatment uncertainty whenever ANY hop is blank ('U') or mixed ('P') without a confirmed 'Y'
            unknown_chains.append((idx, ch))

    if untreated_open:
        top_idx, top = untreated_open[0]
        return {
            "tier": "UPSTREAM_UNTREATED",
            "subStatus": "OPEN",
            "label": "Upstream Violation (OPEN) · No Downstream Re-Treatment Recorded",
            "severity": "alert",
            "summary": (
                f"{target['name']} shows 0 direct EPA health violations, but an upstream permanent "
                f"supplier {top['hops']} hop(s) away ({top['upstreamName']}) carries an OPEN/UNADDRESSED "
                f"EPA health violation with explicit IS_SOURCE_TREATED_IND='N' on every hop along the purchased-water chain."
            ),
            "caveats": caveats,
            "latestSyncUpdate": latest_sync,
            "primaryChainIndex": top_idx,
        }

    if untreated_resolved:
        top_idx, top = untreated_resolved[0]
        return {
            "tier": "UPSTREAM_UNTREATED",
            "subStatus": "RESOLVED",
            "label": "Upstream Violation (Resolved) · No Downstream Re-Treatment Recorded",
            "severity": "alert",
            "summary": (
                f"{target['name']} shows 0 direct EPA health violations, but an upstream permanent "
                f"supplier {top['hops']} hop(s) away ({top['upstreamName']}) had a resolved 2022-2026 "
                f"health violation with explicit IS_SOURCE_TREATED_IND='N' on every hop along the purchased-water chain."
            ),
            "caveats": caveats,
            "latestSyncUpdate": latest_sync,
            "primaryChainIndex": top_idx,
        }

    if unknown_chains:
        top_idx, top = unknown_chains[0]
        return {
            "tier": "UNKNOWN",
            "subStatus": "UPSTREAM_TREATMENT_UNKNOWN",
            "label": "Unknown — Missing EPA Downstream Treatment Metadata",
            "severity": "amber",
            "summary": (
                f"An upstream supplier ({top['upstreamName']}, {top['hops']} hop(s) away) had an EPA "
                f"health violation, but at least one pipe along the chain has a blank/partial treatment flag "
                f"({top.get('pipeTreatedFlags')}). Public EPA records do not prove whether downstream re-treatment occurred."
            ),
            "caveats": caveats,
            "latestSyncUpdate": latest_sync,
            "primaryChainIndex": top_idx,
        }

    if retreated_chains:
        top_idx, top = retreated_chains[0]
        return {
            "tier": "UPSTREAM_RETREATED_OR_SUPPLEMENTAL",
            "subStatus": "RETREATED",
            "label": "Downstream Treatment Recorded — Verify Contaminant Target",
            "severity": "safe",
            "summary": (
                f"Upstream supplier {top['upstreamName']} ({top['hops']} hop(s) away) had a 2022-2026 EPA "
                f"health notice. Downstream treatment is recorded in EPA (IS_SOURCE_TREATED_IND='Y') — "
                f"verify with your utility whether treatment targets this specific contaminant."
            ),
            "caveats": caveats,
            "latestSyncUpdate": latest_sync,
            "primaryChainIndex": top_idx,
        }

    if supplemental_chains:
        top_idx, top = supplemental_chains[0]
        return {
            "tier": "UPSTREAM_RETREATED_OR_SUPPLEMENTAL",
            "subStatus": "SUPPLEMENTAL",
            "label": "Context Only — Own-Source Supplemental Intertie",
            "severity": "safe",
            "summary": (
                f"{target['name']} produces its own primary water ({target.get('primarySource')}) and "
                f"only links to {top['upstreamName']} via a supplemental intertie (not sole-source dependency)."
            ),
            "caveats": caveats,
            "latestSyncUpdate": latest_sync,
            "primaryChainIndex": top_idx,
        }

    return {
        "tier": "NO_RECORDED_VIOLATION",
        "subStatus": "CLEAN_WINDOW",
        "label": "No 2022–2026 Health Violations Recorded",
        "severity": "safe",
        "summary": (
            f"No 2022–2026 health-based EPA SDWA violations were recorded for {target['name']} "
            f"or its permanent upstream wholesale suppliers."
        ),
        "caveats": caveats,
        "latestSyncUpdate": latest_sync,
        "primaryChainIndex": 0 if upstream_chains else None,
    }


def _collect_caveats(
    target: Dict[str, Any],
    upstream_chains: List[Dict[str, Any]],
    latest_sync: Optional[Dict[str, Any]] = None,
) -> List[str]:
    caveats: List[str] = []
    if target.get("hasLocalWells"):
        cnt = target.get("localWellCount", 0)
        caveats.append(
            f"Blended supply: {target['name']} also operates {cnt} active local groundwater well(s) in addition to purchased wholesale water."
        )
    if target.get("tpCount", 0) > 0:
        caveats.append(
            f"Local treatment facilities: {target['name']} lists {target['tpCount']} active EPA Treatment Plant (TP) facility record(s) — verify with the utility whether those treat purchased water or local wells."
        )
    direct_sellers = {
        ch["chainNodes"][-2]["id"]
        for ch in upstream_chains
        if ch.get("chainNodes") and len(ch["chainNodes"]) >= 2
    }
    if len(direct_sellers) >= 2:
        viol_branches = {
            ch["chainNodes"][-2]["id"]
            for ch in upstream_chains
            if ch.get("violations") and ch.get("chainNodes") and len(ch["chainNodes"]) >= 2
        }
        if viol_branches and len(viol_branches) < len(direct_sellers):
            caveats.append(
                f"BLENDED_MULTI_SOURCE: {target['name']} receives permanent wholesale water from {len(direct_sellers)} direct suppliers ({len(direct_sellers) - len(viol_branches)} clean branch(es) and {len(viol_branches)} branch(es) with upstream violations)."
            )
    if any(not ch.get("isPurePurchasedChain") for ch in upstream_chains):
        caveats.append(
            "Supplemental intertie present: at least one connection feeds an own-source system (not sole-source purchased water)."
        )
    if any("U" in (ch.get("pipeTreatedFlags") or []) or "P" in (ch.get("pipeTreatedFlags") or []) for ch in upstream_chains):
        caveats.append(
            "Incomplete EPA metadata: at least one wholesale pipe has a blank ('U') or partial ('P') IS_SOURCE_TREATED_IND flag."
        )
    if latest_sync:
        caveats.append(
            f"Live EPA sync attached ({latest_sync.get('recordedAt')}): {latest_sync.get('note')}"
        )
    return caveats


def resolve_system_id(query_text: str, *, db_path: Path | str = DEFAULT_DB_PATH) -> List[Dict[str, Any]]:
    """Resolve a US PWSID, 5-digit ZIP, city, or system name to candidate WaterSystems."""
    q = (query_text or "").strip()
    if not q:
        return []

    # Exact PWSID match first
    exact = run_cypher(
        """
        MATCH (w:WaterSystem {id: $id})
        RETURN w.id AS id, w.name AS name, w.state AS state, w.city AS city,
               w.zip AS zip, w.pop AS pop, w.primarySource AS primarySource,
               w.isSchoolOrDaycare AS isSchoolOrDaycare, w.lat AS lat, w.lon AS lon
        """,
        db_path=db_path,
        params={"id": q.upper()},
    )
    if exact.rows:
        return exact.rows

    # Fulltext index search (escape Lucene special chars cleanly)
    safe_q = "".join(ch if ch.isalnum() or ch in (" ", "-", "_") else " " for ch in q).strip()
    if not safe_q:
        return []
    ft = run_cypher(
        """
        CALL db.index.fulltext.queryNodes('ws_search', $q) YIELD node, score
        RETURN node.id AS id, node.name AS name, node.state AS state, node.city AS city,
               node.zip AS zip, node.pop AS pop, node.primarySource AS primarySource,
               node.isSchoolOrDaycare AS isSchoolOrDaycare, node.lat AS lat, node.lon AS lon,
               score
        ORDER BY score DESC, node.pop DESC
        LIMIT 15
        """,
        db_path=db_path,
        params={"q": safe_q},
    )
    return ft.rows


def trace_system(pwsid: str, *, db_path: Path | str = DEFAULT_DB_PATH) -> Dict[str, Any]:
    """Run a full multi-hop Relate Cypher trace for one WaterSystem and compute its 4-tier verdict."""
    pid = pwsid.strip().upper()
    total_ms = 0.0

    # 1. Target details, direct violations, tap samples, water sources, treatment plants, cleanup updates
    q_target = """
    MATCH (w:WaterSystem {id: $pwsid})
    OPTIONAL MATCH (w)-[:HAS_VIOLATION]->(v:Violation)
    OPTIONAL MATCH (w)-[:HAS_TAP_SAMPLE]->(ts:TapSample)
    OPTIONAL MATCH (ws:WaterSource)-[:FEEDS_INTAKE]->(w)
    OPTIONAL MATCH (w)-[:OPERATES]->(tp:TreatmentPlant)
    OPTIONAL MATCH (w)-[:HAS_CLEANUP_UPDATE]->(cu:CleanupUpdate)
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
           collect(DISTINCT CASE WHEN cu IS NULL THEN NULL ELSE {
             recordedAt: cu.recordedAt, sourceUrl: cu.sourceUrl, note: cu.note,
             openViolationCount: cu.openViolationCount
           } END) AS cleanupUpdates,
           collect(DISTINCT CASE WHEN m IS NULL THEN NULL ELSE {id: m.id, name: m.name} END) AS mutualAidPeers
    """
    r_target = run_cypher(q_target, db_path=db_path, params={"pwsid": pid})
    total_ms += r_target.elapsed_ms
    if not r_target.rows:
        raise ValueError(f"WaterSystem '{pid}' not found in {db_path}")

    row = r_target.rows[0]
    direct_viols = sort_violations_deterministically(
        [x for x in (row.pop("directViolations") or []) if x is not None]
    )
    raw_tap_samples = [x for x in (row.pop("tapSamples") or []) if x is not None]
    water_sources = [x for x in (row.pop("waterSources") or []) if x is not None]
    treatment_plants = [x for x in (row.pop("treatmentPlants") or []) if x is not None]
    cleanup_updates = [x for x in (row.pop("cleanupUpdates") or []) if x is not None]
    mutual_aid = [x for x in (row.pop("mutualAidPeers") or []) if x is not None]
    target = row

    # 2. Multi-hop upstream permanent non-mutual-aid node-simple paths (1..5 hops, target-anchored)
    q_up = """
    MATCH (target:WaterSystem {id: $pwsid})
    MATCH p = (target)<-[rels:SUPPLIES*1..5]-(src:WaterSystem)
    WHERE all(r IN rels WHERE r.isMutualAid = false)
      AND src.id <> target.id
      AND all(i IN range(0, size(nodes(p)) - 2) WHERE none(j IN range(i + 1, size(nodes(p)) - 1) WHERE nodes(p)[i].id = nodes(p)[j].id))
    WITH p, src, reverse(nodes(p)) AS orderedNodes, reverse(rels) AS orderedRels
    WITH p, src, orderedNodes, orderedRels,
         all(n IN tail(orderedNodes) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP']) AS isPurePurchasedChain
    OPTIONAL MATCH (src)-[:HAS_VIOLATION]->(v:Violation)
    OPTIONAL MATCH (src)-[:HAS_CLEANUP_UPDATE]->(cu:CleanupUpdate)
    RETURN length(p) AS hops,
           isPurePurchasedChain,
           [n IN orderedNodes | {
             id: n.id, name: n.name, state: n.state, city: n.city, pop: n.pop,
             primarySource: n.primarySource, hasLocalWells: n.hasLocalWells,
             tpCount: n.tpCount, officePhone: n.officePhone, lat: n.lat, lon: n.lon,
             intakeNames: n.intakeNames
           }] AS chainNodes,
           [r IN orderedRels | {
             buyerTreated: r.buyerTreated, sellerTreatment: r.sellerTreatment,
             facilityName: r.facilityName, connCount: r.connCount,
             isMultiHopCycle: r.isMultiHopCycle
           }] AS chainPipes,
           src.id AS upstreamId,
           src.name AS upstreamName,
           collect(DISTINCT CASE WHEN v IS NULL THEN NULL ELSE {
             id: v.id, violationId: v.violationId, contaminantCode: v.contaminantCode,
             contaminant: v.contaminant, category: v.category, measure: v.measure,
             mcl: v.mcl, unit: v.unit, beginDate: v.beginDate, endDate: v.endDate,
             status: v.status, rtcDate: v.rtcDate, enfCode: v.enfCode, enfDesc: v.enfDesc,
             hasSox: v.hasSox, hasPublicNotice: v.hasPublicNotice, isOpen: v.isOpen, pnTier: v.pnTier
           } END) AS violations,
           collect(DISTINCT CASE WHEN cu IS NULL THEN NULL ELSE {
             pwsid: src.id, recordedAt: cu.recordedAt, sourceUrl: cu.sourceUrl,
             note: cu.note, openViolationCount: cu.openViolationCount
           } END) AS upstreamCleanupUpdates
    ORDER BY hops ASC, src.id ASC
    """
    r_up = run_cypher(q_up, db_path=db_path, params={"pwsid": pid})
    total_ms += r_up.elapsed_ms

    upstream_chains: List[Dict[str, Any]] = []
    contaminant_codes: List[str] = [v["contaminantCode"] for v in direct_viols if v.get("contaminantCode")]
    all_cleanup_updates = list(cleanup_updates)
    for ch in r_up.rows:
        viols = sort_violations_deterministically(
            [x for x in (ch.get("violations") or []) if x is not None]
        )
        for cu in (ch.get("upstreamCleanupUpdates") or []):
            if cu is not None:
                all_cleanup_updates.append(cu)
        for v in viols:
            if v.get("contaminantCode") and v["contaminantCode"] not in contaminant_codes:
                contaminant_codes.append(v["contaminantCode"])
        upstream_chains.append(
            {
                "hops": ch["hops"],
                "isPurePurchasedChain": ch["isPurePurchasedChain"],
                "upstreamId": ch["upstreamId"],
                "upstreamName": ch["upstreamName"],
                "chainNodes": ch["chainNodes"],
                "chainPipes": ch["chainPipes"],
                "pipeTreatedFlags": [p["buyerTreated"] for p in ch["chainPipes"]],
                "violations": viols,
            }
        )

    tap_samples = annotate_tap_samples_temporally(raw_tap_samples, direct_viols, upstream_chains)

    # 3. Graph-native NSF filter standards for observed contaminants
    filter_guidance: List[Dict[str, Any]] = []
    if contaminant_codes:
        r_filt = run_cypher(
            """
            MATCH (c:Contaminant)-[rb:REDUCED_BY]->(f:FilterStandard)
            WHERE c.code IN $codes
            RETURN c.code AS contaminantCode, c.name AS contaminant, c.group AS group,
                   f.id AS filterId, f.name AS filterName, f.standardCode AS standardCode,
                   rb.works AS works, rb.note AS note
            ORDER BY c.code ASC, rb.works DESC
            """,
            db_path=db_path,
            params={"codes": contaminant_codes},
        )
        total_ms += r_filt.elapsed_ms
        filter_guidance = r_filt.rows

    verdict = classify_verdict(target, direct_viols, upstream_chains, all_cleanup_updates)

    # 4. Build pre-filled utility inquiry email text
    inquiry = build_utility_inquiry(target, verdict, direct_viols, upstream_chains, tap_samples)

    # 5. Official verifiable evidence links for every unique system in the trace
    seen_ids = [target["id"]]
    for ch in upstream_chains:
        for n in ch["chainNodes"]:
            if n["id"] not in seen_ids:
                seen_ids.append(n["id"])
    evidence_links = [
        {
            "pwsid": sid,
            "echoDetailedFacilityReport": echo_facility_url(sid),
            "envirofactsViolationsJson": envirofacts_violations_url(sid),
            "envirofactsFacilitiesJson": envirofacts_facilities_url(sid),
        }
        for sid in seen_ids
    ]

    return {
        "target": target,
        "verdict": verdict,
        "directViolations": direct_viols,
        "upstreamChains": upstream_chains,
        "waterSources": water_sources,
        "treatmentPlants": treatment_plants,
        "tapSamples": tap_samples,
        "cleanupUpdates": all_cleanup_updates,
        "mutualAidPeers": mutual_aid,
        "filterGuidance": filter_guidance,
        "utilityInquiry": inquiry,
        "evidenceLinks": evidence_links,
        "elapsedMs": round(total_ms, 2),
    }


def build_utility_inquiry(
    target: Dict[str, Any],
    verdict: Dict[str, Any],
    direct_viols: List[Dict[str, Any]],
    upstream_chains: List[Dict[str, Any]],
    tap_samples: List[Dict[str, Any]],
) -> Dict[str, str]:
    """Generate a respectful, citation-backed resident inquiry email for the utility."""
    name = target["name"]
    pid = target["id"]
    top_chain = next((c for c in upstream_chains if c.get("violations")), None)

    if top_chain:
        v = top_chain["violations"][0]
        chain_str = " -> ".join(f"{n['name']} ({n['id']})" for n in top_chain["chainNodes"])
        subject = f"Water quality & latest tap test inquiry — {name} ({pid})"
        body = (
            f"Hello {name} Water Department,\n\n"
            f"I am a resident/customer reviewing official US EPA SDWA public records (2026Q3). "
            f"EPA facility records trace a wholesale water connection along:\n"
            f"  {chain_str}\n\n"
            f"Upstream supplier {top_chain['upstreamName']} ({top_chain['upstreamId']}) has EPA "
            f"Violation ID {v['violationId']} ({v['contaminant']}, {v['category']}, "
            f"begin date {v['beginDate']}, status: {v['status']}"
            f"{', RTC: ' + v['rtcDate'] if v.get('rtcDate') else ''}).\n\n"
            f"Could you please share:\n"
            f"1. The most recent local tap-water test results for {v['contaminant']} in {name} ({pid})?\n"
            f"2. Whether {name} applies additional treatment to purchased water from this connection?\n"
            f"3. A link or copy of the latest annual Consumer Confidence Report (CCR)?\n\n"
            f"Thank you for your time and public service."
        )
    elif direct_viols:
        v = direct_viols[0]
        subject = f"Follow-up on EPA Violation {v['violationId']} ({v['contaminant']}) — {name} ({pid})"
        body = (
            f"Hello {name} Water Department,\n\n"
            f"I reviewed public US EPA SDWA records for {name} ({pid}) noting Violation ID "
            f"{v['violationId']} ({v['contaminant']}, begin date {v['beginDate']}, status: {v['status']}).\n\n"
            f"Could you share the latest follow-up sampling results and current Consumer Confidence Report?\n\n"
            f"Thank you!"
        )
    else:
        subject = f"Request for latest Consumer Confidence Report — {name} ({pid})"
        body = (
            f"Hello {name} Water Department,\n\n"
            f"Could you please share a link or copy of the latest annual Consumer Confidence Report (CCR) "
            f"and recent tap-water quality results for {name} ({pid})?\n\n"
            f"Thank you!"
        )

    return {
        "officePhone": target.get("officePhone") or "",
        "subject": subject,
        "body": body,
    }
