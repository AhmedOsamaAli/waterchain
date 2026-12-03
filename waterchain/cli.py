"""WaterChain CLI — Trace US drinking-water wholesale chains on Relate v1.5.0.

Commands:
  waterchain trace <zip|city|pwsid>        Multi-hop upstream supply & 4-tier honest verdict
  waterchain blindspots                    Nationwide EPA pop=0 hidden-population leaderboard
  waterchain outage <pwsid>                Single-point-of-failure outage cascade
  waterchain hazard-box <minLat> <minLon> <maxLat> <maxLon>
                                           Geospatial point.withinBBox regional hazard cascade
  waterchain witness <pwsid> --out FILE    Export minimal verifiable proof-subgraph .rl file
  waterchain report <pwsid> --out FILE     Generate verified Markdown/HTML/JSON evidence report
  waterchain sync --pwsid <id>             Live keyless EPA Envirofacts bitemporal sync
  waterchain serve-mcp                     Launch read-only MCP server (domain or native relate)
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List

from waterchain.relate_runner import DEFAULT_DB_PATH, REPO_ROOT, find_relate_binary, run_cypher
from waterchain.report import render_html_report, render_markdown_report
from waterchain.sync_epa import append_cleanup_update, fetch_live_epa_violations
from waterchain.verdict import resolve_system_id, trace_system
from waterchain.witness import export_witness_rl


def format_toon(rows: List[Dict[str, Any]], columns: List[str] | None = None) -> str:
    """Compact Token-Oriented Object Notation (TOON) table for LLM/MCP consumption."""
    if not rows:
        return "(0 rows)"
    cols = columns or list(rows[0].keys())
    lines = [" | ".join(cols)]
    for r in rows:
        vals = []
        for c in cols:
            v = r.get(c)
            if v is None:
                vals.append("-")
            elif isinstance(v, list):
                vals.append(",".join(str(x) for x in v))
            else:
                vals.append(str(v).replace("\n", " "))
        lines.append(" | ".join(vals))
    return "\n".join(lines)


def cmd_trace(args: argparse.Namespace) -> int:
    db = args.db
    candidates = resolve_system_id(args.query, db_path=db)
    if not candidates:
        print(f"No US water system matched '{args.query}'.", file=sys.stderr)
        return 1

    target_id = candidates[0]["id"]
    trace = trace_system(target_id, db_path=db)

    if args.mode == "json":
        print(json.dumps(trace, indent=2))
        return 0

    if args.mode == "markdown":
        print(render_markdown_report(trace))
        return 0

    if args.mode == "toon":
        t = trace["target"]
        v = trace["verdict"]
        print(f"SYSTEM | {t['id']} | {t['name']} | {t['state']} | pop={t['pop']} | src={t['primarySource']} | wells={t['localWellCount']}")
        print(f"VERDICT | {v['tier']} | {v['subStatus']} | {v['label']}")
        if trace["upstreamChains"]:
            rows = [
                {
                    "hops": c["hops"],
                    "pure": c["isPurePurchasedChain"],
                    "chain": "->".join(n["id"] for n in c["chainNodes"]),
                    "treated": ",".join(c["pipeTreatedFlags"]),
                    "viols": len(c["violations"]),
                    "open": sum(1 for x in c["violations"] if x["isOpen"]),
                }
                for c in trace["upstreamChains"]
            ]
            print(format_toon(rows))
        return 0

    # Human-readable terminal summary
    t = trace["target"]
    v = trace["verdict"]
    print(f"=== {t['name']} ({t['id']}) — {t['city']}, {t['state']} {t['zip']} ===")
    print(f"Population: {t['pop']:,} | Primary Source: {t['primarySource']} | Local Wells: {t['localWellCount']} | Treatment Plants: {t['tpCount']}")
    print(f"Verdict:    [{v['tier']} / {v['subStatus']}] {v['label']}")
    print(f"Summary:    {v['summary']}")
    print(f"Relate:     {trace['elapsedMs']} ms (read-only)")
    if trace["upstreamChains"]:
        print("\nUpstream Permanent Supply Chains:")
        for ch in trace["upstreamChains"]:
            route = " -> ".join(f"{n['name']} ({n['id']}, pop={n['pop']:,})" for n in ch["chainNodes"])
            print(f"  [{ch['hops']} hop(s) | pure={ch['isPurePurchasedChain']} | treated={ch['pipeTreatedFlags']}] {route}")
            for vl in ch["violations"]:
                print(
                    f"     * Viol {vl['violationId']}: {vl['contaminant']} ({vl['category']}) "
                    f"{vl['beginDate']} status={vl['status']} rtc={vl['rtcDate'] or 'NONE'} enf={vl['enfCode'] or 'NONE'}"
                )
    if trace["tapSamples"]:
        print("\nLatest Local Lead/Copper Tap Samples:")
        for ts in trace["tapSamples"]:
            print(f"  * {ts['contaminantCode']}: {ts['measure']} {ts['unit']} (ended {ts['samplingEndDate']}, exceeds={ts['exceedsActionLevel']})")
    if trace["filterGuidance"]:
        print("\nContaminant-Specific NSF/ANSI Filter Guidance:")
        for fg in trace["filterGuidance"][:6]:
            mark = "WORKS" if fg["works"] else "DOES NOT FIX"
            print(f"  * [{mark}] {fg['filterName']}: {fg['note']}")
    print(f"\nOfficial EPA ECHO: {trace['evidenceLinks'][0]['echoDetailedFacilityReport']}")
    return 0


def cmd_blindspots(args: argparse.Namespace) -> int:
    q = (REPO_ROOT / "queries" / "02_blindspots_pop0.cypher").read_text(encoding="utf-8")
    res = run_cypher(q, db_path=args.db)
    rows = res.rows[: args.limit]
    if args.mode == "json":
        print(json.dumps({"elapsedMs": res.elapsed_ms, "rows": rows}, indent=2))
    elif args.mode == "toon":
        print(format_toon(rows, ["wholesalerId", "wholesalerName", "state", "epaListedPop", "violationCount", "townsFed", "realResidents"]))
    else:
        print(f"Top EPA pop=0 Wholesalers With Health Violations ({res.elapsed_ms} ms):")
        for r in rows:
            print(
                f"  {r['wholesalerId']} | {r['wholesalerName']} ({r['state']}) | "
                f"EPA pop=0 -> {r['townsFed']} towns / {r['realResidents']:,} real residents ({r['violationCount']} viols)"
            )
    return 0


def cmd_outage(args: argparse.Namespace) -> int:
    q = (REPO_ROOT / "queries" / "03_outage_spof.cypher").read_text(encoding="utf-8")
    res = run_cypher(q, db_path=args.db, params={"wholesalerId": args.pwsid.strip().upper()})
    rows = res.rows
    spofs = [r for r in rows if r["isSinglePointOfFailure"]]
    backups = [r for r in rows if not r["isSinglePointOfFailure"]]
    payload = {
        "wholesalerId": args.pwsid.strip().upper(),
        "elapsedMs": res.elapsed_ms,
        "totalDownstreamTowns": len(rows),
        "spofTowns": len(spofs),
        "spofPopulation": sum(r["pop"] for r in spofs),
        "backupProtectedTowns": len(backups),
        "backupProtectedPopulation": sum(r["pop"] for r in backups),
        "schoolsAtRisk": sum(1 for r in spofs if r["isSchoolOrDaycare"]),
        "systems": rows,
    }
    if args.mode == "json":
        print(json.dumps(payload, indent=2))
    elif args.mode == "toon":
        print(
            f"OUTAGE | {payload['wholesalerId']} | towns={payload['totalDownstreamTowns']} | "
            f"spof={payload['spofTowns']} ({payload['spofPopulation']:,} pop) | "
            f"backup={payload['backupProtectedTowns']} ({payload['backupProtectedPopulation']:,} pop)"
        )
        print(format_toon(rows[:25], ["id", "name", "state", "pop", "independentBackupSuppliers", "isSinglePointOfFailure"]))
    else:
        print(
            f"Outage Simulation for {payload['wholesalerId']} ({res.elapsed_ms} ms):\n"
            f"  Single-point-of-failure towns: {payload['spofTowns']} ({payload['spofPopulation']:,} residents)\n"
            f"  Backup-protected towns:        {payload['backupProtectedTowns']} ({payload['backupProtectedPopulation']:,} residents)\n"
            f"  Schools/daycares at risk:      {payload['schoolsAtRisk']}"
        )
        for r in rows[:15]:
            tag = "NO BACKUP" if r["isSinglePointOfFailure"] else f"BACKUP ({r['independentBackupSuppliers']})"
            print(f"  - {r['id']} {r['name']} ({r['state']}) pop={r['pop']:,} [{tag}]")
    return 0


def cmd_hazard_box(args: argparse.Namespace) -> int:
    q = (REPO_ROOT / "queries" / "04_geospatial_hazard_box.cypher").read_text(encoding="utf-8")
    res = run_cypher(
        q,
        db_path=args.db,
        params={
            "minLat": args.min_lat,
            "minLon": args.min_lon,
            "maxLat": args.max_lat,
            "maxLon": args.max_lon,
        },
    )
    r0 = res.rows[0] if res.rows else {}
    town_rows = [r for r in res.rows if r.get("id") is not None]
    total_in_box = int(r0.get("totalSystemsInBox", 0))
    total_down = int(r0.get("totalDownstreamSystems", len(town_rows)))
    total_outside = int(r0.get("totalOutsideDownstreamSystems", 0))
    total_outside_pop = int(r0.get("totalOutsideDownstreamPop", 0))
    total_outside_spof = int(r0.get("totalOutsideSpofSystems", 0))
    total_outside_spof_pop = int(r0.get("totalOutsideSpofPop", 0))
    payload = {
        "bbox": [args.min_lat, args.min_lon, args.max_lat, args.max_lon],
        "elapsedMs": res.elapsed_ms,
        "scopeNote": "Graph supply connectivity only (does not model physical pipe pressure or capacity).",
        "totalSystemsInBox": total_in_box,
        "totalDownstreamSystems": total_down,
        "totalOutsideDownstreamSystems": total_outside,
        "totalOutsideDownstreamPop": total_outside_pop,
        "totalOutsideSpofSystems": total_outside_spof,
        "totalOutsideSpofPop": total_outside_spof_pop,
        "returnedRows": len(town_rows),
        "systems": town_rows,
    }
    if args.mode == "json":
        print(json.dumps(payload, indent=2))
    elif args.mode == "toon":
        print(
            f"HAZARD_BOX | inBox={total_in_box} | totalDownstream={total_down} | "
            f"outsideBox={total_outside} ({total_outside_pop:,} pop) | "
            f"outsideSpof={total_outside_spof} ({total_outside_spof_pop:,} pop)"
        )
        print(format_toon(res.rows[:25], ["id", "name", "state", "pop", "outsideHazardBox", "losesOnlyPermanentSource"]))
    else:
        print(
            f"Geospatial Hazard Box Cascade ({res.elapsed_ms} ms; graph supply connectivity):\n"
            f"  Systems inside hazard box:         {total_in_box}\n"
            f"  Total downstream systems impacted: {total_down} (showing top {len(res.rows)})\n"
            f"  Downstream OUTSIDE hazard box:     {total_outside} ({total_outside_pop:,} residents)\n"
            f"  Outside cut-off (0 backup path):   {total_outside_spof} ({total_outside_spof_pop:,} residents)"
        )
        for r in res.rows[:15]:
            print(f"  - {r['id']} {r['name']} ({r['state']}) pop={r['pop']:,} outside={r['outsideHazardBox']} spof={r['losesOnlyPermanentSource']}")
    return 0


def cmd_witness(args: argparse.Namespace) -> int:
    res = export_witness_rl(args.pwsid, Path(args.out), db_path=args.db)
    print(json.dumps(res, indent=2))
    return 0


def cmd_report(args: argparse.Namespace) -> int:
    candidates = resolve_system_id(args.query, db_path=args.db)
    if not candidates:
        print(f"No US water system matched '{args.query}'.", file=sys.stderr)
        return 1
    trace = trace_system(candidates[0]["id"], db_path=args.db)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    ext = out.suffix.lower()
    if ext == ".json":
        out.write_text(json.dumps(trace, indent=2), encoding="utf-8")
    elif ext in (".html", ".htm"):
        out.write_text(render_html_report(trace), encoding="utf-8")
    else:
        out.write_text(render_markdown_report(trace), encoding="utf-8")
    print(f"Wrote verified evidence report to {out} ({out.stat().st_size:,} bytes)")
    return 0


def cmd_sync(args: argparse.Namespace) -> int:
    live = fetch_live_epa_violations(args.pwsid)
    if args.dry_run:
        print(json.dumps(live, indent=2))
        return 0
    appended = append_cleanup_update(args.pwsid, live, db_path=args.db, note=args.note)
    print(json.dumps({"liveFeed": live, "appended": appended}, indent=2))
    return 0


def cmd_serve_mcp(args: argparse.Namespace) -> int:
    if args.mcp_mode == "relate":
        binary = find_relate_binary()
        cmd = [binary, "serve", "--database", str(args.db), "--read-only", "--mcp", "stdio"]
        return subprocess.call(cmd)
    from mcp_server.server import run_stdio_server

    run_stdio_server(db_path=Path(args.db))
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="waterchain", description="WaterChain US drinking-water supply-chain graph CLI (Relate v1.5.0)")
    p.add_argument("--db", type=Path, default=DEFAULT_DB_PATH, help="Path to Relate .rl database (opened read-only for reads)")
    sub = p.add_subparsers(dest="command", required=True)

    p_tr = sub.add_parser("trace", help="Trace upstream supply chain & 4-tier verdict for a ZIP, city, or PWSID")
    p_tr.add_argument("query", help="US PWSID (e.g. TX1050002), ZIP (78640), or town name (Kyle)")
    p_tr.add_argument("--mode", choices=["text", "json", "toon", "markdown"], default="text")
    p_tr.set_defaults(func=cmd_trace)

    p_bl = sub.add_parser("blindspots", help="List EPA pop=0 wholesalers hiding millions of downstream residents")
    p_bl.add_argument("--limit", type=int, default=20)
    p_bl.add_argument("--mode", choices=["text", "json", "toon"], default="text")
    p_bl.set_defaults(func=cmd_blindspots)

    p_out = sub.add_parser("outage", help="Simulate single-point-of-failure outage for a wholesale hub")
    p_out.add_argument("pwsid", help="Wholesaler PWSID (e.g. MI0002838)")
    p_out.add_argument("--mode", choices=["text", "json", "toon"], default="text")
    p_out.set_defaults(func=cmd_outage)

    p_hb = sub.add_parser("hazard-box", help="Geospatial point.withinBBox regional drought/spill cascade")
    p_hb.add_argument("min_lat", type=float)
    p_hb.add_argument("min_lon", type=float)
    p_hb.add_argument("max_lat", type=float)
    p_hb.add_argument("max_lon", type=float)
    p_hb.add_argument("--mode", choices=["text", "json", "toon"], default="text")
    p_hb.set_defaults(func=cmd_hazard_box)

    p_wit = sub.add_parser("witness", help="Export minimal proof-subgraph .rl file for one system")
    p_wit.add_argument("pwsid")
    p_wit.add_argument("--out", required=True, help="Output .rl path")
    p_wit.set_defaults(func=cmd_witness)

    p_rep = sub.add_parser("report", help="Generate verified evidence report (.md, .html, or .json)")
    p_rep.add_argument("query", help="US PWSID, ZIP, or town name")
    p_rep.add_argument("--out", required=True, help="Output path (.md, .html, or .json)")
    p_rep.set_defaults(func=cmd_report)

    p_sy = sub.add_parser("sync", help="Keyless live EPA Envirofacts sync -> bitemporal (:CleanupUpdate)")
    p_sy.add_argument("--pwsid", required=True)
    p_sy.add_argument("--dry-run", action="store_true", help="Fetch live EPA JSON without writing to the .rl store")
    p_sy.add_argument("--note", default=None)
    p_sy.set_defaults(func=cmd_sync)

    p_mcp = sub.add_parser("serve-mcp", help="Run read-only MCP server over stdio")
    p_mcp.add_argument("--mcp-mode", choices=["domain", "relate"], default="domain")
    p_mcp.set_defaults(func=cmd_serve_mcp)

    return p


def main(argv: List[str] | None = None) -> None:
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        sys.exit(args.func(args))
    except FileNotFoundError as exc:
        print(
            f"Error: {exc}\n"
            "Hint: Install the in-process Relate engine (`pip install -e \".[fast]\"`) "
            "or put the Relate v1.5.0 CLI binary on PATH / RELATE_BIN.",
            file=sys.stderr,
        )
        sys.exit(1)


if __name__ == "__main__":
    main()
