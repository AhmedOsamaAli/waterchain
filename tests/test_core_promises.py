"""Core-promise correctness tests covering all 8 Python invariants from the deep audit:
1. Live EPA Envirofacts parser (`compliance_status_code`, `rtc_date`, ISO/US/Oracle date formats)
2. 3-cycle node-simple paths (`NJ1431001`, `TX1010013`, `TX1012941`) — zero self-loops, hub never its own SPOF
3. Verdict vs `primaryChainIndex` parity (`IL1650250`, `MO2010780`, `IA0800601`) + intermediate `'Y'` re-treatment
4. Temporal `max()` tap-sample date comparison (historical sample between 2022 and 2025 violations)
5. `04_geospatial_hazard_box` zero-downstream preservation (Chandler AZ bbox)
6. `09_offline_spatial_tile_lookup` Manhattan (`NY7003493`), San Francisco (`CA3810011`), Boston (`8` unique IDs),
   and nationwide zero cross-state corporate-mailing teleports
7. `witness.py` zero orphaned nodes + real CLI verdict verification + honest `verifiedDeletionMinimal=False` without `relate-db`
8. `report.py` `DIRECT_VIOLATION` inclusion + full HTML parity & strict HTML escaping
"""

from __future__ import annotations

import math
from pathlib import Path

import pytest

from waterchain.relate_runner import DEFAULT_DB_PATH, REPO_ROOT, close_cached_connections, run_cypher
from waterchain.report import render_html_report, render_markdown_report
from waterchain.sync_epa import parse_envirofacts_violations, parse_epa_date
from waterchain.verdict import annotate_tap_samples_temporally, classify_verdict, trace_system
from waterchain.witness import export_witness_rl, verify_and_minimize_witness


def _tile_keys(lat: float, lon: float) -> list[str]:
    lb, ob = math.floor(lat / 0.25), math.floor(lon / 0.25)
    return [f"{lb + dl}:{ob + do}" for dl in (-1, 0, 1) for do in (-1, 0, 1)]


def test_sync_epa_envirofacts_real_format_parser():
    """Verify live Envirofacts JSON keys (compliance_status_code, rtc_date) and all date formats."""
    assert parse_epa_date("2025-03-14 00:00:00").year == 2025
    assert parse_epa_date("10/17/2024").strftime("%Y-%m-%d") == "2024-10-17"
    assert parse_epa_date("17-OCT-24").strftime("%Y-%m-%d") == "2024-10-17"
    assert parse_epa_date("01-JAN-21").year == 2021

    sample_rows = [
        # Open health-based violation (real Envirofacts format: compliance_status_code='O', rtc_date=None)
        {
            "PWSID": "CA3410704",
            "VIOLATION_ID": "9901",
            "IS_HEALTH_BASED_IND": "Y",
            "COMPL_PER_BEGIN_DATE": "2024-10-17 00:00:00",
            "COMPLIANCE_STATUS_CODE": "O",
            "RTC_DATE": None,
            "CONTAMINANT_CODE": "5200",
        },
        # Unaddressed open violation with DD-MON-YY date
        {
            "PWSID": "CA3410704",
            "VIOLATION_ID": "9902",
            "IS_HEALTH_BASED_IND": "Y",
            "COMPL_PER_BEGIN_DATE": "15-FEB-25",
            "COMPLIANCE_STATUS_CODE": "U",
            "RTC_DATE": "",
            "CONTAMINANT_CODE": "2950",
        },
        # Resolved violation with RTC_DATE
        {
            "PWSID": "CA3410704",
            "VIOLATION_ID": "9903",
            "IS_HEALTH_BASED_IND": "Y",
            "COMPL_PER_BEGIN_DATE": "04/01/2023",
            "COMPLIANCE_STATUS_CODE": "R",
            "RTC_DATE": "2023-09-12",
            "CONTAMINANT_CODE": "2950",
        },
        # Pre-2022 historical violation (must be excluded!)
        {
            "PWSID": "CA3410704",
            "VIOLATION_ID": "9904",
            "IS_HEALTH_BASED_IND": "Y",
            "COMPL_PER_BEGIN_DATE": "15-MAR-19",
            "COMPLIANCE_STATUS_CODE": "O",
            "RTC_DATE": None,
            "CONTAMINANT_CODE": "5000",
        },
        # Non-health-based monitoring violation (must be excluded!)
        {
            "PWSID": "CA3410704",
            "VIOLATION_ID": "9905",
            "IS_HEALTH_BASED_IND": "N",
            "COMPL_PER_BEGIN_DATE": "2025-01-01",
            "COMPLIANCE_STATUS_CODE": "O",
            "RTC_DATE": None,
            "CONTAMINANT_CODE": "3100",
        },
    ]

    parsed = parse_envirofacts_violations(sample_rows, "CA3410704", "https://data.epa.gov/mock")
    assert parsed["totalViolationsReturned"] == 5
    assert parsed["recentHealthBasedCount"] == 3
    assert parsed["openHealthBasedCount"] == 2
    assert {x["violationId"] for x in parsed["sampleRecent"] if x["isOpen"]} == {"9901", "9902"}


