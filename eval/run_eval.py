"""40-Case Deterministic Graph vs Flat-Lookup Verification Harness.

Compares deterministic Flat 0-Hop EPA Lookup, Naive 1-Hop Direct-Seller Lookup,
and WaterChain Relate Cypher 25 Multi-Hop Graph across 40 locked real US EPA cases
in `eval/cases.json` (15 multi-hop hidden positives, 10 clean/re-treated negatives,
10 UNKNOWN/supplemental traps, 4 SPOF outages with true post-outage surviving
reachability, and 1 uncapped geospatial hazard-box cascade).

Note: This is a deterministic database query comparison (NOT an LLM benchmark).
Every case checks exact expected verdict tier, exact SPOF town & population counts,
and exact uncapped geospatial outside-box totals.
"""

from __future__ import annotations

import json
import time
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List

from waterchain.relate_runner import DEFAULT_DB_PATH, REPO_ROOT, run_cypher
from waterchain.verdict import classify_verdict, trace_system


def flat_0hop_verdict(pwsid: str) -> Dict[str, Any]:
    """Simulates a standard EPA ECHO / Normal-AI 0-hop flat lookup on a single PWSID."""
    r = run_cypher(
        """
        MATCH (w:WaterSystem {id: $id})
        OPTIONAL MATCH (w)-[:HAS_VIOLATION]->(v:Violation)
        RETURN w.id AS id, w.name AS name, w.pop AS pop, w.primarySource AS primarySource,
               w.hasLocalWells AS hasLocalWells, w.localWellCount AS localWellCount,
               w.tpCount AS tpCount,
               collect(DISTINCT CASE WHEN v IS NULL THEN NULL ELSE {
                 violationId: v.violationId, isOpen: v.isOpen, status: v.status
               } END) AS directViolations
        """,
        db_path=DEFAULT_DB_PATH,
        params={"id": pwsid},
    )
    row = r.rows[0]
    direct = [x for x in (row.pop("directViolations") or []) if x is not None]
    verdict = classify_verdict(row, direct, [])
    return {"verdict": verdict, "pop": row["pop"], "elapsedMs": r.elapsed_ms}


def one_hop_verdict(pwsid: str) -> Dict[str, Any]:
    """Simulates a naive 1-hop SQL/API lookup that checks only the direct seller (missing 2-5 hops!)."""
    r = run_cypher(
        """
        MATCH (w:WaterSystem {id: $id})
        OPTIONAL MATCH (w)-[:HAS_VIOLATION]->(dv:Violation)
        WITH w, collect(DISTINCT CASE WHEN dv IS NULL THEN NULL ELSE {
          violationId: dv.violationId, isOpen: dv.isOpen, status: dv.status
        } END) AS directViolations
        OPTIONAL MATCH (s:WaterSystem)-[rel:SUPPLIES]->(w)
        WHERE rel.isMutualAid = false
        OPTIONAL MATCH (s)-[:HAS_VIOLATION]->(uv:Violation)
        RETURN w.id AS id, w.name AS name, w.pop AS pop, w.primarySource AS primarySource,
               w.hasLocalWells AS hasLocalWells, w.localWellCount AS localWellCount,
               w.tpCount AS tpCount, directViolations,
               s.id AS sellerId, s.name AS sellerName, rel.buyerTreated AS buyerTreated,
               collect(DISTINCT CASE WHEN uv IS NULL THEN NULL ELSE {
                 violationId: uv.violationId, isOpen: uv.isOpen, status: uv.status
               } END) AS sellerViolations
        """,
        db_path=DEFAULT_DB_PATH,
        params={"id": pwsid},
    )
    first = r.rows[0]
    target = {k: first[k] for k in ("id", "name", "pop", "primarySource", "hasLocalWells", "localWellCount", "tpCount")}
    direct = [x for x in (first["directViolations"] or []) if x is not None]
    chains = []
    for row in r.rows:
        if row["sellerId"]:
            viols = [x for x in (row["sellerViolations"] or []) if x is not None]
            chains.append(
                {
                    "hops": 1,
                    "isPurePurchasedChain": target["primarySource"] in ("SWP", "GWP", "GUP"),
                    "upstreamId": row["sellerId"],
                    "upstreamName": row["sellerName"],
                    "pipeTreatedFlags": [row["buyerTreated"] or "U"],
                    "violations": viols,
                }
            )
    verdict = classify_verdict(target, direct, chains)
    return {"verdict": verdict, "elapsedMs": r.elapsed_ms}


