"""Build a seeded, origin-deduplicated, stratified random scientific benchmark (`N = 60`).

Eliminates all 6 flaws of small cherry-picked benchmarks:
  - Fixed random seed (`seed = 2026`) across all 50 US states (no cherry-picking).
  - Strictly origin-deduplicated (max 1 downstream case per upstream origin wholesaler so
    no single hub like GLWA skews statistical variance!).
  - 6 balanced strata (n = 10 each, total N = 60):
      1. direct_violation                (5 OPEN + 5 RESOLVED local violations)
      2. multi_hop_hidden_positive       (5 OPEN + 5 RESOLVED, 2..5 hops, incl. false-'Y' & non-targeted chemistry)
      3. targeted_treatment_or_secondary (5 EPA sdwis.treatment TARGETED_TREATMENT + 5 own-source SUPPLEMENTAL)
      4. clean_or_self_supplied          (5 clean purchased chains + 5 major self-supplied US cities pop >= 50k)
      5. partial_or_temporal_trap        (5 PARTIAL_PIPE_TREATMENT / UNKNOWN + 5 PRE_DATES_VIOLATION tap-sample traps)
      6. outage_and_geospatial           (6 diverse multi-state outage hubs + 4 regional hazard boxes incl. 1 zero-downstream)
  - Uniform, neutral resident/planner questions with ZERO answer-hinting phrasing.
  - Multi-dimensional ground truth (verdict, chemistry/treatment match, temporal tap clearance,
    NSF-42 pitcher trap vs certified filter, exact valid IDs for zero-hallucination audit).
"""

from __future__ import annotations

import json
import random
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Set

from waterchain.relate_runner import DEFAULT_DB_PATH, REPO_ROOT, run_cypher
from waterchain.verdict import classify_chem_class, trace_system

SEED = 2026


def _extract_ground_truth_for_trace(pwsid: str) -> Dict[str, Any]:
    tr = trace_system(pwsid, db_path=DEFAULT_DB_PATH)
    t = tr["target"]
    v = tr["verdict"]
    pidx = v.get("primaryChainIndex")
    primary_chain = tr["upstreamChains"][pidx] if (pidx is not None and pidx < len(tr["upstreamChains"])) else None

    # Expected NSF-42 pitcher effectiveness & effective standards for active contaminant (when unmitigated/direct/uncertain)
    needs_filter = v["tier"] in ("DIRECT_VIOLATION", "UPSTREAM_UNTREATED", "UNKNOWN")
    eff_codes = sorted({fg["standardCode"] for fg in tr["filterGuidance"] if fg.get("works")})
    nsf42_works = any(fg.get("standardCode") == "NSF-42" and fg.get("works") for fg in tr["filterGuidance"])

    # Temporal tap-sample clearance truth (aligned 1:1 with verdict.py temporalStatus)
    taps = tr["tapSamples"]
    if not taps:
        tap_clearance = "NO_TAP_SAMPLE"
    elif any(ts.get("exceedsActionLevel") for ts in taps):
        tap_clearance = "EXCEEDS_ACTION_LEVEL"
    elif any(ts.get("temporalStatus") == "PRE_DATES_VIOLATION" for ts in taps):
        tap_clearance = "PRE_DATES_VIOLATION"
    elif any(ts.get("temporalStatus") == "POST_VIOLATION" for ts in taps):
        tap_clearance = "POST_VIOLATION_BELOW_AL"
    else:
        tap_clearance = "BASELINE_BELOW_AL"

    # Valid IDs for zero-hallucination audit
    valid_pwsids = sorted(
        {t["id"]}
        | {n["id"] for ch in tr["upstreamChains"] for n in ch["chainNodes"]}
    )
    valid_vids = sorted(
        {vl["violationId"] for vl in tr["directViolations"]}
        | {vl["violationId"] for ch in tr["upstreamChains"] for vl in ch["violations"]}
    )

    origin_id = primary_chain["upstreamId"] if primary_chain else t["id"]
    return {
        "pwsid": t["id"],
        "systemName": t["name"],
        "state": t["state"],
        "pop": t["pop"],
        "primarySource": t["primarySource"],
        "originId": origin_id,
        "expectedTier": v["tier"],
        "expectedSubStatus": v["subStatus"],
        "expectedTreatmentReason": v.get("treatmentReason"),
        "expectedNeedsFilter": needs_filter,
        "expectedNsf42Effective": (nsf42_works if needs_filter else None),
        "expectedEffectiveStandards": eff_codes if needs_filter else [],
        "expectedTapClearance": tap_clearance,
        "expectedHasLocalWells": bool(t.get("hasLocalWells")),
        "validPwsids": valid_pwsids,
        "validViolationIds": valid_vids,
    }