@pytest.mark.parametrize("pwsid", ["NJ1431001", "TX1010013", "TX1012941"])
def test_3cycle_node_simple_paths_and_no_self_spof(pwsid: str):
    """3-cycle utilities must NEVER emit self-loops in trace_system or mark themselves as their own SPOF."""
    tr = trace_system(pwsid, db_path=DEFAULT_DB_PATH)
    for ch in tr["upstreamChains"]:
        ids = [n["id"] for n in ch["chainNodes"]]
        assert ch["upstreamId"] != pwsid, f"Self-loop upstreamId emitted on {pwsid}: {ids}"
        assert len(ids) == len(set(ids)), f"Non-simple cycle path emitted on {pwsid}: {ids}"

    q3 = (REPO_ROOT / "queries" / "03_outage_spof.cypher").read_text(encoding="utf-8")
    out = run_cypher(q3, db_path=DEFAULT_DB_PATH, params={"wholesalerId": pwsid})
    down_ids = {r["id"] for r in out.rows}
    assert pwsid not in down_ids, f"3-cycle hub {pwsid} must NEVER appear as its own downstream SPOF victim!"


@pytest.mark.parametrize("pwsid", ["IL1650250", "MO2010780", "IA0800601"])
def test_verdict_primary_chain_parity_and_intermediate_y_treatment(pwsid: str):
    """Verdict's primaryChainIndex must always identify the exact chain driving tier/subStatus."""
    tr = trace_system(pwsid, db_path=DEFAULT_DB_PATH)
    v = tr["verdict"]
    idx = v.get("primaryChainIndex")
    if tr["upstreamChains"]:
        assert idx is not None and 0 <= idx < len(tr["upstreamChains"])
        chosen = tr["upstreamChains"][idx]
        if v["tier"] in ("UPSTREAM_UNTREATED", "UNKNOWN", "UPSTREAM_RETREATED_OR_SUPPLEMENTAL"):
            assert chosen["upstreamName"] in v["summary"], (
                f"primaryChainIndex={idx} ({chosen['upstreamName']}) disagrees with verdict summary: {v['summary']}"
            )
            if v["subStatus"] == "OPEN":
                assert any(vl["isOpen"] for vl in chosen["violations"])

    # Also prove intermediate ['Y', 'N'] chain with downstream tpCount=1 (no sdwis.treatment record) classifies as RETREATED
    syn = classify_verdict(
        {"id": "T1", "name": "TEST", "primarySource": "SWP", "hasLocalWells": False, "tpCount": 1},
        [],
        [
            {
                "hops": 2,
                "isPurePurchasedChain": True,
                "upstreamId": "ORIG1",
                "upstreamName": "ORIGIN PLANT",
                "chainNodes": [{"id": "ORIG1", "tpCount": 1}, {"id": "MID1", "tpCount": 1}, {"id": "T1", "tpCount": 0}],
                "pipeTreatedFlags": ["Y", "N"],
                "violations": [{"violationId": "1", "contaminantCode": "2950", "contaminant": "TTHM", "isOpen": False, "beginDate": "2024-05-01"}],
            }
        ],
    )
    assert syn["tier"] == "UPSTREAM_RETREATED_OR_SUPPLEMENTAL"
    assert syn["subStatus"] == "RETREATED"
    assert syn["primaryChainIndex"] == 0


def test_sdwis_treatment_chemistry_catches_false_y_and_resolves_unknowns():
    """Verify our EPA sdwis.treatment chemistry upgrade fixes ALL 4 real reporting traps:
    1. MD0130002 (Howard County MD, 286k): false 'Y' with tpCount=0 -> SELLER_TREATED_FLAG_NO_LOCAL_TP
    2. NY2212214 (Fort Drum NY): UV+Chlorine does NOT target HAA5 -> NON_TARGETED_TREATMENT_ONLY
    3. SC0820002 (BCWSA Sangaree SC, 95k): blank 'U' with tpCount=0 -> BLANK_FLAG_ZERO_LOCAL_TP
    4. TX0840003 (City of Galveston TX, 52k): Polyphosphate targets LCR -> TARGETED_TREATMENT
    """
    hc = trace_system("MD0130002", db_path=DEFAULT_DB_PATH)
    assert hc["verdict"]["tier"] == "UPSTREAM_UNTREATED"
    assert hc["verdict"]["treatmentReason"] == "SELLER_TREATED_FLAG_NO_LOCAL_TP"

    fd = trace_system("NY2212214", db_path=DEFAULT_DB_PATH)
    assert fd["verdict"]["tier"] == "UPSTREAM_UNTREATED"
    assert fd["verdict"]["treatmentReason"] == "NON_TARGETED_TREATMENT_ONLY"
    assert "Ultraviolet Radiation" in fd["verdict"]["summary"] or "Hypochlorination" in fd["verdict"]["summary"]

    sc = trace_system("SC0820002", db_path=DEFAULT_DB_PATH)
    assert sc["verdict"]["tier"] == "UPSTREAM_UNTREATED"
    assert sc["verdict"]["treatmentReason"] == "BLANK_FLAG_ZERO_LOCAL_TP"

    galv = trace_system("TX0840003", db_path=DEFAULT_DB_PATH)
    assert galv["verdict"]["tier"] == "UPSTREAM_RETREATED_OR_SUPPLEMENTAL"
    assert galv["verdict"]["subStatus"] == "TARGETED_TREATMENT"
    assert "Polyphosphate" in galv["verdict"]["summary"]


