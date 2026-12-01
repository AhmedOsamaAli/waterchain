"""Fair, reproducible SQLite (indexed recursive CTE) vs Relate v1.5.0 (Cypher 25) benchmark.

Loads the exact same 17,196 US water systems, 15,129 permanent pipes, and 11,181
health-based violations into a properly indexed SQLite database AND runs identical
analytical workloads on both SQLite and Relate (`relate-db` PyO3 read-only in-process),
verifying:
  - Full normalized result-set parity (every row & key, not just row counts!)
  - Warm in-process wall time (ms) and engine execution time (ms)
  - Actual observed EXPLAIN / EXPLAIN QUERY PLAN operators (honest planner reporting)
  - Lines of query code & expressiveness
"""

from __future__ import annotations

import gzip
import json
import sqlite3
import statistics
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, List

from waterchain.relate_runner import DEFAULT_DB_PATH, REPO_ROOT, explain_cypher, has_inprocess_relate, run_cypher

WASM_GZ = REPO_ROOT / "web" / "public" / "data" / "waterchain-wasm.json.gz"


def build_indexed_sqlite(db_file: Path) -> sqlite3.Connection:
    with gzip.open(WASM_GZ, "rt", encoding="utf-8") as f:
        data = json.load(f)

    conn = sqlite3.connect(str(db_file))
    cur = conn.cursor()
    cur.executescript(
        """
        CREATE TABLE water_systems (
            id TEXT PRIMARY KEY,
            name TEXT,
            state TEXT,
            pop INTEGER,
            primary_source TEXT,
            lat REAL,
            lon REAL
        );
        CREATE TABLE supplies (
            seller_id TEXT,
            buyer_id TEXT,
            buyer_treated TEXT,
            is_mutual_aid INTEGER
        );
        CREATE TABLE violations (
            id TEXT PRIMARY KEY,
            pwsid TEXT,
            contaminant TEXT,
            status TEXT,
            is_open INTEGER
        );
        """
    )

    cur.executemany(
        "INSERT INTO water_systems VALUES (?,?,?,?,?,?,?)",
        [(w["id"], w["name"], w["state"], w["pop"], w["primarySource"], w["lat"], w["lon"]) for w in data["waterSystems"]],
    )
    cur.executemany(
        "INSERT INTO supplies VALUES (?,?,?,?)",
        [(e["start"], e["end"], e["buyerTreated"], 1 if e["isMutualAid"] else 0) for e in data["supplies"]],
    )
    v_by_id = {v["id"]: v for v in data["violations"]}
    cur.executemany(
        "INSERT INTO violations VALUES (?,?,?,?,?)",
        [
            (vid, pwsid, v_by_id[vid]["contaminant"], v_by_id[vid]["status"], 1 if v_by_id[vid]["isOpen"] else 0)
            for pwsid, vid in data["hasViolation"]
            if vid in v_by_id
        ],
    )
    cur.executescript(
        """
        CREATE INDEX idx_sup_seller ON supplies(seller_id, is_mutual_aid);
        CREATE INDEX idx_sup_buyer ON supplies(buyer_id, is_mutual_aid);
        CREATE INDEX idx_viol_pwsid ON violations(pwsid);
        CREATE INDEX idx_ws_pop ON water_systems(pop);
        CREATE INDEX idx_ws_geo ON water_systems(lat, lon);
        CREATE INDEX idx_ws_src ON water_systems(primary_source);
        """
    )
    conn.commit()
    return conn


SQL_TRACE_KYLE = """
WITH RECURSIVE chain(src_id, curr_id, hops, path_str, pure_chain) AS (
    SELECT s.seller_id, s.buyer_id, 1, ',' || s.buyer_id || ',' || s.seller_id || ',',
           CASE WHEN b.primary_source IN ('SWP','GWP','GUP') THEN 1 ELSE 0 END
    FROM supplies s
    JOIN water_systems b ON b.id = s.buyer_id
    WHERE s.buyer_id = 'TX1050002' AND s.is_mutual_aid = 0
    UNION ALL
    SELECT s.seller_id, c.curr_id, c.hops + 1, c.path_str || s.seller_id || ',',
           CASE WHEN c.pure_chain = 1 AND mid.primary_source IN ('SWP','GWP','GUP') THEN 1 ELSE 0 END
    FROM chain c
    JOIN supplies s ON s.buyer_id = c.src_id AND s.is_mutual_aid = 0
    JOIN water_systems mid ON mid.id = c.src_id
    WHERE c.hops < 5 AND instr(c.path_str, ',' || s.seller_id || ',') = 0
)
SELECT c.hops, c.src_id, c.pure_chain, v.id AS viol_id, v.contaminant
FROM chain c
LEFT JOIN violations v ON v.pwsid = c.src_id
ORDER BY c.hops ASC;
"""

