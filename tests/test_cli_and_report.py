"""Tests for WaterChain CLI, witness proof-subgraph export, evidence reports,
privacy invariants (zero personal employee PII), and read-only SHA-256 immutability."""

from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from pathlib import Path

from waterchain.relate_runner import DEFAULT_DB_PATH, REPO_ROOT, run_cypher
from waterchain.verdict import trace_system
from waterchain.witness import export_witness_rl


def _sha256(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def test_readonly_immutability_and_no_pii():
    """Verify read queries never mutate waterchain_us.rl SHA-256 and zero PII fields exist."""
    before = _sha256(DEFAULT_DB_PATH)

    # Check property keys on WaterSystem have zero personal PII columns
    r_keys = run_cypher("MATCH (w:WaterSystem) WITH keys(w) AS ks UNWIND ks AS k RETURN DISTINCT k", db_path=DEFAULT_DB_PATH)
    prop_keys = {r["k"].lower() for r in r_keys.rows}
    for forbidden in ("admin_name", "adminname", "email", "email_addr", "org_name", "orgname"):
        assert forbidden not in prop_keys, f"Privacy violation: found forbidden property '{forbidden}'"

    # Run a full trace
    tr = trace_system("TX1050002")
    assert tr["target"]["id"] == "TX1050002"

    after = _sha256(DEFAULT_DB_PATH)
    assert before == after, "Opening waterchain_us.rl with --read-only must never mutate SHA-256!"


def test_witness_subgraph_reproduces_exact_verdict(tmp_path: Path):
    """Export minimal proof-subgraph .rl for Kyle TX and prove transactional deletion-minimality."""
    proof_rl = tmp_path / "kyle_proof.rl"
    summary = export_witness_rl("TX1050002", proof_rl, db_path=DEFAULT_DB_PATH)
    assert proof_rl.exists()
    assert summary["systemsIncluded"] <= 10
    assert proof_rl.stat().st_size < 1_000_000  # tiny portable proof file

    # Verify transactional deletion-minimality certification (requires in-process relate-db;
    # falls back honestly to verifiedDeletionMinimal=False when only CLI binary is present).
    from waterchain.relate_runner import close_cached_connections, has_inprocess_relate
    m = summary["minimality"]
    if has_inprocess_relate():
        assert m["verifiedDeletionMinimal"] is True
        assert m["requiredSupplyEdges"] == m["totalSupplyEdges"] == 2  # San Marcos -> GBRA -> Kyle
        assert m["prunedNonEssentialEdges"] >= 1  # non-violating upstream TX0280027 pruned!
        assert "Verified deletion-minimal: 2 of 2 supply edges are required" in m["minimalitySummary"]
    else:
        assert m["verifiedDeletionMinimal"] is False
    assert m["cliReadOnlyVerified"] is True

    full_trace = trace_system("TX1050002", db_path=DEFAULT_DB_PATH)
    proof_trace = trace_system("TX1050002", db_path=proof_rl)

    assert proof_trace["verdict"]["tier"] == full_trace["verdict"]["tier"]
    assert proof_trace["verdict"]["subStatus"] == full_trace["verdict"]["subStatus"]
    assert len(proof_trace["filterGuidance"]) == len(full_trace["filterGuidance"])
    close_cached_connections(proof_rl)


def test_cli_trace_blindspots_outage_and_report(tmp_path: Path):
    """End-to-end subprocess checks of the `waterchain` CLI commands."""
    # 1. trace --mode json
    p1 = subprocess.run(
        [sys.executable, "-m", "waterchain.cli", "trace", "78640", "--mode", "json"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    data1 = json.loads(p1.stdout)
    assert data1["target"]["id"] == "TX1050002"
    assert data1["verdict"]["tier"] == "UPSTREAM_UNTREATED"

    # 2. blindspots --mode toon
    p2 = subprocess.run(
        [sys.executable, "-m", "waterchain.cli", "blindspots", "--limit", "5", "--mode", "toon"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    assert "MI0002838" in p2.stdout

    # 3. outage --mode json
    p3 = subprocess.run(
        [sys.executable, "-m", "waterchain.cli", "outage", "MI0002838", "--mode", "json"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    out3 = json.loads(p3.stdout)
    assert out3["spofTowns"] >= 100
    assert out3["spofPopulation"] > 3_000_000

    # 4. report .md and .html with official EPA links & SHA-256
    md_out = tmp_path / "kyle_receipt.md"
    html_out = tmp_path / "kyle_receipt.html"
    subprocess.run(
        [sys.executable, "-m", "waterchain.cli", "report", "TX1050002", "--out", str(md_out)],
        cwd=REPO_ROOT,
        check=True,
    )
    subprocess.run(
        [sys.executable, "-m", "waterchain.cli", "report", "TX1050002", "--out", str(html_out)],
        cwd=REPO_ROOT,
        check=True,
    )
    md_text = md_out.read_text(encoding="utf-8")
    assert "https://echo.epa.gov/detailed-facility-report?fid=TX1050002" in md_text
    assert "https://data.epa.gov/efservice/VIOLATION/PWSID/TX1050001/JSON" in md_text
    assert "4d92d5f46b423742d5fd608257dc63ef666a832d9211199c28434cd8f41dccb0" in md_text
    assert "WaterChain Evidence Report" in html_out.read_text(encoding="utf-8")


def test_bitemporal_cleanup_update_append_on_witness_copy(tmp_path: Path):
    """Verify transactional (:CleanupUpdate) append preserves history without touching data/waterchain_us.rl."""
    from waterchain.sync_epa import append_cleanup_update

    proof_rl = tmp_path / "sync_test.rl"
    export_witness_rl("TX1050002", proof_rl, db_path=DEFAULT_DB_PATH)
    live_mock = {
        "pwsid": "TX1050001",
        "sourceUrl": "https://data.epa.gov/efservice/VIOLATION/PWSID/TX1050001/JSON",
        "fetchedAtUtc": "2026-12-01T17:00:00Z",
        "totalViolationsReturned": 6,
        "recentHealthBasedCount": 1,
        "openHealthBasedCount": 0,
    }
    rec = append_cleanup_update("TX1050001", live_mock, db_path=proof_rl)
    assert rec["pwsid"] == "TX1050001"
    # Verify live sync record surfaces directly inside downstream Kyle TX verdict!
    tr_kyle = trace_system("TX1050002", db_path=proof_rl)
    assert tr_kyle["verdict"]["latestSyncUpdate"] is not None
    assert tr_kyle["verdict"]["latestSyncUpdate"]["sourceUrl"] == live_mock["sourceUrl"]
    assert any("Live EPA sync attached" in c for c in tr_kyle["verdict"]["caveats"])
    from waterchain.relate_runner import close_cached_connections
    close_cached_connections(proof_rl)