def test_temporal_max_tap_sample_date():
    """A 2024-12-31 sample with BOTH a 2022 resolved violation AND a 2025 violation MUST be PRE_DATES_VIOLATION."""
    samples = annotate_tap_samples_temporally(
        [{"sampleId": "S-2024", "contaminantCode": "PB90", "samplingEndDate": "2024-12-31", "measure": "0.001", "unit": "mg/L"}],
        [],
        [
            {
                "violations": [
                    {"contaminantCode": "5200", "beginDate": "2022-03-01", "isOpen": False},
                    {"contaminantCode": "5200", "beginDate": "2025-02-15", "isOpen": True},
                ]
            }
        ],
    )
    assert samples[0]["preDatesViolation"] is True
    assert samples[0]["temporalStatus"] == "PRE_DATES_VIOLATION"
    assert "2025-02-15" in samples[0]["temporalNote"]


def test_geospatial_hazard_box_zero_downstream_chandler():
    """Q04 must preserve totalSystemsInBox > 0 even when 0 downstream wholesale pipes exist (Chandler AZ)."""
    q4 = (REPO_ROOT / "queries" / "04_geospatial_hazard_box.cypher").read_text(encoding="utf-8")
    res = run_cypher(
        q4,
        db_path=DEFAULT_DB_PATH,
        params={"minLat": 33.24, "minLon": -111.92, "maxLat": 33.37, "maxLon": -111.75},
    )
    assert len(res.rows) >= 1
    r0 = res.rows[0]
    assert int(r0["totalSystemsInBox"]) > 0
    assert int(r0["totalDownstreamSystems"]) == 0


def test_offline_spatial_tile_nyc_sf_boston_and_zero_cross_state_teleports():
    """Verify Manhattan -> NY7003493, San Francisco -> CA3810011, Boston -> 8 unique IDs, and physical state integrity."""
    q9 = (REPO_ROOT / "queries" / "09_offline_spatial_tile_lookup.cypher").read_text(encoding="utf-8")

    # 1. Manhattan -> NYC (NY7003493, 8.27M pop)
    r_nyc = run_cypher(q9, db_path=DEFAULT_DB_PATH, params={"tileKeys": _tile_keys(40.7128, -74.0060), "lat": 40.7128, "lon": -74.0060})
    assert r_nyc.rows[0]["id"] == "NY7003493", f"Expected Manhattan -> NY7003493, got {r_nyc.rows[:3]}"
    assert r_nyc.rows[0]["insideServedZone"] is True

    # 2. San Francisco -> SFPUC (CA3810011, 848k pop)
    r_sf = run_cypher(q9, db_path=DEFAULT_DB_PATH, params={"tileKeys": _tile_keys(37.7749, -122.4194), "lat": 37.7749, "lon": -122.4194})
    assert r_sf.rows[0]["id"] == "CA3810011", f"Expected San Francisco -> CA3810011, got {r_sf.rows[:3]}"
    assert r_sf.rows[0]["insideServedZone"] is True

    # 3. Boston -> 8 strictly distinct utility IDs (zero duplicates before LIMIT 8!)
    r_bos = run_cypher(q9, db_path=DEFAULT_DB_PATH, params={"tileKeys": _tile_keys(42.3601, -71.0589), "lat": 42.3601, "lon": -71.0589})
    bos_ids = [row["id"] for row in r_bos.rows]
    assert len(bos_ids) == 8 and len(set(bos_ids)) == 8, f"Expected 8 unique Boston utilities, got {bos_ids}"

    # 4. Zero cross-state corporate-mailing state mismatches nationwide for 2-letter state PWSIDs!
    r_mis = run_cypher(
        """
        MATCH (w:WaterSystem)
        WHERE left(w.id, 2) =~ '[A-Z]{2}' AND left(w.id, 2) <> 'NN' AND w.state <> left(w.id, 2)
        RETURN count(w) AS c
        """,
        db_path=DEFAULT_DB_PATH,
    )
    assert r_mis.rows[0]["c"] == 0, f"Found {r_mis.rows[0]['c']} utilities whose w.state != physical PWSID state!"

    # Spot-check previously teleported corporate-mailing utilities stay in physical state
    r_spot = run_cypher(
        "MATCH (w:WaterSystem) WHERE w.id IN ['KS2005107', 'TX0500037'] RETURN w.id AS id, w.state AS state, w.lat AS lat, w.lon AS lon",
        db_path=DEFAULT_DB_PATH,
    )
    by_id = {r["id"]: r for r in r_spot.rows}
    if "KS2005107" in by_id:
        assert by_id["KS2005107"]["state"] == "KS" and 36.5 <= by_id["KS2005107"]["lat"] <= 40.5
    if "TX0500037" in by_id:
        assert by_id["TX0500037"]["state"] == "TX" and 25.5 <= by_id["TX0500037"]["lat"] <= 37.0


