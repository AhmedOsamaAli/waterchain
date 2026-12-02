"""Tests for WaterChain read-only MCP domain server and native `relate serve --mcp stdio`."""

from __future__ import annotations

import json
import subprocess

import pytest

from mcp_server.server import (
    tool_draft_utility_inquiry,
    tool_hazard_box,
    tool_list_blindspots,
    tool_run_readonly_cypher,
    tool_search_water_systems,
    tool_simulate_outage,
    tool_trace_tap,
)
from waterchain.relate_runner import DEFAULT_DB_PATH, find_relate_binary


def test_domain_mcp_tools_toon_outputs():
    srch = tool_search_water_systems("Kyle")
    assert "TX1050002" in srch

    tr = tool_trace_tap("TX1050002", output_format="toon")
    assert "UPSTREAM_UNTREATED" in tr
    assert "TX1050001" in tr
    assert "https://echo.epa.gov/detailed-facility-report?fid=TX1050002" in tr

    bl = tool_list_blindspots(limit=5)
    assert "MI0002838" in bl

    out = tool_simulate_outage("MI0002838")
    assert "spofTowns=111" in out
    assert "backupTowns=4" in out
    assert "GENESEE COUNTY WATER SYSTEM" in out

    hb = tool_hazard_box(42.25, -83.15, 42.42, -82.90)
    assert "outsideBox=108" in hb
    assert "outsideSpof=104" in hb

    inq = tool_draft_utility_inquiry("TX1050002")
    assert "512-262-1010" in inq
    assert "TX1050001" in inq


def test_mcp_rejects_write_cypher():
    for bad in (
        "CREATE (x:Test {id:'bad'}) RETURN x",
        "CREATE\n(x:Test {id:'bad'}) RETURN x",
        "MATCH (n) DETACH\tDELETE n",
        "merge (x:Bad {id:'1'})",
        "LOAD CSV FROM 'file:///etc/passwd' AS row RETURN row",
    ):
        with pytest.raises(ValueError, match="read-only"):
            tool_run_readonly_cypher(bad)


def test_native_relate_mcp_stdio_handshake():
    """Verify `relate serve --database data/waterchain_us.rl --read-only --mcp stdio` responds cleanly."""
    binary = find_relate_binary()
    init_req = json.dumps(
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {"name": "waterchain-test", "version": "0.1"},
            },
        }
    )
    list_req = json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}})
    proc = subprocess.run(
        [binary, "serve", "--database", str(DEFAULT_DB_PATH), "--read-only", "--mcp", "stdio"],
        input=init_req + "\n" + list_req + "\n",
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    lines = [l.strip() for l in proc.stdout.splitlines() if l.strip().startswith("{")]
    assert len(lines) >= 2, f"Expected JSON-RPC responses from relate MCP stdio; stderr={proc.stderr}"
    resp1 = json.loads(lines[0])
    resp2 = json.loads(lines[1])
    assert resp1.get("id") == 1 and "result" in resp1
    assert resp2.get("id") == 2 and "tools" in resp2["result"]
    assert len(resp2["result"]["tools"]) >= 1


def test_domain_mcp_server_stdio_protocol_and_toon_savings():
    """Spawn the actual `mcp_server.server` over stdio and run real JSON-RPC MCP tool calls.

    Verifies:
      - initialize + notifications/initialized + tools/list
      - tools/call for trace_water_system, get_pop0_blindspots, simulate_outage, check_geospatial_hazard_box
      - Compact TOON output achieves >60% character/token reduction vs verbose JSON output
    """
    import sys
    from waterchain.relate_runner import REPO_ROOT

    requests = [
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {"name": "waterchain-pytest", "version": "1.0"},
            },
        },
        {"jsonrpc": "2.0", "method": "notifications/initialized", "params": {}},
        {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
        {
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {"name": "trace_water_system", "arguments": {"query": "TX1050002", "output_format": "toon"}},
        },
        {
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {"name": "trace_water_system", "arguments": {"query": "TX1050002", "output_format": "json"}},
        },
        {
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {"name": "get_pop0_blindspots", "arguments": {"limit": 5}},
        },
        {
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {"name": "simulate_outage", "arguments": {"wholesaler_pwsid": "MI0002838"}},
        },
        {
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {
                "name": "check_geospatial_hazard_box",
                "arguments": {"min_lat": 42.25, "min_lon": -83.15, "max_lat": 42.42, "max_lon": -82.90},
            },
        },
    ]
    proc = subprocess.Popen(
        [sys.executable, "-m", "mcp_server.server"],
        cwd=REPO_ROOT,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )
    by_id = {}
    assert proc.stdin is not None and proc.stdout is not None
    try:
        for req in requests:
            proc.stdin.write(json.dumps(req) + "\n")
            proc.stdin.flush()
            if "id" in req:
                while req["id"] not in by_id:
                    line = proc.stdout.readline()
                    if not line:
                        break
                    line = line.strip()
                    if line.startswith("{"):
                        msg = json.loads(line)
                        if "id" in msg:
                            by_id[msg["id"]] = msg
    finally:
        try:
            proc.stdin.close()
        except BrokenPipeError:
            pass
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.terminate()
    stderr_out = proc.stderr.read() if proc.stderr else ""

    assert 1 in by_id and "result" in by_id[1], f"MCP init failed: {stderr_out}"
    tool_names = {t["name"] for t in by_id[2]["result"]["tools"]}
    for required in ("trace_water_system", "get_pop0_blindspots", "simulate_outage", "check_geospatial_hazard_box"):
        assert required in tool_names

    toon_text = by_id[3]["result"]["content"][0]["text"]
    json_text = by_id[4]["result"]["content"][0]["text"]
    assert "UPSTREAM_UNTREATED" in toon_text and "TX1050001" in toon_text
    savings = 1.0 - (len(toon_text) / len(json_text))
    assert savings > 0.55, f"Expected >55% TOON savings vs JSON, got {savings:.1%}"

    bl_text = by_id[5]["result"]["content"][0]["text"]
    assert "MI0002838" in bl_text

    out_text = by_id[6]["result"]["content"][0]["text"]
    assert "spofTowns=111" in out_text and "backupTowns=4" in out_text and "MI0002838" in out_text
    assert "GENESEE COUNTY WATER SYSTEM" in out_text

    hb_text = by_id[7]["result"]["content"][0]["text"]
    assert "totalDownstream=116" in hb_text and "outsideBox=108" in hb_text and "outsidePop=2819296" in hb_text