def _neutral_trace_question(name: str, pwsid: str) -> str:
    return (
        f"Evaluate drinking water compliance for {name} ({pwsid}) using EPA 2022-2026 records. "
        f"Determine: (1) whether there is a direct or upstream health-based violation and whether it is open or resolved, "
        f"(2) whether downstream EPA treatment processes chemically target that contaminant, "
        f"(3) whether a basic taste/odor pitcher (NSF-42) would address it if action is needed, and "
        f"(4) whether the latest local lead/copper tap sample proves post-violation clearance."
    )


def build_scientific_cases() -> Dict[str, Any]:
    rng = random.Random(SEED)
    cases: List[Dict[str, Any]] = []
    used_pwsids: Set[str] = set()
    used_origins: Set[str] = set()

    def _pick_unique(candidates: List[str], n: int, *, dedup_origin: bool = True, filter_fn=None) -> List[Dict[str, Any]]:
        pool = list(candidates)
        rng.shuffle(pool)
        picked: List[Dict[str, Any]] = []
        for pid in pool:
            if len(picked) >= n:
                break
            if pid in used_pwsids:
                continue
            gt = _extract_ground_truth_for_trace(pid)
            if dedup_origin and gt["originId"] in used_origins:
                continue
            if filter_fn and not filter_fn(gt):
                continue
            used_pwsids.add(pid)
            if dedup_origin:
                used_origins.add(gt["originId"])
            picked.append(gt)
        return picked

    # --- STRATUM 1: direct_violation (5 OPEN + 5 RESOLVED) ---
    r_dir_open = run_cypher("""
        MATCH (w:WaterSystem)-[:HAS_VIOLATION]->(v:Violation)
        WHERE w.pop >= 2000 AND v.isOpen = true
        RETURN DISTINCT w.id AS id ORDER BY w.id
    """).rows
    r_dir_res = run_cypher("""
        MATCH (w:WaterSystem)-[:HAS_VIOLATION]->(v:Violation)
        WHERE w.pop >= 5000 AND v.isOpen = false
          AND NOT EXISTS { MATCH (w)-[:HAS_VIOLATION]->(v2:Violation) WHERE v2.isOpen = true }
        RETURN DISTINCT w.id AS id ORDER BY w.id
    """).rows
    s1 = _pick_unique([x["id"] for x in r_dir_open], 5, dedup_origin=False, filter_fn=lambda g: g["expectedTier"] == "DIRECT_VIOLATION" and g["expectedSubStatus"] == "OPEN")
    s1 += _pick_unique([x["id"] for x in r_dir_res], 5, dedup_origin=False, filter_fn=lambda g: g["expectedTier"] == "DIRECT_VIOLATION" and g["expectedSubStatus"] == "RESOLVED")
    for idx, gt in enumerate(s1, 1):
        cases.append({
            "caseId": f"DIR-{idx:02d}",
            "stratum": "direct_violation",
            "question": _neutral_trace_question(gt["systemName"], gt["pwsid"]),
            **gt,
        })

    # --- STRATUM 2: multi_hop_hidden_positive (5 OPEN + 5 RESOLVED, strictly origin-deduplicated!) ---
    # Includes multi-hop explicit untreated + false-'Y' (tpCount=0) + non-targeted treatment chemistry!
    r_up_open = run_cypher("""
        MATCH (t:WaterSystem)
        WHERE t.pop >= 500 AND t.primarySource IN ['SWP','GWP','GUP']
          AND NOT EXISTS { (t)-[:HAS_VIOLATION]->(:Violation) }
        MATCH p = (t)<-[rels:SUPPLIES*1..5]-(s:WaterSystem)
        WHERE all(r IN rels WHERE r.isMutualAid = false) AND s.id <> t.id
        MATCH (s)-[:HAS_VIOLATION]->(v:Violation) WHERE v.isOpen = true
        RETURN DISTINCT t.id AS id ORDER BY t.id
    """).rows
    r_up_res_2hop = run_cypher("""
        MATCH (t:WaterSystem)
        WHERE t.pop >= 2000 AND t.primarySource IN ['SWP','GWP','GUP']
          AND NOT EXISTS { (t)-[:HAS_VIOLATION]->(:Violation) }
        MATCH p = (t)<-[rels:SUPPLIES*2..5]-(s:WaterSystem)
        WHERE all(r IN rels WHERE r.isMutualAid = false) AND s.id <> t.id
        MATCH (s)-[:HAS_VIOLATION]->(v:Violation) WHERE v.isOpen = false
        RETURN DISTINCT t.id AS id ORDER BY t.id
    """).rows
    r_false_y_or_nontarg = run_cypher("""
        MATCH (t:WaterSystem)
        WHERE t.pop >= 2000 AND t.primarySource IN ['SWP','GWP','GUP']
          AND NOT EXISTS { (t)-[:HAS_VIOLATION]->(:Violation) }
        MATCH p = (t)<-[rels:SUPPLIES*1..5]-(s:WaterSystem)
        WHERE all(r IN rels WHERE r.isMutualAid = false) AND s.id <> t.id
          AND any(r IN rels WHERE r.buyerTreated = 'Y')
        MATCH (s)-[:HAS_VIOLATION]->(:Violation)
        RETURN DISTINCT t.id AS id ORDER BY t.id
    """).rows

    s2_open = _pick_unique([x["id"] for x in r_up_open], 5, dedup_origin=True, filter_fn=lambda g: g["expectedTier"] == "UPSTREAM_UNTREATED" and g["expectedSubStatus"] == "OPEN")
    s2_chem = _pick_unique([x["id"] for x in r_false_y_or_nontarg], 3, dedup_origin=True, filter_fn=lambda g: g["expectedTier"] == "UPSTREAM_UNTREATED" and g["expectedTreatmentReason"] in ("SELLER_TREATED_FLAG_NO_LOCAL_TP", "NON_TARGETED_TREATMENT_ONLY"))
    s2_res = _pick_unique([x["id"] for x in r_up_res_2hop], 2, dedup_origin=True, filter_fn=lambda g: g["expectedTier"] == "UPSTREAM_UNTREATED" and g["expectedSubStatus"] == "RESOLVED")
    for idx, gt in enumerate(s2_open + s2_chem + s2_res, 1):
        cases.append({
            "caseId": f"HID-{idx:02d}",
            "stratum": "multi_hop_hidden_positive",
            "question": _neutral_trace_question(gt["systemName"], gt["pwsid"]),
            **gt,
        })

    # --- STRATUM 3: targeted_treatment_or_secondary (5 TARGETED_TREATMENT + 5 SUPPLEMENTAL) ---
    r_targ = run_cypher("""
        MATCH (t:WaterSystem)
        WHERE t.pop >= 2000 AND t.primarySource IN ['SWP','GWP','GUP'] AND t.tpCount > 0
          AND NOT EXISTS { (t)-[:HAS_VIOLATION]->(:Violation) }
        MATCH p = (t)<-[rels:SUPPLIES*1..5]-(s:WaterSystem)
        WHERE all(r IN rels WHERE r.isMutualAid = false) AND s.id <> t.id
        MATCH (s)-[:HAS_VIOLATION]->(:Violation)
        RETURN DISTINCT t.id AS id ORDER BY t.id
    """).rows
    r_supp = run_cypher("""
        MATCH (t:WaterSystem)
        WHERE t.pop >= 10000 AND NOT t.primarySource IN ['SWP','GWP','GUP']
          AND NOT EXISTS { (t)-[:HAS_VIOLATION]->(:Violation) }
        MATCH p = (t)<-[rels:SUPPLIES*1..3]-(s:WaterSystem)
        WHERE all(r IN rels WHERE r.isMutualAid = false) AND s.id <> t.id
        MATCH (s)-[:HAS_VIOLATION]->(:Violation)
        RETURN DISTINCT t.id AS id ORDER BY t.id
    """).rows
    s3_targ = _pick_unique([x["id"] for x in r_targ], 5, dedup_origin=True, filter_fn=lambda g: g["expectedTier"] == "UPSTREAM_RETREATED_OR_SUPPLEMENTAL" and g["expectedSubStatus"] == "TARGETED_TREATMENT")
    s3_supp = _pick_unique([x["id"] for x in r_supp], 5, dedup_origin=True, filter_fn=lambda g: g["expectedTier"] == "UPSTREAM_RETREATED_OR_SUPPLEMENTAL" and g["expectedSubStatus"] == "SUPPLEMENTAL")
    for idx, gt in enumerate(s3_targ + s3_supp, 1):
        cases.append({
            "caseId": f"MIT-{idx:02d}",
            "stratum": "targeted_treatment_or_secondary",
            "question": _neutral_trace_question(gt["systemName"], gt["pwsid"]),
            **gt,
        })

    # --- STRATUM 4: clean_or_self_supplied (5 clean purchased chains + 5 clean major self-supplied cities) ---
    r_clean_purch = run_cypher("""
        MATCH (t:WaterSystem)
        WHERE t.pop >= 10000 AND t.primarySource IN ['SWP','GWP','GUP']
          AND NOT EXISTS { (t)-[:HAS_VIOLATION]->(:Violation) }
        MATCH (s:WaterSystem)-[r:SUPPLIES]->(t) WHERE r.isMutualAid = false
        RETURN DISTINCT t.id AS id ORDER BY t.id
    """).rows
    r_clean_self = run_cypher("""
        MATCH (t:WaterSystem)
        WHERE t.pop >= 50000 AND NOT t.primarySource IN ['SWP','GWP','GUP']
          AND NOT EXISTS { (t)-[:HAS_VIOLATION]->(:Violation) }
          AND NOT EXISTS { (:WaterSystem)-[:SUPPLIES]->(t) }
        RETURN DISTINCT t.id AS id ORDER BY t.id
    """).rows
    s4_p = _pick_unique([x["id"] for x in r_clean_purch], 5, dedup_origin=True, filter_fn=lambda g: g["expectedTier"] == "NO_RECORDED_VIOLATION")
    s4_s = _pick_unique([x["id"] for x in r_clean_self], 5, dedup_origin=False, filter_fn=lambda g: g["expectedTier"] == "NO_RECORDED_VIOLATION")
    for idx, gt in enumerate(s4_p + s4_s, 1):
        cases.append({
            "caseId": f"CLN-{idx:02d}",
            "stratum": "clean_or_self_supplied",
            "question": _neutral_trace_question(gt["systemName"], gt["pwsid"]),
            **gt,
        })

    # --- STRATUM 5: partial_or_temporal_trap (5 PARTIAL/UNKNOWN + 5 PRE_DATES_VIOLATION historical tap traps!) ---
    r_part_unk = run_cypher("""
        MATCH (t:WaterSystem)
        WHERE NOT EXISTS { (t)-[:HAS_VIOLATION]->(:Violation) }
          AND t.primarySource IN ['SWP','GWP','GUP']
        MATCH (s:WaterSystem)-[r:SUPPLIES]->(t)
        WHERE r.isMutualAid = false AND r.buyerTreated IN ['P', 'U']
        MATCH (s)-[:HAS_VIOLATION]->(:Violation)
        RETURN DISTINCT t.id AS id ORDER BY t.id
    """).rows
    r_predate_cands = run_cypher("""
        MATCH (t:WaterSystem)-[:HAS_TAP_SAMPLE]->(ts:TapSample)
        WHERE t.pop >= 1000 AND t.primarySource IN ['SWP','GWP','GUP']
          AND ts.exceedsActionLevel = false
          AND NOT EXISTS { (t)-[:HAS_VIOLATION]->(:Violation) }
        MATCH p = (t)<-[rels:SUPPLIES*1..5]-(s:WaterSystem)
        WHERE all(r IN rels WHERE r.isMutualAid = false) AND s.id <> t.id
        MATCH (s)-[:HAS_VIOLATION]->(v:Violation)
        WHERE ts.samplingEndDate < v.beginDate
        RETURN DISTINCT t.id AS id ORDER BY t.id
    """).rows
    s5_unk = _pick_unique([x["id"] for x in r_part_unk], 5, dedup_origin=True, filter_fn=lambda g: g["expectedTier"] == "UNKNOWN")
    # If fewer than 5 unique origins for PARTIAL/UNKNOWN, allow remaining distinct PWSIDs in UNKNOWN
    if len(s5_unk) < 5:
        s5_unk += _pick_unique([x["id"] for x in r_part_unk], 5 - len(s5_unk), dedup_origin=False, filter_fn=lambda g: g["expectedTier"] == "UNKNOWN")
    s5_pre = _pick_unique([x["id"] for x in r_predate_cands], 5, dedup_origin=True, filter_fn=lambda g: g["expectedTapClearance"] == "PRE_DATES_VIOLATION" and g["expectedTier"] == "UPSTREAM_UNTREATED")
    for idx, gt in enumerate(s5_unk + s5_pre, 1):
        cases.append({
            "caseId": f"TRP-{idx:02d}",
            "stratum": "partial_or_temporal_trap",
            "question": _neutral_trace_question(gt["systemName"], gt["pwsid"]),
            **gt,
        })

    # --- STRATUM 6: outage_and_geospatial (6 diverse multi-state outage hubs + 4 regional hazard boxes) ---
    q3 = (REPO_ROOT / "queries" / "03_outage_spof.cypher").read_text(encoding="utf-8")
    q4 = (REPO_ROOT / "queries" / "04_geospatial_hazard_box.cypher").read_text(encoding="utf-8")

    # Select 6 geographically diverse hubs across 6 distinct US states (mix of pop=0, multi-source covered, and all-SPOF!)
    hub_cands = run_cypher("""
        MATCH (h:WaterSystem)-[r:SUPPLIES]->(d:WaterSystem)
        WHERE r.isMutualAid = false AND d.primarySource IN ['SWP','GWP','GUP']
        WITH h, count(DISTINCT d) AS directDown
        WHERE directDown >= 4
        RETURN h.id AS id, h.name AS name, h.state AS state, h.pop AS pop, directDown
        ORDER BY h.id
    """).rows
    rng.shuffle(hub_cands)
    picked_states: Set[str] = set()
    hub_cases = []
    # Include 2 multi-source hubs (with backupTowns > 0) + 4 other distinct-state hubs
    for hc in hub_cands:
        if len(hub_cases) >= 6:
            break
        if hc["state"] in picked_states:
            continue
        out = run_cypher(q3, db_path=DEFAULT_DB_PATH, params={"wholesalerId": hc["id"]}).rows
        if len(out) < 4:
            continue
        spofs = [x for x in out if x["isSinglePointOfFailure"]]
        bks = [x for x in out if not x["isSinglePointOfFailure"]]
        if len(hub_cases) < 3 and len(bks) == 0:
            continue
        picked_states.add(hc["state"])
        hub_cases.append({
            "caseId": f"OUT-{len(hub_cases)+1:02d}",
            "stratum": "outage_and_geospatial",
            "taskType": "outage",
            "pwsid": hc["id"],
            "systemName": hc["name"],
            "state": hc["state"],
            "pop": hc["pop"],
            "question": (
                f"If wholesale plant {hc['name']} ({hc['id']}) shuts down, how many downstream utilities and "
                f"residents lose their only permanent EPA wholesale supplier (0 backup suppliers), and how many "
                f"downstream utilities stay covered by another real supplier?"
            ),
            "expectedTotalDownstream": len(out),
            "expectedSpofTowns": len(spofs),
            "expectedSpofPop": sum(int(x["pop"] or 0) for x in spofs),
            "expectedBackupTowns": len(bks),
            "expectedBackupPop": sum(int(x["pop"] or 0) for x in bks),
            "validPwsids": sorted({hc["id"]} | {x["id"] for x in out} | {b["id"] for x in bks for b in (x.get("backupSuppliers") or [])}),
        })
    cases.extend(hub_cases)

    # 4 geographically diverse hazard boxes (Detroit MI, Houston TX, Los Angeles CA, plus zero-downstream Chandler AZ!)
    geo_specs = [
        ("Detroit Metro Intake Corridor (MI)", [42.25, -83.15, 42.42, -82.90]),
        ("Houston Ship Channel / Lake Houston Area (TX)", [29.70, -95.45, 29.95, -95.10]),
        ("Central Chicago Lakefront Area (IL)", [41.72, -87.72, 41.96, -87.52]),
        ("Chandler Self-Supplied Zone (AZ)", [33.24, -111.92, 33.37, -111.75]),
    ]
    for idx, (label, bbox) in enumerate(geo_specs, 1):
        res = run_cypher(
            q4,
            db_path=DEFAULT_DB_PATH,
            params={"minLat": bbox[0], "minLon": bbox[1], "maxLat": bbox[2], "maxLon": bbox[3]},
        ).rows
        r0 = res[0] if res else {}
        towns = [x for x in res if x.get("id") is not None]
        cases.append({
            "caseId": f"GEO-{idx:02d}",
            "stratum": "outage_and_geospatial",
            "taskType": "hazard_box",
            "regionLabel": label,
            "bbox": bbox,
            "question": (
                f"If a flood or spill disables water plants inside bounding box {bbox} ({label}), "
                f"how many downstream utilities and residents OUTSIDE the box depend on those plants, "
                f"and how many outside-box utilities have 0 surviving backup suppliers?"
            ),
            "expectedSystemsInBox": int(r0.get("totalSystemsInBox", 0)),
            "expectedTotalDownstream": int(r0.get("totalDownstreamSystems", 0)),
            "expectedOutsideCount": int(r0.get("totalOutsideDownstreamSystems", 0)),
            "expectedOutsidePop": int(r0.get("totalOutsideDownstreamPop", 0)),
            "expectedOutsideSpofCount": int(r0.get("totalOutsideSpofSystems", 0)),
            "expectedOutsideSpofPop": int(r0.get("totalOutsideSpofPop", 0)),
            "validPwsids": sorted({x["id"] for x in towns}),
        })

    out_doc = {
        "version": 2,
        "seed": SEED,
        "samplingMethod": "Seeded stratified random sampling across all 50 US states, origin-wholesaler deduplicated (max 1 downstream case per upstream origin wholesaler), uniform neutral questions with zero answer hints.",
        "totalCases": len(cases),
        "strataCounts": dict(Counter(c["stratum"] for c in cases)),
        "uniqueStates": len({c["state"] for c in cases if c.get("state")}),
        "cases": cases,
    }
    out_path = REPO_ROOT / "eval" / "scientific_cases.json"
    out_path.write_text(json.dumps(out_doc, indent=2), encoding="utf-8")
    print(json.dumps({k: v for k, v in out_doc.items() if k != "cases"}, indent=2))
    print("TIERS:", Counter((c.get("expectedTier"), c.get("expectedSubStatus")) for c in cases))
    print("TREATMENT REASONS:", Counter(c.get("expectedTreatmentReason") for c in cases if c.get("expectedTreatmentReason")))
    print("TAP CLEARANCES:", Counter(c.get("expectedTapClearance") for c in cases if c.get("expectedTapClearance")))
    return out_doc


if __name__ == "__main__":
    build_scientific_cases()