SQL_BLINDSPOTS_POP0 = """
WITH RECURSIVE reach(hub_id, curr_id, hops, path_str) AS (
    SELECT DISTINCT w.id, s.buyer_id, 1, ',' || w.id || ',' || s.buyer_id || ','
    FROM water_systems w
    JOIN violations v ON v.pwsid = w.id
    JOIN supplies s ON s.seller_id = w.id AND s.is_mutual_aid = 0
    JOIN water_systems b ON b.id = s.buyer_id
    WHERE w.pop = 0 AND b.primary_source IN ('SWP','GWP','GUP')
    UNION ALL
    SELECT r.hub_id, s.buyer_id, r.hops + 1, r.path_str || s.buyer_id || ','
    FROM reach r
    JOIN supplies s ON s.seller_id = r.curr_id AND s.is_mutual_aid = 0
    JOIN water_systems b ON b.id = s.buyer_id
    WHERE r.hops < 5
      AND b.primary_source IN ('SWP','GWP','GUP')
      AND instr(r.path_str, ',' || s.buyer_id || ',') = 0
),
distinct_reach AS (
    SELECT DISTINCT hub_id, curr_id FROM reach
)
SELECT w.id, w.name, w.state,
       COUNT(DISTINCT dr.curr_id) AS towns_fed,
       SUM(d.pop) AS real_residents
FROM distinct_reach dr
JOIN water_systems w ON w.id = dr.hub_id
JOIN water_systems d ON d.id = dr.curr_id
GROUP BY w.id, w.name, w.state
HAVING real_residents > 0
ORDER BY real_residents DESC
LIMIT 25;
"""

SQL_OUTAGE_GLWA = """
WITH RECURSIVE down(node_id, hops, path_str) AS (
    SELECT s.buyer_id, 1, ',MI0002838,' || s.buyer_id || ','
    FROM supplies s
    JOIN water_systems b ON b.id = s.buyer_id
    WHERE s.seller_id = 'MI0002838' AND s.is_mutual_aid = 0
      AND b.primary_source IN ('SWP','GWP','GUP')
    UNION ALL
    SELECT s.buyer_id, d.hops + 1, d.path_str || s.buyer_id || ','
    FROM down d
    JOIN supplies s ON s.seller_id = d.node_id AND s.is_mutual_aid = 0
    JOIN water_systems b ON b.id = s.buyer_id
    WHERE d.hops < 5
      AND b.primary_source IN ('SWP','GWP','GUP')
      AND instr(d.path_str, ',' || s.buyer_id || ',') = 0
),
cut_set(id) AS (
    SELECT 'MI0002838'
    UNION
    SELECT DISTINCT node_id FROM down
),
impacted AS (SELECT DISTINCT node_id FROM down),
survive(target_id, curr_id, hops, path_str) AS (
    SELECT i.node_id, s.seller_id, 1, ',' || i.node_id || ',' || s.seller_id || ','
    FROM impacted i
    JOIN supplies s ON s.buyer_id = i.node_id AND s.is_mutual_aid = 0
    WHERE s.seller_id <> 'MI0002838'
    UNION ALL
    SELECT sv.target_id, s.seller_id, sv.hops + 1, sv.path_str || s.seller_id || ','
    FROM survive sv
    JOIN water_systems mid ON mid.id = sv.curr_id
    JOIN supplies s ON s.buyer_id = sv.curr_id AND s.is_mutual_aid = 0
    WHERE sv.hops < 5
      AND mid.primary_source IN ('SWP','GWP','GUP')
      AND s.seller_id <> 'MI0002838'
      AND instr(sv.path_str, ',' || s.seller_id || ',') = 0
),
survive_counts AS (
    SELECT target_id, COUNT(DISTINCT curr_id) AS backup_cnt
    FROM survive
    WHERE curr_id NOT IN (SELECT id FROM cut_set)
    GROUP BY target_id
)
SELECT w.id, w.name, w.pop,
       COALESCE(sc.backup_cnt, 0) AS backup_cnt
FROM impacted i
JOIN water_systems w ON w.id = i.node_id
LEFT JOIN survive_counts sc ON sc.target_id = w.id
ORDER BY (CASE WHEN COALESCE(sc.backup_cnt, 0) = 0 THEN 1 ELSE 0 END) DESC, w.pop DESC, w.id ASC;
"""