def test_witness_zero_orphans_cli_verdict_and_honest_no_inprocess(tmp_path: Path, monkeypatch):
    """Witness store must leave 0 orphaned nodes, verify real CLI verdict, and be honest when relate-db is absent."""
    from waterchain.relate_runner import has_inprocess_relate

    proof_rl = tmp_path / "kyle_clean.rl"
    summary = export_witness_rl("TX1050002", proof_rl, db_path=DEFAULT_DB_PATH)
    if has_inprocess_relate():
        assert summary["minimality"]["verifiedDeletionMinimal"] is True
    else:
        assert summary["minimality"]["verifiedDeletionMinimal"] is False
    assert summary["minimality"]["cliReadOnlyVerified"] is True

    # Confirm ZERO orphaned auxiliary nodes remain after pruning!
    orphan_checks = [
        "MATCH (v:Violation) WHERE NOT EXISTS { (:WaterSystem)-[:HAS_VIOLATION]->(v) } RETURN count(v) AS c",
        "MATCH (ws:WaterSource) WHERE NOT EXISTS { (ws)-[:FEEDS_INTAKE]->(:WaterSystem) } RETURN count(ws) AS c",
        "MATCH (tp:TreatmentPlant) WHERE NOT EXISTS { (:WaterSystem)-[:OPERATES]->(tp) } RETURN count(tp) AS c",
        "MATCH (ts:TapSample) WHERE NOT EXISTS { (:WaterSystem)-[:HAS_TAP_SAMPLE]->(ts) } RETURN count(ts) AS c",
        "MATCH (c:Contaminant) WHERE NOT EXISTS { (:Violation)-[:FOR_CONTAMINANT]->(c) } RETURN count(c) AS c",
        "MATCH (f:FilterStandard) WHERE NOT EXISTS { (:Contaminant)-[:REDUCED_BY]->(f) } RETURN count(f) AS c",
    ]
    for q in orphan_checks:
        assert run_cypher(q, db_path=proof_rl).rows[0]["c"] == 0, f"Orphaned nodes found via: {q}"

    # Simulate missing `relate-db` wheel: must honestly return verifiedDeletionMinimal=False (never 0==0 True!)
    monkeypatch.setattr("waterchain.witness.has_inprocess_relate", lambda: False)
    res_no_inproc = verify_and_minimize_witness(proof_rl, "TX1050002")
    assert res_no_inproc["verifiedDeletionMinimal"] is False
    assert res_no_inproc["totalSupplyEdges"] == 2
    assert res_no_inproc["cliReadOnlyVerified"] is True
    assert res_no_inproc["verdictPreserved"] == "UPSTREAM_UNTREATED/RESOLVED"
    close_cached_connections(proof_rl)


def test_full_state_name_search_north_carolina():
    """Full US state names (e.g. 'North Carolina') must resolve to top state utilities instead of empty results."""
    from waterchain.verdict import resolve_system_id

    hits = resolve_system_id("North Carolina", db_path=DEFAULT_DB_PATH)
    assert len(hits) >= 10
    assert hits[0]["state"] == "NC"
    assert hits[0]["id"] == "NC0160010"  # Charlotte Water (~1.2M)


def test_direct_violation_in_reports_and_html_escaping():
    """Both Markdown and HTML reports must render DIRECT_VIOLATION details, caveats, tap samples, filters, and escape XSS."""
    # Find a real DIRECT_VIOLATION utility (e.g. City of San Marcos TX1050001)
    tr = trace_system("TX1050001", db_path=DEFAULT_DB_PATH)
    assert tr["verdict"]["tier"] == "DIRECT_VIOLATION"
    assert len(tr["directViolations"]) >= 1

    # Inject an XSS test string into a copy of target name to verify strict HTML escaping
    tr_copy = dict(tr)
    tr_copy["target"] = dict(tr["target"], name='SAN MARCOS & <script>alert("xss")</script>')

    md = render_markdown_report(tr_copy)
    html_doc = render_html_report(tr_copy)

    first_vid = tr["directViolations"][0]["violationId"]
    assert first_vid in md
    assert first_vid in html_doc
    assert "Direct Local EPA Health Violations" in html_doc
    assert "<script>alert" not in html_doc, "Unescaped script tag found in HTML report!"
    assert "&lt;script&gt;" in html_doc
    if tr.get("filterGuidance"):
        assert "Contaminant-Specific NSF/ANSI Filter Guidance" in html_doc


def test_major_us_cities_rank_first_in_cli_search():
    """Search accuracy promise: major US cities always resolve to their real primary municipal utility."""
    from waterchain.verdict import resolve_system_id

    expected = {
        "New York": "NY7003493",
        "San Francisco": "CA3810011",
        "Miami": "FL4130871",
        "Denver": "CO0116001",
        "Honolulu": "HI0000331",
        "Anchorage": "AK2210906",
        "Seattle": "WA5377050",
        "78640": "TX1050002",
    }
    for q, want_id in expected.items():
        hits = resolve_system_id(q)
        assert hits, f"Expected hits for '{q}'"
        assert hits[0]["id"] == want_id, f"For '{q}' expected #1={want_id}, got {hits[0]['id']} ({hits[0]['name']}, pop={hits[0]['pop']})"