def run_evaluation() -> Dict[str, Any]:
    cases_file = REPO_ROOT / "eval" / "cases.json"
    suite = json.loads(cases_file.read_text(encoding="utf-8"))
    cases: List[Dict[str, Any]] = suite["cases"]

    q3 = (REPO_ROOT / "queries" / "03_outage_spof.cypher").read_text(encoding="utf-8")
    q4 = (REPO_ROOT / "queries" / "04_geospatial_hazard_box.cypher").read_text(encoding="utf-8")

    results: List[Dict[str, Any]] = []
    scores = {
        "flat_0hop": Counter(),
        "naive_1hop": Counter(),
        "relate_mcp": Counter(),
    }
    by_cat_total = Counter()

    t0 = time.perf_counter()
    for c in cases:
        cat = c["category"]
        by_cat_total[cat] += 1

        if cat in ("multi_hop_hidden_positive", "clean_or_retreated_negative", "unknown_or_supplemental_trap"):
            pid = c["pwsid"]
            exp_tier = c["expectedTier"]
            exp_sub = c["expectedSubStatus"]

            r_flat = flat_0hop_verdict(pid)
            r_1hop = one_hop_verdict(pid)
            r_rel = trace_system(pid)

            exp_wells = c.get("expectedHasLocalWells")
            exp_min_hops = int(c.get("expectedMinHops") or 0)
            rel_max_hops = max((ch["hops"] for ch in r_rel["upstreamChains"] if ch.get("violations")), default=0)

            flat_ok = (
                r_flat["verdict"]["tier"] == exp_tier
                and r_flat["verdict"]["subStatus"] == exp_sub
                and (exp_min_hops == 0)
            )
            hop1_ok = (
                r_1hop["verdict"]["tier"] == exp_tier
                and r_1hop["verdict"]["subStatus"] == exp_sub
                and (exp_min_hops <= 1)
            )
            rel_ok = (
                r_rel["verdict"]["tier"] == exp_tier
                and r_rel["verdict"]["subStatus"] == exp_sub
                and (exp_wells is None or bool(r_rel["target"]["hasLocalWells"]) == bool(exp_wells))
                and (exp_min_hops == 0 or rel_max_hops >= exp_min_hops)
            )

            if flat_ok:
                scores["flat_0hop"][cat] += 1
            if hop1_ok:
                scores["naive_1hop"][cat] += 1
            if rel_ok:
                scores["relate_mcp"][cat] += 1

            results.append(
                {
                    "caseId": c["caseId"],
                    "category": cat,
                    "pwsid": pid,
                    "expected": f"{exp_tier}:{exp_sub}",
                    "flat_0hop": {
                        "got": f"{r_flat['verdict']['tier']}:{r_flat['verdict']['subStatus']}",
                        "pass": flat_ok,
                    },
                    "naive_1hop": {
                        "got": f"{r_1hop['verdict']['tier']}:{r_1hop['verdict']['subStatus']}",
                        "pass": hop1_ok,
                    },
                    "relate_mcp": {
                        "got": f"{r_rel['verdict']['tier']}:{r_rel['verdict']['subStatus']}",
                        "pass": rel_ok,
                        "elapsedMs": r_rel["elapsedMs"],
                    },
                }
            )

        elif cat == "spof_outage":
            hid = c["pwsid"]
            r_flat = flat_0hop_verdict(hid)
            flat_ok = r_flat["pop"] == c["expectedSpofPop"]

            r_1h = run_cypher(
                """
                MATCH (h:WaterSystem {id: $id})-[r:SUPPLIES]->(d:WaterSystem)
                WHERE r.isMutualAid = false AND d.primarySource IN ['SWP','GWP','GUP']
                RETURN count(DISTINCT d) AS towns, coalesce(sum(d.pop), 0) AS pop
                """,
                params={"id": hid},
            ).rows[0]
            hop1_ok = (
                r_1h["towns"] == c["expectedTotalDownstream"]
                and r_1h["pop"] == c["expectedSpofPop"]
            )

            r_rel = run_cypher(q3, params={"wholesalerId": hid})
            spofs = [x for x in r_rel.rows if x["isSinglePointOfFailure"]]
            spof_pop = sum(x["pop"] for x in spofs)
            rel_ok = (
                len(r_rel.rows) == c["expectedTotalDownstream"]
                and len(spofs) == c["expectedSpofTowns"]
                and spof_pop == c["expectedSpofPop"]
            )

            if flat_ok:
                scores["flat_0hop"][cat] += 1
            if hop1_ok:
                scores["naive_1hop"][cat] += 1
            if rel_ok:
                scores["relate_mcp"][cat] += 1

            results.append(
                {
                    "caseId": c["caseId"],
                    "category": cat,
                    "pwsid": hid,
                    "expected": f"towns={c['expectedTotalDownstream']}, spof={c['expectedSpofTowns']}, spofPop={c['expectedSpofPop']}",
                    "flat_0hop": {"got": f"epaListedPop={r_flat['pop']}", "pass": flat_ok},
                    "naive_1hop": {"got": f"direct1HopTowns={r_1h['towns']}, directPop={r_1h['pop']}", "pass": hop1_ok},
                    "relate_mcp": {
                        "got": f"towns={len(r_rel.rows)}, spof={len(spofs)}, spofPop={spof_pop}",
                        "pass": rel_ok,
                        "elapsedMs": r_rel.elapsed_ms,
                    },
                }
            )

        elif cat == "geospatial_hazard_box":
            min_lat, min_lon, max_lat, max_lon = c["bbox"]
            # Flat 0-hop checks only systems strictly inside bbox (sees 0 systems outside the box!)
            r_in = run_cypher(
                """
                MATCH (w:WaterSystem)
                WHERE point.withinBBox(w.loc, point({latitude:$minLat,longitude:$minLon}), point({latitude:$maxLat,longitude:$maxLon}))
                RETURN count(w) AS insideCnt
                """,
                params={"minLat": min_lat, "minLon": min_lon, "maxLat": max_lat, "maxLon": max_lon},
            ).rows[0]
            flat_ok = (0 == c["expectedOutsideCount"])

            # 1-hop checks only direct buyers of in-box systems
            r_1h_box = run_cypher(
                """
                MATCH (w:WaterSystem)
                WHERE point.withinBBox(w.loc, point({latitude:$minLat,longitude:$minLon}), point({latitude:$maxLat,longitude:$maxLon}))
                WITH collect(DISTINCT w) AS ins, collect(DISTINCT w.id) AS inIds
                UNWIND ins AS src
                MATCH (src)-[r:SUPPLIES]->(d:WaterSystem)
                WHERE r.isMutualAid = false AND d.primarySource IN ['SWP','GWP','GUP'] AND NOT d.id IN inIds
                RETURN count(DISTINCT d) AS outCnt, coalesce(sum(DISTINCT d.pop), 0) AS outPop
                """,
                params={"minLat": min_lat, "minLon": min_lon, "maxLat": max_lat, "maxLon": max_lon},
            ).rows[0]
            hop1_ok = (
                r_1h_box["outCnt"] == c["expectedOutsideCount"]
                and r_1h_box["outPop"] == c["expectedOutsidePop"]
            )

            r_rel = run_cypher(
                q4,
                params={"minLat": min_lat, "minLon": min_lon, "maxLat": max_lat, "maxLon": max_lon},
            )
            r0 = r_rel.rows[0] if r_rel.rows else {}
            tot_down = int(r0.get("totalDownstreamSystems", 0))
            tot_out = int(r0.get("totalOutsideDownstreamSystems", 0))
            tot_out_pop = int(r0.get("totalOutsideDownstreamPop", 0))
            tot_out_spof = int(r0.get("totalOutsideSpofSystems", 0))
            tot_out_spof_pop = int(r0.get("totalOutsideSpofPop", 0))
            rel_ok = (
                tot_down == c["expectedTotalDownstream"]
                and tot_out == c["expectedOutsideCount"]
                and tot_out_pop == c["expectedOutsidePop"]
                and tot_out_spof == c["expectedOutsideSpofCount"]
                and tot_out_spof_pop == c["expectedOutsideSpofPop"]
            )
            if flat_ok:
                scores["flat_0hop"][cat] += 1
            if hop1_ok:
                scores["naive_1hop"][cat] += 1
            if rel_ok:
                scores["relate_mcp"][cat] += 1

            results.append(
                {
                    "caseId": c["caseId"],
                    "category": cat,
                    "bbox": c["bbox"],
                    "expected": f"totalDown={c['expectedTotalDownstream']}, outside={c['expectedOutsideCount']}, outsidePop={c['expectedOutsidePop']}",
                    "flat_0hop": {"got": f"insideOnly={r_in['insideCnt']}, outside=0", "pass": flat_ok},
                    "naive_1hop": {"got": f"1hopOutside={r_1h_box['outCnt']}, outPop={r_1h_box['outPop']}", "pass": hop1_ok},
                    "relate_mcp": {
                        "got": f"totalDown={tot_down}, outside={tot_out}, outsidePop={tot_out_pop}",
                        "pass": rel_ok,
                        "elapsedMs": r_rel.elapsed_ms,
                    },
                }
            )

    total = len(cases)
    summary = {
        "totalCases": total,
        "elapsedSeconds": round(time.perf_counter() - t0, 2),
        "totals": {
            "flat_0hop": f"{sum(scores['flat_0hop'].values())}/{total}",
            "naive_1hop": f"{sum(scores['naive_1hop'].values())}/{total}",
            "relate_mcp": f"{sum(scores['relate_mcp'].values())}/{total}",
        },
        "byCategory": {
            cat: {
                "total": by_cat_total[cat],
                "flat_0hop": scores["flat_0hop"][cat],
                "naive_1hop": scores["naive_1hop"][cat],
                "relate_mcp": scores["relate_mcp"][cat],
            }
            for cat in by_cat_total
        },
        "cases": results,
    }

    out = REPO_ROOT / "eval" / "results.json"
    out.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps({k: v for k, v in summary.items() if k != "cases"}, indent=2))
    return summary


if __name__ == "__main__":
    run_evaluation()