SQL_GEOSPATIAL_BOX = """
WITH RECURSIVE inside(id) AS (
    SELECT id FROM water_systems
    WHERE lat BETWEEN 42.25 AND 42.42 AND lon BETWEEN -83.15 AND -82.90
),
down(node_id, hops, path_str) AS (
    SELECT s.buyer_id, 1, ',' || i.id || ',' || s.buyer_id || ','
    FROM inside i
    JOIN supplies s ON s.seller_id = i.id AND s.is_mutual_aid = 0
    JOIN water_systems b ON b.id = s.buyer_id
    WHERE b.primary_source IN ('SWP','GWP','GUP')
    UNION ALL
    SELECT s.buyer_id, d.hops + 1, d.path_str || s.buyer_id || ','
    FROM down d
    JOIN supplies s ON s.seller_id = d.node_id AND s.is_mutual_aid = 0
    JOIN water_systems b ON b.id = s.buyer_id
    WHERE d.hops < 5
      AND b.primary_source IN ('SWP','GWP','GUP')
      AND instr(d.path_str, ',' || s.buyer_id || ',') = 0
),
impacted AS (SELECT DISTINCT node_id FROM down),
cut_set(id) AS (
    SELECT id FROM inside UNION SELECT node_id FROM impacted
),
survive(target_id, curr_id, hops, path_str) AS (
    SELECT im.node_id, s.seller_id, 1, ',' || im.node_id || ',' || s.seller_id || ','
    FROM impacted im
    JOIN supplies s ON s.buyer_id = im.node_id AND s.is_mutual_aid = 0
    WHERE s.seller_id NOT IN (SELECT id FROM inside)
    UNION ALL
    SELECT sv.target_id, s.seller_id, sv.hops + 1, sv.path_str || s.seller_id || ','
    FROM survive sv
    JOIN water_systems mid ON mid.id = sv.curr_id
    JOIN supplies s ON s.buyer_id = sv.curr_id AND s.is_mutual_aid = 0
    WHERE sv.hops < 5
      AND mid.primary_source IN ('SWP','GWP','GUP')
      AND s.seller_id NOT IN (SELECT id FROM inside)
      AND instr(sv.path_str, ',' || s.seller_id || ',') = 0
),
survive_counts AS (
    SELECT target_id, COUNT(DISTINCT curr_id) AS backup_cnt
    FROM survive WHERE curr_id NOT IN (SELECT id FROM cut_set)
    GROUP BY target_id
)
SELECT w.id, w.name, w.pop,
       CASE WHEN w.id NOT IN (SELECT id FROM inside) THEN 1 ELSE 0 END AS outside_box,
       COALESCE(sc.backup_cnt, 0) AS backup_cnt
FROM impacted im
JOIN water_systems w ON w.id = im.node_id
LEFT JOIN survive_counts sc ON sc.target_id = w.id
ORDER BY outside_box DESC, (CASE WHEN COALESCE(sc.backup_cnt, 0) = 0 THEN 1 ELSE 0 END) DESC, w.pop DESC, w.id ASC
LIMIT 100;
"""


def _normalize_for_parity(workload: str, sql_rows: List[tuple], rel_rows: List[Dict[str, Any]]) -> bool:
    """Compare full normalized result sets between SQLite and Relate (every ID/key, not just len!)."""
    if workload == "01_trace_kyle_tx":
        s = sorted((r[0], r[1], bool(r[2]), r[4] or None) for r in sql_rows)
        rl = sorted((r["hops"], r["upstreamId"], bool(r["isPurePurchasedChain"]), r["contaminant"] or None) for r in rel_rows)
        return s == rl
    if workload == "02_blindspots_pop0_nationwide":
        s = [(r[0], r[3], r[4]) for r in sql_rows]
        rl = [(r["wholesalerId"], r["townsFed"], r["realResidents"]) for r in rel_rows]
        return s == rl
    if workload == "03_outage_spof_glwa":
        s = sorted((r[0], r[2], r[3] == 0) for r in sql_rows)
        rl = sorted((r["id"], r["pop"], bool(r["isSinglePointOfFailure"])) for r in rel_rows)
        return s == rl
    if workload == "04_geospatial_hazard_box":
        s = sorted((r[0], r[2], bool(r[3]), r[4] == 0) for r in sql_rows)
        rl = sorted((r["id"], r["pop"], bool(r["outsideHazardBox"]), bool(r["losesOnlyPermanentSource"])) for r in rel_rows)
        return s == rl
    return False