def test_sync_epa_rejects_invalid_pwsid_path_injection():
    """Security: live EPA Envirofacts sync rejects malformed/path-traversal PWSID inputs."""
    from waterchain.sync_epa import fetch_live_epa_violations

    for bad in ("../etc/passwd", "TX1050001?foo=bar", "TX 105", "", "DROP TABLE"):
        with pytest.raises(ValueError, match="Invalid US EPA PWSID"):
            fetch_live_epa_violations(bad)


def test_zero_assumption_ucmr5_pfas_emergency_backups_and_site_visits():
    """Zero-assumption federal enrichment: 6,789 sdwis.treatment, 3,070 EMERGENCY_BACKUP, 4,262 Site Visits, 7,289 UCMR 5 PFAS."""
    # 1. Johns Hopkins Bayview (MD1300008) resolved from UPSTREAM_TREATMENT_UNKNOWN via live sdwis.treatment Chloramines
    tr_jh = trace_system("MD1300008", db_path=DEFAULT_DB_PATH)
    assert tr_jh["verdict"]["tier"] == "UPSTREAM_UNTREATED"
    assert tr_jh["verdict"]["treatmentReason"] == "BLANK_FLAG_NON_TARGETED_TP"

    # 2. Randolph County AL (AL0001537) resolved from PARTIAL_PIPE_TREATMENT (0 local plants & 0 sdwis.treatment rows)
    tr_al = trace_system("AL0001537", db_path=DEFAULT_DB_PATH)
    assert tr_al["verdict"]["tier"] == "UPSTREAM_UNTREATED"
    assert tr_al["verdict"]["treatmentReason"] == "SELLER_TREATED_FLAG_NO_LOCAL_TP"

    # 3. Local EPA UCMR 5 PFAS detection above EPA 2024 4.0 ppt MCL (Miami-Dade FL4130871 & Sacramento CA3410010)
    tr_mia = trace_system("FL4130871", db_path=DEFAULT_DB_PATH)
    assert tr_mia["target"]["pfasTested"] is True
    assert tr_mia["target"]["pfasAbove2024Mcl"] is True
    assert "PFOS" in tr_mia["target"]["pfasSummary"]

    # 4. Upstream EPA UCMR 5 PFAS Blind Spot on untested purchased town (College Park GA1210002)
    tr_cp = trace_system("GA1210002", db_path=DEFAULT_DB_PATH)
    assert tr_cp["target"]["pfasTested"] is False
    assert any("Upstream EPA UCMR 5 PFAS blind spot" in c for c in tr_cp["verdict"]["caveats"])

    # 5. Official EPA EMERGENCY_BACKUP (E/S/I) interties + Sanitary Survey Significant Deficiencies populated in .rl
    counts = run_cypher(
        """
        MATCH ()-[eb:EMERGENCY_BACKUP]->()
        WITH count(eb) AS emergEdges
        MATCH (w:WaterSystem)
        RETURN emergEdges,
               sum(CASE WHEN w.sigDeficiencyCount > 0 THEN 1 ELSE 0 END) AS sigDefSystems,
               sum(CASE WHEN w.pfasAbove2024Mcl = true THEN 1 ELSE 0 END) AS pfasAboveSystems
        """,
        db_path=DEFAULT_DB_PATH,
    ).rows[0]
    assert counts["emergEdges"] >= 3000
    assert counts["sigDefSystems"] >= 4000
    assert counts["pfasAboveSystems"] >= 1400


