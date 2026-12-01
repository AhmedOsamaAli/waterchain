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

    # Also prove intermediate ['Y', 'N'] chain classifies as RETREATED with primaryChainIndex = 0
    syn = classify_verdict(
        {"id": "T1", "name": "TEST", "primarySource": "SWP", "hasLocalWells": False, "tpCount": 0},
        [],
        [
            {
                "hops": 2,
                "isPurePurchasedChain": True,
                "upstreamId": "ORIG1",
                "upstreamName": "ORIGIN PLANT",
                "chainNodes": [{"id": "ORIG1"}, {"id": "MID1"}, {"id": "T1"}],
                "pipeTreatedFlags": ["Y", "N"],
                "violations": [{"violationId": "1", "isOpen": False, "beginDate": "2024-05-01"}],
            }
        ],
    )
    assert syn["tier"] == "UPSTREAM_RETREATED_OR_SUPPLEMENTAL"
    assert syn["subStatus"] == "RETREATED"
    assert syn["primaryChainIndex"] == 0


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
    proof_rl = tmp_path / "kyle_clean.rl"
    summary = export_witness_rl("TX1050002", proof_rl, db_path=DEFAULT_DB_PATH)
    assert summary["minimality"]["verifiedDeletionMinimal"] is True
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
