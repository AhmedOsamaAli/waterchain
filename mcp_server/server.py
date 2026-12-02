"""Read-only WaterChain MCP Server (stdio) wrapping Relate v1.5.0 with compact TOON outputs.

Always opens `data/waterchain_us.rl` strictly with `--read-only`.
Exposes verified domain tools for AI assistants:
  - search_water_systems(query)
  - trace_tap(query, format="toon"|"json"|"markdown")
  - list_blindspots(limit=15)
  - simulate_outage(wholesaler_pwsid)
  - hazard_box_simulation(min_lat, min_lon, max_lat, max_lon)
  - draft_utility_inquiry(pwsid)
  - run_readonly_cypher(cypher, mode="toon"|"json")
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any, Dict, List

from waterchain.cli import format_toon
from waterchain.relate_runner import DEFAULT_DB_PATH, REPO_ROOT, run_cypher
from waterchain.report import render_markdown_report
from waterchain.verdict import resolve_system_id, trace_system

_CYPHER_LEX_RE = re.compile(
    r"(?P<bt>`(?:``|[^`])*`)|(?P<lit>//[^\r\n\x0b\x0c\x1c-\x1e\x85\u2028\u2029]*|/\*[\s\S]*?\*/|'(?:\\[\s\S]|[^'\\])*'|\"(?:\\[\s\S]|[^\"\\])*\")"
)
_WRITE_CYPHER_RE = re.compile(
    r"\b(CREATE|MERGE|DELETE|DETACH|SET|REMOVE|DROP|ALTER|IMPORT|COPY|INSERT|FOREACH|LOAD|USE|SHOW|GRANT|REVOKE|DENY|TERMINATE|STOP)\b",
    re.IGNORECASE,
)
# Token-aware CALL matcher on backtick-preserved stream (skips `CALL {` subqueries & ignores backticked aliases like ``AS `call` ``).
_CALL_TOKEN_RE = re.compile(
    r"`(?:``|[^`])*`|\bCALL\b(?!\s*\{)\s*((?:`(?:``|[^`])+`|[A-Za-z_][A-Za-z0-9_]*)(?:\s*\.\s*(?:`(?:``|[^`])+`|[A-Za-z_][A-Za-z0-9_]*))*)?",
    re.IGNORECASE,
)
_LEFTOVER_DELIM_RE = re.compile(r"['\"`;\\]|/\*")
_ALLOWED_CALL_PROCS = {"db.index.fulltext.querynodes"}


def validate_readonly_cypher(cypher: str) -> None:
    """Single-pass lexer validator: rejects mutating Cypher, Unicode escapes, multiline/backtick smuggling & disallowed CALLs."""
    # Single left-to-right lex: keep backticked identifiers intact while replacing comments & string literals with spaces
    preserved = _CYPHER_LEX_RE.sub(lambda m: m.group("bt") if m.group("bt") is not None else " ", cypher or "")
    # Strip backticked identifiers ONLY for delimiter/escape/write-keyword inspection
    bare = re.sub(r"`(?:``|[^`])*`", " ", preserved).strip()
    if bare.endswith(";"):
        bare = bare[:-1].rstrip()
    # Fail closed on any unclosed/leftover quote, backtick, block-comment opener, inner semicolon, or backslash outside strings
    if _LEFTOVER_DELIM_RE.search(bare):
        raise ValueError("Refused: unclosed quote/comment, semicolon, or escape sequence outside strings is not permitted.")
    if _WRITE_CYPHER_RE.search(bare):
        raise ValueError("Refused: WaterChain MCP server is strictly read-only.")
    # Inspect every bare `CALL` keyword (skipping backticked identifiers like ``RETURN 1 AS `call` `` & `CALL { ... }` subqueries)
    for m in _CALL_TOKEN_RE.finditer(preserved):
        tok = m.group(0)
        if tok.startswith("`"):
            continue
        raw_proc = m.group(1)
        if not raw_proc:
            raise ValueError("Refused: malformed or disallowed procedure CALL in read-only mode.")
        norm_proc = ".".join(
            part.strip().strip("`").replace("``", "`").lower() for part in raw_proc.split(".")
        )
        if norm_proc not in _ALLOWED_CALL_PROCS:
            raise ValueError(f"Refused: procedure CALL '{norm_proc}' is not allowed in read-only mode.")


def tool_search_water_systems(query: str, db_path: Path = DEFAULT_DB_PATH) -> str:
    rows = resolve_system_id(query, db_path=db_path)
    return format_toon(rows, ["id", "name", "state", "city", "zip", "pop", "primarySource", "isSchoolOrDaycare"])


def tool_trace_tap(query: str, output_format: str = "toon", db_path: Path = DEFAULT_DB_PATH) -> str:
    cands = resolve_system_id(query, db_path=db_path)
    if not cands:
        return f"NOT_FOUND | No US water system matched '{query}'."
    trace = trace_system(cands[0]["id"], db_path=db_path)
    if output_format == "json":
        return json.dumps(trace, indent=2)
    if output_format == "markdown":
        return render_markdown_report(trace)

    # Compact TOON output optimized for AI agent context windows
    t = trace["target"]
    v = trace["verdict"]
    lines = [
        f"TARGET | id={t['id']} | name={t['name']} | state={t['state']} | pop={t['pop']} | primarySource={t['primarySource']} | hasLocalWells={t['hasLocalWells']} ({t['localWellCount']}) | tpCount={t['tpCount']}",
        f"VERDICT | tier={v['tier']} | subStatus={v['subStatus']} | reason={v.get('treatmentReason', '')} | label={v['label']}",
        f"SUMMARY | {v['summary']}",
        f"ELAPSED_MS | {trace['elapsedMs']}",
    ]
    if t.get("treatmentProcesses"):
        lines.append(f"LOCAL_EPA_TREATMENT_PROCESSES | {t['treatmentProcesses']} (objectives={t.get('treatmentObjectives', '')})")
    if t.get("pfasAbove2024Mcl") and t.get("pfasSummary"):
        lines.append(f"EPA_UCMR5_PFAS | localAbove2024Mcl=True | {t['pfasSummary']}")
    if int(t.get("sigDeficiencyCount") or 0) > 0:
        lines.append(f"EPA_SANITARY_SURVEY | sigDeficiencies={t['sigDeficiencyCount']} | latest={t.get('sigDeficiencyDate', '')} | areas={t.get('sigDeficiencyAreas', '')}")
    ap = trace.get("actionPlan")
    if ap:
        lines.append(f"ACTION_PLAN | urgency={ap['urgency']} | status={ap['statusTag']} | group={ap['contaminantGroup']} | {ap['headline']}")
        for step in (ap.get("steps") or [])[:3]:
            lines.append(f"  STEP | {step}")
    if v.get("caveats"):
        for c in v["caveats"]:
            lines.append(f"CAVEAT | {c}")
    if trace["directViolations"]:
        dv_rows = [
            {
                "violationId": vl["violationId"],
                "contaminant": vl["contaminant"],
                "category": vl["category"],
                "beginDate": vl["beginDate"],
                "status": vl["status"],
                "rtcDate": vl.get("rtcDate") or "OPEN",
                "isOpen": vl.get("isOpen"),
            }
            for vl in trace["directViolations"][:6]
        ]
        lines.append("DIRECT_VIOLATIONS:")
        lines.append(format_toon(dv_rows))
    if trace["upstreamChains"]:
        chain_rows = []
        for ch in trace["upstreamChains"]:
            v_desc = "; ".join(
                f"{vl['violationId']}:{vl['contaminant']}({vl['status']},begin={vl['beginDate']},rtc={vl['rtcDate'] or 'OPEN'},enf={vl['enfCode']})"
                for vl in ch["violations"][:3]
            ) or "none"
            chain_rows.append(
                {
                    "hops": ch["hops"],
                    "pure": ch["isPurePurchasedChain"],
                    "chainIds": "->".join(n["id"] for n in ch["chainNodes"]),
                    "chainNames": "->".join(n["name"] for n in ch["chainNodes"]),
                    "treated": ",".join(ch["pipeTreatedFlags"]),
                    "violations": v_desc,
                }
            )
        lines.append("CHAINS:")
        lines.append(format_toon(chain_rows))
    if trace["tapSamples"]:
        lines.append("TAP_SAMPLES:")
        lines.append(
            format_toon(
                trace["tapSamples"],
                ["contaminantCode", "measure", "unit", "samplingEndDate", "exceedsActionLevel", "temporalStatus", "sampleId"],
            )
        )
    if trace["filterGuidance"]:
        lines.append("NSF_FILTERS:")
        lines.append(format_toon(trace["filterGuidance"][:6], ["contaminant", "filterName", "works", "note"]))
    lines.append("OFFICIAL_LINKS:")
    for lk in trace["evidenceLinks"]:
        lines.append(f"  {lk['pwsid']} | ECHO={lk['echoDetailedFacilityReport']} | JSON={lk['envirofactsViolationsJson']}")
    return "\n".join(lines)


def tool_list_blindspots(limit: int = 15, db_path: Path = DEFAULT_DB_PATH) -> str:
    q = (REPO_ROOT / "queries" / "02_blindspots_pop0.cypher").read_text(encoding="utf-8")
    res = run_cypher(q, db_path=db_path)
    return f"ELAPSED_MS | {res.elapsed_ms}\n" + format_toon(
        res.rows[: max(1, min(limit, 50))],
        ["wholesalerId", "wholesalerName", "state", "epaListedPop", "violationCount", "openViolationCount", "townsFed", "realResidents"],
    )


def tool_simulate_outage(wholesaler_pwsid: str, db_path: Path = DEFAULT_DB_PATH) -> str:
    q = (REPO_ROOT / "queries" / "03_outage_spof.cypher").read_text(encoding="utf-8")
    res = run_cypher(q, db_path=db_path, params={"wholesalerId": wholesaler_pwsid.strip().upper()})
    rows = res.rows
    spofs = [r for r in rows if r["isSinglePointOfFailure"]]
    backups = [r for r in rows if not r["isSinglePointOfFailure"]]
    head = (
        f"OUTAGE | hub={wholesaler_pwsid.strip().upper()} | elapsed_ms={res.elapsed_ms} | "
        f"totalTowns={len(rows)} | spofTowns={len(spofs)} | spofPop={sum(r['pop'] for r in spofs)} | "
        f"backupTowns={len(backups)} | backupPop={sum(r['pop'] for r in backups)}"
    )
    # Include BOTH top uncovered single-source towns AND backup-covered surviving towns so AI agents see full coverage!
    selected_rows = spofs[:18] + backups[:10]
    fmt_rows = [
        {
            **r,
            "backupNames": "; ".join(b["name"] for b in (r.get("backupSuppliers") or [])[:3]) or "none",
        }
        for r in selected_rows
    ]
    return head + "\n" + format_toon(
        fmt_rows, ["id", "name", "state", "pop", "independentBackupSuppliers", "isSinglePointOfFailure", "backupNames"]
    )


def tool_hazard_box(
    min_lat: float, min_lon: float, max_lat: float, max_lon: float, db_path: Path = DEFAULT_DB_PATH
) -> str:
    q = (REPO_ROOT / "queries" / "04_geospatial_hazard_box.cypher").read_text(encoding="utf-8")
    res = run_cypher(
        q,
        db_path=db_path,
        params={"minLat": min_lat, "minLon": min_lon, "maxLat": max_lat, "maxLon": max_lon},
    )
    r0 = res.rows[0] if res.rows else {}
    town_rows = [r for r in res.rows if r.get("id") is not None]
    total_in_box = int(r0.get("totalSystemsInBox", 0))
    total_down = int(r0.get("totalDownstreamSystems", len(town_rows)))
    total_outside = int(r0.get("totalOutsideDownstreamSystems", 0))
    total_outside_pop = int(r0.get("totalOutsideDownstreamPop", 0))
    total_outside_spof = int(r0.get("totalOutsideSpofSystems", 0))
    total_outside_spof_pop = int(r0.get("totalOutsideSpofPop", 0))
    head = (
        f"HAZARD_BOX | bbox=[{min_lat},{min_lon},{max_lat},{max_lon}] | elapsed_ms={res.elapsed_ms} | "
        f"inBox={total_in_box} | totalDownstream={total_down} | outsideBox={total_outside} | "
        f"outsidePop={total_outside_pop} | outsideSpof={total_outside_spof} | outsideSpofPop={total_outside_spof_pop} | "
        f"note=graph_supply_connectivity_only"
    )
    return head + "\n" + format_toon(
        town_rows[:25], ["id", "name", "state", "pop", "outsideHazardBox", "losesOnlyPermanentSource"]
    )


def tool_draft_utility_inquiry(pwsid: str, db_path: Path = DEFAULT_DB_PATH) -> str:
    trace = trace_system(pwsid, db_path=db_path)
    inq = trace["utilityInquiry"]
    return f"OFFICE_PHONE | {inq['officePhone'] or 'Not listed'}\nSUBJECT | {inq['subject']}\n\n{inq['body']}"


def tool_run_readonly_cypher(cypher: str, mode: str = "toon", db_path: Path = DEFAULT_DB_PATH) -> str:
    validate_readonly_cypher(cypher)
    # Defense-in-depth: strip RELATE_LOAD_CSV_DIR so LOAD CSV can never read host files even in-process.
    os.environ.pop("RELATE_LOAD_CSV_DIR", None)
    res = run_cypher(cypher, db_path=db_path, read_only=True, mode="toon" if mode == "toon" else "json", max_rows=100)
    if mode == "toon":
        return res.raw_output
    return json.dumps({"elapsedMs": res.elapsed_ms, "rows": res.rows}, indent=2)


def run_stdio_server(db_path: Path = DEFAULT_DB_PATH) -> None:
    """Start the MCP stdio server using the official `mcp` runtime (compatible with mcp 1.x and 2.x)."""
    os.environ.pop("RELATE_LOAD_CSV_DIR", None)
    try:
        from mcp.server.fastmcp import FastMCP

        mcp = FastMCP("waterchain-relate")
    except ImportError:
        from mcp.server.mcpserver import MCPServer

        mcp = MCPServer("waterchain-relate")

    @mcp.tool()
    def search_water_systems(query: str) -> str:
        """Full-text search US water systems by ZIP, city, utility name, school, or PWSID."""
        return tool_search_water_systems(query, db_path=db_path)

    @mcp.tool()
    def trace_water_system(query: str, output_format: str = "toon") -> str:
        """Trace multi-hop upstream US drinking-water supply chain and return an honest 4-tier verdict with official EPA links and NSF filter guidance."""
        return tool_trace_tap(query, output_format=output_format, db_path=db_path)

    @mcp.tool()
    def trace_tap(query: str, output_format: str = "toon") -> str:
        """Alias for trace_water_system: trace multi-hop upstream drinking-water supply chain and 4-tier verdict."""
        return tool_trace_tap(query, output_format=output_format, db_path=db_path)

    @mcp.tool()
    def get_pop0_blindspots(limit: int = 15) -> str:
        """Rank US wholesale water authorities listed as EPA pop=0 despite feeding downstream towns and having 2022-2026 health violations."""
        return tool_list_blindspots(limit=limit, db_path=db_path)

    @mcp.tool()
    def list_blindspots(limit: int = 15) -> str:
        """Alias for get_pop0_blindspots: rank EPA pop=0 wholesalers hiding downstream residents."""
        return tool_list_blindspots(limit=limit, db_path=db_path)

    @mcp.tool()
    def simulate_outage(wholesaler_pwsid: str) -> str:
        """Simulate a plant outage at a wholesale hub using true post-outage surviving reachability (graph connectivity only)."""
        return tool_simulate_outage(wholesaler_pwsid, db_path=db_path)

    @mcp.tool()
    def check_geospatial_hazard_box(min_lat: float, min_lon: float, max_lat: float, max_lon: float) -> str:
        """Compute exact uncapped downstream outage impact for water plants inside a geospatial bounding box."""
        return tool_hazard_box(min_lat, min_lon, max_lat, max_lon, db_path=db_path)

    @mcp.tool()
    def hazard_box_simulation(min_lat: float, min_lon: float, max_lat: float, max_lon: float) -> str:
        """Alias for check_geospatial_hazard_box."""
        return tool_hazard_box(min_lat, min_lon, max_lat, max_lon, db_path=db_path)

    @mcp.tool()
    def draft_utility_inquiry(pwsid: str) -> str:
        """Generate a factual, EPA-cited resident inquiry letter and official office phone number for a US water system."""
        return tool_draft_utility_inquiry(pwsid, db_path=db_path)

    @mcp.tool()
    def run_readonly_cypher(cypher: str, mode: str = "toon") -> str:
        """Run a custom read-only Cypher 25 query against data/waterchain_us.rl (returns compact TOON or JSON)."""
        return tool_run_readonly_cypher(cypher, mode=mode, db_path=db_path)

    mcp.run(transport="stdio")


if __name__ == "__main__":
    run_stdio_server()