def test_status_aware_recommendations_and_puget_sound_ground_truth():
    """Verify OPEN vs RESOLVED contaminant-specific guidance across all families + Kirkland/Bellevue/Redmond WA."""
    from waterchain.recommendations import build_action_plan

    base_target = {"id": "XX0000001", "name": "TEST UTILITY", "pfasTested": True, "pfasAbove2024Mcl": False, "pfasSummary": ""}

    # 1. Microbial OPEN vs RESOLVED must NOT give generic identical boil advice!
    micro_open = build_action_plan(
        base_target,
        {"tier": "DIRECT_VIOLATION", "subStatus": "OPEN", "primaryChainIndex": None},
        [{"contaminantCode": "8000", "contaminant": "Revised Total Coliform Rule", "isOpen": True, "rtcDate": "", "hasSox": False}],
        [],
        [],
    )
    micro_res = build_action_plan(
        base_target,
        {"tier": "DIRECT_VIOLATION", "subStatus": "RESOLVED", "primaryChainIndex": None},
        [{"contaminantCode": "8000", "contaminant": "Revised Total Coliform Rule", "isOpen": False, "rtcDate": "2024-06-30", "hasSox": True}],
        [],
        [],
    )
    assert micro_open["urgency"] == "urgent" and micro_open["showViolationFilters"] is True
    assert "Boil-Water Advisory" in micro_open["headline"]
    assert micro_res["urgency"] == "advisory" and micro_res["showViolationFilters"] is False
    assert "Boiling Not Needed" in micro_res["headline"] and "2024-06-30" in micro_res["steps"][0]

    # 2. Nitrate OPEN must carry explicit Infant Formula & NEVER boil warning!
    nitrate_open = build_action_plan(
        base_target,
        {"tier": "DIRECT_VIOLATION", "subStatus": "OPEN", "primaryChainIndex": None},
        [{"contaminantCode": "1040", "contaminant": "Nitrate", "isOpen": True, "rtcDate": "", "hasSox": False}],
        [],
        [],
    )
    assert nitrate_open["contaminantGroup"] == "NITRATE" and nitrate_open["urgency"] == "urgent"
    assert "Infant Formula" in nitrate_open["headline"] and "NEVER boil" in " ".join(nitrate_open["steps"])

    # 3. Asbestos & Disinfectants map to dedicated groups (zero generic fallback across all 36 DB contaminants!)
    asb = build_action_plan(
        base_target,
        {"tier": "DIRECT_VIOLATION", "subStatus": "OPEN", "primaryChainIndex": None},
        [{"contaminantCode": "1094", "contaminant": "Asbestos", "isOpen": True, "rtcDate": "", "hasSox": False}],
        [],
        [],
    )
    assert asb["contaminantGroup"] == "ASBESTOS" and "Asbestos" in asb["headline"]
    chl = build_action_plan(
        base_target,
        {"tier": "DIRECT_VIOLATION", "subStatus": "OPEN", "primaryChainIndex": None},
        [{"contaminantCode": "1006", "contaminant": "Chloramine", "isOpen": True, "rtcDate": "", "hasSox": False}],
        [],
        [],
    )
    assert chl["contaminantGroup"] == "DISINFECTANT" and "Catalytic Carbon" in chl["headline"]

    # 4. CLEAN SDWA + PFAS > 2024 MCL (Miami-Dade FL4130871 & Redmond WA5371650) triggers PFAS filters, NEVER "No extra filter"!
    tr_redmond = trace_system("WA5371650", db_path=DEFAULT_DB_PATH)
    assert tr_redmond["actionPlan"]["showPfasFilters"] is True
    assert tr_redmond["actionPlan"]["contaminantGroup"] == "PFAS"

    # 5. Puget Sound real-world verification: Kirkland WA & Bellevue WA BOTH trace to Seattle Public Utilities (Cedar & Tolt Rivers)!
    for pid in ("WA5342250", "WA5305575"):
        tr = trace_system(pid, db_path=DEFAULT_DB_PATH)
        pidx = tr["verdict"]["primaryChainIndex"]
        assert pidx is not None
        assert tr["upstreamChains"][pidx]["upstreamId"] == "WA5377050", f"{pid} did not select Seattle Public Utilities as primary origin!"
        orig_intakes = tr["upstreamChains"][pidx]["chainNodes"][0].get("intakeNames") or ""
        assert "CEDAR RIVER" in orig_intakes.upper() and "TOLT RIVER" in orig_intakes.upper()


def test_multi_contaminant_chain_chemistry_catches_uncovered_class():
    """Verify downstream chemistry is checked against EVERY upstream violation class (not just viols[0])."""
    from waterchain.verdict import assess_downstream_treatment

    # Real US school (090400049 Dishchii Bikoh Community School): upstream has Groundwater Rule (microbial)
    # AND OPEN Lead & Copper Rule Revisions (lead_copper). Downstream disinfection covers microbial ONLY —
    # must NEVER be falsely marked TARGETED_TREATMENT!
    tr = trace_system("090400049", db_path=DEFAULT_DB_PATH)
    assert tr["verdict"]["tier"] == "UPSTREAM_UNTREATED"
    assert tr["verdict"]["subStatus"] == "OPEN"
    assert tr["verdict"]["treatmentReason"] in ("NON_TARGETED_TREATMENT_ONLY", "BLANK_FLAG_NON_TARGETED_TP")

    # Unit check: Chlorine disinfection covers microbial viol[0] but misses TTHM viol[1] -> targetsPrimary=False
    ch = {
        "chainNodes": [
            {"id": "SRC", "tpCount": 1, "treatmentObjectives": "", "treatmentProcessCodes": "", "treatmentProcesses": ""},
            {"id": "DST", "tpCount": 1, "treatmentObjectives": "D", "treatmentProcessCodes": "420", "treatmentProcesses": "Hypochlorination, Post"},
        ]
    }
    viols = [
        {"violationId": "1", "contaminantCode": "0200", "contaminant": "Surface Water Treatment Rule", "isOpen": False, "beginDate": "2025-06-01"},
        {"violationId": "2", "contaminantCode": "2950", "contaminant": "TTHM", "isOpen": True, "beginDate": "2025-05-01"},
    ]
    res = assess_downstream_treatment({"tpCount": 1}, ch, viols)
    assert res["targetsPrimary"] is False
    assert res["uncoveredHasOpen"] is True
    assert res["uncoveredViolation"]["contaminantCode"] == "2950"