def run_benchmark() -> Dict[str, Any]:
    with tempfile.TemporaryDirectory(prefix="wc_sqlite_") as tmp:
        sqlite_path = Path(tmp) / "waterchain.sqlite"
        conn = build_indexed_sqlite(sqlite_path)
        sqlite_bytes = sqlite_path.stat().st_size

        workloads = [
            (
                "01_trace_kyle_tx",
                SQL_TRACE_KYLE,
                (REPO_ROOT / "queries" / "01_trace_upstream.cypher").read_text(encoding="utf-8"),
                {"pwsid": "TX1050002"},
            ),
            (
                "02_blindspots_pop0_nationwide",
                SQL_BLINDSPOTS_POP0,
                (REPO_ROOT / "queries" / "02_blindspots_pop0.cypher").read_text(encoding="utf-8"),
                {},
            ),
            (
                "03_outage_spof_glwa",
                SQL_OUTAGE_GLWA,
                (REPO_ROOT / "queries" / "03_outage_spof.cypher").read_text(encoding="utf-8"),
                {"wholesalerId": "MI0002838"},
            ),
            (
                "04_geospatial_hazard_box",
                SQL_GEOSPATIAL_BOX,
                (REPO_ROOT / "queries" / "04_geospatial_hazard_box.cypher").read_text(encoding="utf-8"),
                {"minLat": 42.25, "minLon": -83.15, "maxLat": 42.42, "maxLon": -82.90},
            ),
        ]

        # Warm up in-process Relate connection once before timing
        run_cypher("MATCH (w:WaterSystem) RETURN count(w) AS c", db_path=DEFAULT_DB_PATH)

        rows_out: List[Dict[str, Any]] = []
        for name, sql, cypher, params in workloads:
            sql_plan = [r[3] for r in conn.execute("EXPLAIN QUERY PLAN " + sql).fetchall()]
            rel_plan_txt = explain_cypher(cypher, db_path=DEFAULT_DB_PATH, params=params)
            rel_ops = [
                " ".join(line.split())
                for line in rel_plan_txt.splitlines()
                if line.strip().startswith("|")
                and not line.strip().startswith("| Operator")
                and ("+" in line or "Scan" in line or "Index" in line or "Expand" in line or "Filter" in line)
            ]

            sql_times: List[float] = []
            sql_res: List[tuple] = []
            for _ in range(5):
                t0 = time.perf_counter()
                sql_res = conn.execute(sql).fetchall()
                sql_times.append((time.perf_counter() - t0) * 1000.0)

            # Warm 1 run + 5 measured in-process runs
            run_cypher(cypher, db_path=DEFAULT_DB_PATH, params=params)
            rel_wall_times: List[float] = []
            rel_engine_times: List[float] = []
            rel_res: List[Dict[str, Any]] = []
            for _ in range(5):
                t0 = time.perf_counter()
                r = run_cypher(cypher, db_path=DEFAULT_DB_PATH, params=params)
                rel_wall_times.append((time.perf_counter() - t0) * 1000.0)
                rel_engine_times.append(r.elapsed_ms)
                rel_res = r.rows

            full_parity = _normalize_for_parity(name, sql_res, rel_res)
            rows_out.append(
                {
                    "workload": name,
                    "sqliteRows": len(sql_res),
                    "relateRows": len(rel_res),
                    "fullResultSetParity": full_parity,
                    "sqliteMedianMs": round(statistics.median(sql_times), 2),
                    "relateWarmWallMedianMs": round(statistics.median(rel_wall_times), 2),
                    "relateEngineMedianMs": round(statistics.median(rel_engine_times), 2),
                    "sqliteQueryLines": len([l for l in sql.strip().splitlines() if l.strip()]),
                    "cypherQueryLines": len([l for l in cypher.strip().splitlines() if l.strip() and not l.strip().startswith("//")]),
                    "sqliteExplainSummary": sql_plan[:6],
                    "relateExplainOperators": rel_ops[:8],
                }
            )
        conn.close()

    report = {
        "relateInProcessPyO3": has_inprocess_relate(),
        "note": (
            "Fair warm in-process comparison: SQLite uses 6 B-tree indexes with manual string-cycle "
            "recursive CTEs; Relate uses in-process relate-db v1.5.0 PyO3 read-only connection. "
            "Observed EXPLAIN operators are recorded verbatim — Relate v1.5.0 plans point.withinBBox "
            "as parallel NodeByLabelScan (MorselPipeline) even with POINT INDEX ws_loc ONLINE."
        ),
        "sqliteFileSizeBytes": sqlite_bytes,
        "relateFileSizeBytes": DEFAULT_DB_PATH.stat().st_size,
        "workloads": rows_out,
    }
    out_path = REPO_ROOT / "eval" / "benchmark_sqlite_vs_relate.json"
    out_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2))
    return report


if __name__ == "__main__":
    run_benchmark()