def test_readonly_cypher_sanitizer_allows_literals_and_blocks_writes():
    """Comment/literal-aware Cypher read-only validator allows quoted words & fulltext CALL, blocks mutations."""
    from mcp_server.server import validate_readonly_cypher

    # Safe queries that contain write-looking words inside string literals, comments, or backtick aliases must PASS
    validate_readonly_cypher("MATCH (w:WaterSystem) WHERE w.name CONTAINS 'SET' RETURN count(w)")
    validate_readonly_cypher("// create summary\nMATCH (w:WaterSystem) RETURN w.id LIMIT 5")
    validate_readonly_cypher("RETURN 1 AS `call`")
    validate_readonly_cypher("CALL { RETURN 1 AS x } RETURN x")
    validate_readonly_cypher("MATCH (w:WaterSystem) RETURN count(w);")
    validate_readonly_cypher("CALL db.index.fulltext.queryNodes('ws_search', 'Kyle') YIELD node RETURN node.id")

    # Verify _split_cypher_statements never splits on semicolons inside inline // comments
    from waterchain.relate_runner import _split_cypher_statements
    assert _split_cypher_statements("RETURN 1 // ; SHOW PROCEDURES YIELD name RETURN name") == ["RETURN 1"]

    # Mutating statements, Unicode escapes, multiline backslash-newline desync, multi-statement semicolons & disallowed CALLs must FAIL
    for bad in (
        "CREATE (:WaterSystem {id: 'EVIL'})",
        "INSERT (:WaterSystem {id: 'EVIL'})",
        "MATCH (w:WaterSystem)\nDELETE w",
        "ALTER TABLE WaterSystem DROP COLUMN id",
        "LOAD CSV FROM 'file:///etc/passwd' AS row RETURN row",
        r"\u004cOAD CSV FROM 'file:///etc/passwd' AS row RETURN row",
        r"MATCH (w:WaterSystem) \u0053ET w.name = 'PWNED'",
        r"MATCH (w) \u0044ETACH \u0044ELETE w",
        "WITH ' // \\\n' AS x CREATE (n:Pwned {id: 'HACK'}) RETURN n.id // '",
        "RETURN 1; SHOW PROCEDURES YIELD name RETURN name",
        "// x\rCALL dbms.listConfig() YIELD name RETURN name",
        "// x\u2028SHOW PROCEDURES YIELD name RETURN name",
        "WITH 1 AS `//` CREATE (:Evil {id: 'HACKED'}) RETURN 1",
        "WITH 1 AS `/*` CREATE (:Evil {id: 'HACKED'}) RETURN 1 AS `*/`",
        "WITH 1 AS `'` CREATE (:Evil {id: 'HACKED'}) RETURN 1 AS `'`",
        "WITH 1 AS `//` CALL db.labels() YIELD label RETURN label",
        "WITH 1 AS `//` SHOW INDEXES YIELD name RETURN name",
        "CALL dbms.components() YIELD name RETURN name",
        "CALL `dbms`.`components`() YIELD name RETURN name",
        "CALL `apoc`.`create`.`addLabels`(w, ['Hacked'])",
        "CALL apoc.export.json.all('x.json', {})",
        "FOREACH (x IN [1] | MERGE (:Evil))",
    ):
        with pytest.raises(ValueError):
            validate_readonly_cypher(bad)


def test_sync_epa_http_hardening_and_size_cap(monkeypatch):
    """fetch_live_epa_violations caps response bytes and turns HTTP 429 into clean RuntimeError."""
    import io
    import urllib.error
    import urllib.request
    from waterchain.sync_epa import MAX_ENVIROFACTS_BYTES, fetch_live_epa_violations

    class _TooBigResp:
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def read(self, n=-1): return b"x" * (MAX_ENVIROFACTS_BYTES + 1)

    monkeypatch.setattr(urllib.request, "urlopen", lambda req, timeout=20: _TooBigResp())
    with pytest.raises(RuntimeError, match="safety limit"):
        fetch_live_epa_violations("TX1050001")

    def _raise_429(req, timeout=20):
        raise urllib.error.HTTPError(req.full_url, 429, "Too Many Requests", {}, io.BytesIO(b""))

    monkeypatch.setattr(urllib.request, "urlopen", _raise_429)
    with pytest.raises(RuntimeError, match="rate-limited"):
        fetch_live_epa_violations("TX1050001")


def test_manifest_doc_drift_gate():
    """Prevent refresh-epa.yml updates from silently drifting README/ARCHITECTURE/SOURCES numbers."""
    import json
    import os

    if os.environ.get("WATERCHAIN_ALLOW_UPSTREAM_DRIFT") == "1":
        pytest.skip("Skipped during automated upstream EPA refresh job before doc sync")

    manifest = json.loads((REPO_ROOT / "data" / "manifest.json").read_text(encoding="utf-8"))
    nodes = f"{manifest['relateImportReport']['nodes']:,}"
    rels = f"{manifest['relateImportReport']['relationships']:,}"
    tprocs = str(manifest["counts"]["treatmentProcesses"])
    htps = f"{manifest['counts']['hasTreatmentProcessEdges']:,}"
    treat_sha = manifest["sourceHashes"]["epa_sdwis_treatments.json"]

    readme = (REPO_ROOT / "README.md").read_text(encoding="utf-8")
    arch = (REPO_ROOT / "docs" / "ARCHITECTURE.md").read_text(encoding="utf-8")
    sources = (REPO_ROOT / "docs" / "SOURCES.md").read_text(encoding="utf-8")

    assert nodes in readme and rels in readme, f"README drifted from manifest ({nodes} nodes, {rels} rels)"
    assert tprocs in readme and htps in readme, f"README drifted on TreatmentProcess ({tprocs} / {htps})"
    assert nodes in arch and rels in arch, f"ARCHITECTURE.md drifted from manifest ({nodes} / {rels})"
    assert tprocs in arch and htps in arch, f"ARCHITECTURE.md drifted on TreatmentProcess ({tprocs} / {htps})"
    assert treat_sha in sources, f"SOURCES.md drifted on epa_sdwis_treatments.json SHA-256 ({treat_sha})"


def test_web_data_artifacts_and_workflows_integrity():
    """Verify state-sharded web bundles, pre-gzipped assets, manifest header, and GitHub Actions workflows stay in sync."""
    import gzip
    import json
    import struct
    import yaml

    manifest = json.loads((REPO_ROOT / "data" / "manifest.json").read_text(encoding="utf-8"))
    expected_systems = manifest["counts"]["waterSystems"]
    assert manifest.get("epaLastModified"), "data/manifest.json missing epaLastModified for daily smart-skip"

    data_dir = REPO_ROOT / "web" / "public" / "data"
    assert not (data_dir / "waterchain-fast.json").exists(), "Legacy unused waterchain-fast.json should be removed"
    assert not (data_dir / "instant-snapshots.json").exists(), "Uncompressed instant-snapshots.json should be replaced by .json.gz"

    catalog = json.loads(gzip.decompress((data_dir / "catalog.json.gz").read_bytes()).decode("utf-8"))
    assert catalog["totalSystems"] == expected_systems
    assert "NC" in catalog["stateBBoxes"] and "MI" in catalog["stateBBoxes"]

    search_idx = json.loads(gzip.decompress((data_dir / "search-index.json.gz").read_bytes()).decode("utf-8"))
    assert search_idx["n"] == expected_systems
    assert len(search_idx["rows"]) == expected_systems
    assert any(r[3] == "NC" for r in search_idx["rows"]), "North Carolina missing from search-index.json.gz"

    snaps = json.loads(gzip.decompress((data_dir / "instant-snapshots.json.gz").read_bytes()).decode("utf-8"))
    assert set(snaps["traces"].keys()) >= {"TX1050002", "MD0130002", "CA3410010", "FL4130871", "TX0840003"}
    assert set(snaps["outages"].keys()) >= {"MI0002838", "CA1910087", "IL0316000"}
    assert len(snaps["blindspots"]["rows"]) == 25

    dots_hdr = (data_dir / "us-dots.bin").read_bytes()[:8]
    assert dots_hdr[:4] == b"WCD2"
    (dots_count,) = struct.unpack("<I", dots_hdr[4:8])
    assert dots_count == expected_systems

    shards = list((data_dir / "states").glob("*.json.gz"))
    assert len(shards) >= 50, f"Expected >=50 state shards, got {len(shards)}"
    for required_st in ("NC", "MI", "IL", "TX", "CA", "NY", "FL"):
        assert (data_dir / "states" / f"{required_st}.json.gz").exists()

    # Validate all 3 GitHub Actions workflow YAMLs & verify every refresh-epa.yml artifact path exists
    for wf_name in ("ci.yml", "pages.yml", "refresh-epa.yml"):
        wf_path = REPO_ROOT / ".github" / "workflows" / wf_name
        parsed = yaml.safe_load(wf_path.read_text(encoding="utf-8"))
        assert isinstance(parsed, dict) and "jobs" in parsed

    refresh_wf = yaml.safe_load((REPO_ROOT / ".github" / "workflows" / "refresh-epa.yml").read_text(encoding="utf-8"))
    on_block = refresh_wf.get("on") or refresh_wf.get(True)
    assert on_block["schedule"][0]["cron"] == "0 6 * * *", "refresh-epa.yml must run daily at 06:00 UTC"
    assert {"check-upstream", "build-and-verify", "commit-data"}.issubset(refresh_wf["jobs"].keys())
    upload_step = next(
        s for s in refresh_wf["jobs"]["build-and-verify"]["steps"]
        if str(s.get("uses", "")).startswith("actions/upload-artifact")
    )
    for rel_path in upload_step["with"]["path"].splitlines():
        rel_path = rel_path.strip()
        if not rel_path:
            continue
        assert (REPO_ROOT / rel_path).exists(), f"refresh-epa.yml uploads missing path: {rel_path}"


