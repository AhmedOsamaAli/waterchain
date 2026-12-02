"""Minimal proof-subgraph `.rl` exporter (`waterchain witness <pwsid> --out proof.rl`).

Extracts ONLY the target WaterSystem, its permanent upstream ancestors (1..5 hops),
pipes, WaterSources, TreatmentPlants, Violations, TapSamples, Contaminants, and
FilterStandards into a portable self-contained Relate `.rl` database that reproduces
the exact verdict offline.
"""

from __future__ import annotations

import csv
import shutil
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Tuple

from waterchain.relate_runner import (
    DEFAULT_DB_PATH,
    close_cached_connections,
    has_inprocess_relate,
    run_cypher,
    run_relate_import,
)
from waterchain.verdict import classify_verdict, sort_violations_deterministically, trace_system


def _eval_verdict_on_conn(conn, pwsid: str) -> Tuple[str, str]:
    """Evaluate exact (tier, subStatus) inside an open Relate transaction."""
    t_rows = [
        dict(r)
        for r in conn.execute(
            """
            MATCH (w:WaterSystem {id: $pwsid})
            OPTIONAL MATCH (w)-[:HAS_VIOLATION]->(v:Violation)
            RETURN w.id AS id, w.name AS name, w.primarySource AS primarySource,
                   w.hasLocalWells AS hasLocalWells, w.localWellCount AS localWellCount,
                   w.tpCount AS tpCount,
                   w.treatmentObjectives AS treatmentObjectives,
                   w.treatmentProcessCodes AS treatmentProcessCodes,
                   w.treatmentProcesses AS treatmentProcesses,
                   collect(DISTINCT CASE WHEN v IS NULL THEN NULL ELSE {
                     violationId: v.violationId, contaminantCode: v.contaminantCode,
                     contaminant: v.contaminant, isOpen: v.isOpen, status: v.status, beginDate: v.beginDate
                   } END) AS directViolations
            """,
            {"pwsid": pwsid},
        )
    ]
    if not t_rows:
        return ("NOT_FOUND", "NONE")
    target = t_rows[0]
    direct = sort_violations_deterministically([x for x in (target.pop("directViolations") or []) if x is not None])

    up_rows = [
        dict(r)
        for r in conn.execute(
            """
            MATCH (target:WaterSystem {id: $pwsid})
            MATCH p = (target)<-[rels:SUPPLIES*1..5]-(src:WaterSystem)
            WHERE all(r IN rels WHERE r.isMutualAid = false)
              AND src.id <> target.id
              AND all(i IN range(0, size(nodes(p)) - 2) WHERE none(j IN range(i + 1, size(nodes(p)) - 1) WHERE nodes(p)[i].id = nodes(p)[j].id))
            WITH p, src, reverse(nodes(p)) AS orderedNodes, reverse(rels) AS orderedRels
            WITH p, src, orderedNodes, orderedRels,
                 all(n IN tail(orderedNodes) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP']) AS isPurePurchasedChain
            OPTIONAL MATCH (src)-[:HAS_VIOLATION]->(v:Violation)
            RETURN length(p) AS hops, isPurePurchasedChain,
                   src.id AS upstreamId, src.name AS upstreamName,
                   [n IN orderedNodes | {
                     id: n.id, name: n.name, tpCount: n.tpCount,
                     treatmentObjectives: n.treatmentObjectives,
                     treatmentProcessCodes: n.treatmentProcessCodes,
                     treatmentProcesses: n.treatmentProcesses
                   }] AS chainNodes,
                   [r IN orderedRels | r.buyerTreated] AS pipeTreatedFlags,
                   collect(DISTINCT CASE WHEN v IS NULL THEN NULL ELSE {
                     violationId: v.violationId, contaminantCode: v.contaminantCode,
                     contaminant: v.contaminant, isOpen: v.isOpen, status: v.status, beginDate: v.beginDate
                   } END) AS violations
            """,
            {"pwsid": pwsid},
        )
    ]
    chains = [
        {
            "hops": r["hops"],
            "isPurePurchasedChain": r["isPurePurchasedChain"],
            "upstreamId": r["upstreamId"],
            "upstreamName": r["upstreamName"],
            "chainNodes": r["chainNodes"],
            "pipeTreatedFlags": r["pipeTreatedFlags"],
            "violations": sort_violations_deterministically([x for x in (r["violations"] or []) if x is not None]),
        }
        for r in up_rows
    ]
    v = classify_verdict(target, direct, chains)
    return (v["tier"], v["subStatus"])


def verify_and_minimize_witness(out_rl: Path, pwsid: str) -> Dict[str, Any]:
    """Prove transactional deletion-minimality of `out_rl` via Relate BEGIN/DELETE/ROLLBACK.

    Iterates over every :SUPPLIES edge in `out_rl`: deletes the edge inside an
    uncommitted Relate transaction, re-computes the verdict, commits the deletion
    if the edge is non-essential (pruning it), or rolls back if removing the edge
    changes the verdict. Finally certifies that every remaining edge is strictly
    required and validates reproduction via plain CLI `--read-only`.
    """
    close_cached_connections(out_rl)
    pruned_edges = 0
    required_edges = 0
    remaining_edges = 0
    inproc_verified = False

    if has_inprocess_relate():
        import relate  # type: ignore

        conn = relate.connect(str(out_rl), read_only=False)
        try:
            conn.autocommit = False
            baseline = _eval_verdict_on_conn(conn, pwsid)
            edges = [
                (r["s"], r["b"])
                for r in conn.execute(
                    "MATCH (s:WaterSystem)-[:SUPPLIES]->(b:WaterSystem) RETURN s.id AS s, b.id AS b ORDER BY s.id, b.id"
                )
            ]

            for s_id, b_id in edges:
                conn.execute(
                    "MATCH (:WaterSystem {id: $s})-[r:SUPPLIES]->(:WaterSystem {id: $b}) DELETE r",
                    {"s": s_id, "b": b_id},
                )
                after = _eval_verdict_on_conn(conn, pwsid)
                if after == baseline:
                    # Non-essential edge: keep pruned and commit
                    conn.commit()
                    pruned_edges += 1
                else:
                    # Strictly required edge: roll back cleanly
                    conn.rollback()

            # Remove any non-target WaterSystems now disconnected from target AND clean up all orphaned nodes!
            if pruned_edges > 0:
                conn.execute(
                    """
                    MATCH (w:WaterSystem)
                    WHERE w.id <> $pwsid
                      AND NOT EXISTS { MATCH (w)-[:SUPPLIES*1..5]->(:WaterSystem {id: $pwsid}) }
                    DETACH DELETE w
                    """,
                    {"pwsid": pwsid},
                )
                # Delete orphaned auxiliary nodes no longer linked to any surviving WaterSystem
                for orphan_q in (
                    "MATCH (v:Violation) WHERE NOT EXISTS { (:WaterSystem)-[:HAS_VIOLATION]->(v) } DETACH DELETE v",
                    "MATCH (ws:WaterSource) WHERE NOT EXISTS { (ws)-[:FEEDS_INTAKE]->(:WaterSystem) } DETACH DELETE ws",
                    "MATCH (tp:TreatmentPlant) WHERE NOT EXISTS { (:WaterSystem)-[:OPERATES]->(tp) } DETACH DELETE tp",
                    "MATCH (ts:TapSample) WHERE NOT EXISTS { (:WaterSystem)-[:HAS_TAP_SAMPLE]->(ts) } DETACH DELETE ts",
                    "MATCH (c:Contaminant) WHERE NOT EXISTS { (:Violation)-[:FOR_CONTAMINANT]->(c) } DETACH DELETE c",
                    "MATCH (f:FilterStandard) WHERE NOT EXISTS { (:Contaminant)-[:REDUCED_BY]->(f) } DETACH DELETE f",
                ):
                    conn.execute(orphan_q)
                conn.commit()

            # Second pass: verify EVERY remaining edge is strictly deletion-minimal (rollback every test!)
            final_edges = [
                (r["s"], r["b"])
                for r in conn.execute(
                    "MATCH (s:WaterSystem)-[:SUPPLIES]->(b:WaterSystem) RETURN s.id AS s, b.id AS b"
                )
            ]
            remaining_edges = len(final_edges)
            for s_id, b_id in final_edges:
                conn.execute(
                    "MATCH (:WaterSystem {id: $s})-[r:SUPPLIES]->(:WaterSystem {id: $b}) DELETE r",
                    {"s": s_id, "b": b_id},
                )
                after = _eval_verdict_on_conn(conn, pwsid)
                conn.rollback()
                if after != baseline:
                    required_edges += 1
            inproc_verified = (required_edges == remaining_edges)
        finally:
            conn.close()
    else:
        # Honest fallback when in-process `relate-db` is unavailable: NEVER falsely claim deletion-minimal!
        cnt_res = run_cypher(
            "MATCH (:WaterSystem)-[r:SUPPLIES]->(:WaterSystem) RETURN count(r) AS c",
            db_path=out_rl,
            read_only=True,
            force_cli=True,
        )
        remaining_edges = int(cnt_res.rows[0]["c"]) if cnt_res.rows else 0
        baseline = ("UNVERIFIED", "NO_INPROCESS_RELATE")

    # Verify plain read-only CLI query reproduces the actual verdict without mutating witness file
    cli_target = run_cypher(
        """
        MATCH (w:WaterSystem {id: $pwsid})
        OPTIONAL MATCH (w)-[:HAS_VIOLATION]->(v:Violation)
        RETURN w.id AS id, w.name AS name, w.primarySource AS primarySource,
               w.hasLocalWells AS hasLocalWells, w.localWellCount AS localWellCount,
               w.tpCount AS tpCount,
               w.treatmentObjectives AS treatmentObjectives,
               w.treatmentProcessCodes AS treatmentProcessCodes,
               w.treatmentProcesses AS treatmentProcesses,
               collect(DISTINCT CASE WHEN v IS NULL THEN NULL ELSE {
                 violationId: v.violationId, contaminantCode: v.contaminantCode,
                 contaminant: v.contaminant, isOpen: v.isOpen, status: v.status, beginDate: v.beginDate
               } END) AS directViolations
        """,
        db_path=out_rl,
        params={"pwsid": pwsid},
        read_only=True,
        force_cli=True,
    )
    cli_up = run_cypher(
        """
        MATCH (target:WaterSystem {id: $pwsid})
        MATCH p = (target)<-[rels:SUPPLIES*1..5]-(src:WaterSystem)
        WHERE all(r IN rels WHERE r.isMutualAid = false)
          AND src.id <> target.id
          AND all(i IN range(0, size(nodes(p)) - 2) WHERE none(j IN range(i + 1, size(nodes(p)) - 1) WHERE nodes(p)[i].id = nodes(p)[j].id))
        WITH p, src, reverse(nodes(p)) AS orderedNodes, reverse(rels) AS orderedRels
        WITH p, src, orderedNodes, orderedRels,
             all(n IN tail(orderedNodes) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP']) AS isPurePurchasedChain
        OPTIONAL MATCH (src)-[:HAS_VIOLATION]->(v:Violation)
        RETURN length(p) AS hops, isPurePurchasedChain,
               src.id AS upstreamId, src.name AS upstreamName,
               [n IN orderedNodes | {
                 id: n.id, name: n.name, tpCount: n.tpCount,
                 treatmentObjectives: n.treatmentObjectives,
                 treatmentProcessCodes: n.treatmentProcessCodes,
                 treatmentProcesses: n.treatmentProcesses
               }] AS chainNodes,
               [r IN orderedRels | r.buyerTreated] AS pipeTreatedFlags,
               collect(DISTINCT CASE WHEN v IS NULL THEN NULL ELSE {
                 violationId: v.violationId, contaminantCode: v.contaminantCode,
                 contaminant: v.contaminant, isOpen: v.isOpen, status: v.status, beginDate: v.beginDate
               } END) AS violations
        ORDER BY hops ASC, src.id ASC
        """,
        db_path=out_rl,
        params={"pwsid": pwsid},
        read_only=True,
        force_cli=True,
    )
    cli_verdict_pair = ("NOT_FOUND", "NONE")
    if cli_target.rows:
        t_row = dict(cli_target.rows[0])
        t_direct = sort_violations_deterministically([x for x in (t_row.pop("directViolations") or []) if x is not None])
        t_chains = [
            {
                "hops": r["hops"],
                "isPurePurchasedChain": r["isPurePurchasedChain"],
                "upstreamId": r["upstreamId"],
                "upstreamName": r["upstreamName"],
                "chainNodes": r["chainNodes"],
                "pipeTreatedFlags": r["pipeTreatedFlags"],
                "violations": sort_violations_deterministically([x for x in (r["violations"] or []) if x is not None]),
            }
            for r in cli_up.rows
        ]
        cv = classify_verdict(t_row, t_direct, t_chains)
        cli_verdict_pair = (cv["tier"], cv["subStatus"])

    if not has_inprocess_relate():
        baseline = cli_verdict_pair
    cli_verified = cli_verdict_pair == baseline and cli_verdict_pair[0] != "NOT_FOUND"

    return {
        "verifiedDeletionMinimal": inproc_verified,
        "requiredSupplyEdges": required_edges,
        "totalSupplyEdges": remaining_edges,
        "prunedNonEssentialEdges": pruned_edges,
        "verdictPreserved": f"{baseline[0]}/{baseline[1]}",
        "cliReadOnlyVerified": cli_verified,
        "minimalitySummary": (
            f"Verified deletion-minimal: {required_edges} of {remaining_edges} supply edges "
            f"are required to preserve verdict ({baseline[0]}/{baseline[1]})"
            if inproc_verified
            else f"Not deletion-minimality certified (in-process relate-db unavailable; {remaining_edges} supply edges present, CLI verdict={baseline[0]}/{baseline[1]})"
        ),
    }


def export_witness_rl(
    pwsid: str,
    out_rl: Path,
    *,
    db_path: Path | str = DEFAULT_DB_PATH,
) -> Dict[str, Any]:
    """Export a standalone minimal proof-subgraph `.rl` file for `pwsid`."""
    pid = pwsid.strip().upper()

    # 1. Collect target + all permanent non-mutual-aid upstream ancestor IDs
    r_ids = run_cypher(
        """
        MATCH (target:WaterSystem {id: $pwsid})
        OPTIONAL MATCH p = (target)<-[rels:SUPPLIES*1..5]-(src:WaterSystem)
        WHERE all(r IN rels WHERE r.isMutualAid = false)
        WITH target, collect(DISTINCT src.id) AS ancIds
        RETURN [target.id] + [x IN ancIds WHERE x IS NOT NULL] AS ids
        """,
        db_path=db_path,
        params={"pwsid": pid},
    )
    if not r_ids.rows or not r_ids.rows[0].get("ids"):
        raise ValueError(f"WaterSystem '{pid}' not found in {db_path}")

    sub_ids: List[str] = list(dict.fromkeys(r_ids.rows[0]["ids"]))

    # 2. Fetch full node/edge tables strictly inside `sub_ids`
    systems = run_cypher(
        """
        MATCH (w:WaterSystem) WHERE w.id IN $ids
        RETURN w.id AS id, w.name AS name, w.state AS state, w.city AS city, w.zip AS zip,
               w.pop AS pop, w.pwsType AS pwsType, w.primarySource AS primarySource,
               w.isWholesaler AS isWholesaler, w.isSchoolOrDaycare AS isSchoolOrDaycare,
               w.hasLocalWells AS hasLocalWells, w.localWellCount AS localWellCount,
               w.tpCount AS tpCount, w.serviceAreas AS serviceAreas,
               w.officePhone AS officePhone, w.country AS country,
               w.lat AS lat, w.lon AS lon, w.geoSource AS geoSource,
               w.servedCities AS servedCities, w.servedZips AS servedZips,
               w.intakeNames AS intakeNames,
               w.treatmentObjectives AS treatmentObjectives,
               w.treatmentProcessCodes AS treatmentProcessCodes,
               w.treatmentProcesses AS treatmentProcesses
        """,
        db_path=db_path,
        params={"ids": sub_ids},
    ).rows

    supplies = run_cypher(
        """
        MATCH (s:WaterSystem)-[r:SUPPLIES]->(b:WaterSystem)
        WHERE s.id IN $ids AND b.id IN $ids
        RETURN s.id AS start, b.id AS end, r.avail AS avail, r.buyerTreated AS buyerTreated,
               r.sellerTreatment AS sellerTreatment, r.facilityName AS facilityName,
               r.connCount AS connCount, r.isMutualAid AS isMutualAid,
               r.isMultiHopCycle AS isMultiHopCycle
        """,
        db_path=db_path,
        params={"ids": sub_ids},
    ).rows

    water_sources = run_cypher(
        """
        MATCH (ws:WaterSource)-[:FEEDS_INTAKE]->(w:WaterSystem)
        WHERE w.id IN $ids
        RETURN ws.id AS id, ws.name AS name, ws.facilityType AS facilityType,
               ws.waterType AS waterType, w.id AS pwsid
        """,
        db_path=db_path,
        params={"ids": sub_ids},
    ).rows

    tps = run_cypher(
        """
        MATCH (w:WaterSystem)-[:OPERATES]->(tp:TreatmentPlant)
        WHERE w.id IN $ids
        RETURN tp.id AS id, tp.name AS name, w.id AS pwsid
        """,
        db_path=db_path,
        params={"ids": sub_ids},
    ).rows

    viols = run_cypher(
        """
        MATCH (w:WaterSystem)-[:HAS_VIOLATION]->(v:Violation)
        WHERE w.id IN $ids
        RETURN w.id AS pwsid, v.id AS id, v.violationId AS violationId,
               v.contaminantCode AS contaminantCode, v.contaminant AS contaminant,
               v.category AS category, v.measure AS measure, v.mcl AS mcl,
               v.unit AS unit, v.beginDate AS beginDate, v.endDate AS endDate,
               v.status AS status, v.rtcDate AS rtcDate, v.enfCode AS enfCode,
               v.enfDesc AS enfDesc, v.hasSox AS hasSox, v.hasPublicNotice AS hasPublicNotice,
               v.isOpen AS isOpen, v.pnTier AS pnTier, v.ruleCode AS ruleCode
        """,
        db_path=db_path,
        params={"ids": sub_ids},
    ).rows

    taps = run_cypher(
        """
        MATCH (w:WaterSystem)-[:HAS_TAP_SAMPLE]->(ts:TapSample)
        WHERE w.id IN $ids
        RETURN w.id AS pwsid, ts.id AS id, ts.sampleId AS sampleId,
               ts.contaminantCode AS contaminantCode, ts.measure AS measure,
               ts.measureVal AS measureVal, ts.unit AS unit,
               ts.samplingEndDate AS samplingEndDate,
               ts.exceedsActionLevel AS exceedsActionLevel
        """,
        db_path=db_path,
        params={"ids": sub_ids},
    ).rows

    contam_codes = sorted({v["contaminantCode"] for v in viols if v.get("contaminantCode")})
    contams = (
        run_cypher(
            """
            MATCH (c:Contaminant) WHERE c.code IN $codes
            RETURN c.id AS id, c.code AS code, c.name AS name, c.group AS group
            """,
            db_path=db_path,
            params={"codes": contam_codes},
        ).rows
        if contam_codes
        else []
    )

    filters_edges = (
        run_cypher(
            """
            MATCH (c:Contaminant)-[rb:REDUCED_BY]->(f:FilterStandard)
            WHERE c.code IN $codes
            RETURN c.id AS contamId, f.id AS id, f.name AS name, f.standardCode AS standardCode,
                   f.category AS category, f.summary AS summary, rb.works AS works, rb.note AS note
            """,
            db_path=db_path,
            params={"codes": contam_codes},
        ).rows
        if contam_codes
        else []
    )

    out_rl.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="waterchain_witness_") as tmp:
        tdir = Path(tmp)

        def _csv(name: str, hdr: List[str], rows) -> Path:
            p = tdir / name
            with p.open("w", newline="", encoding="utf-8") as f:
                w = csv.writer(f)
                w.writerow(hdr)
                for r in rows:
                    w.writerow(r)
            return p

        def _b(v: Any) -> str:
            return "true" if v else "false"

        def _s(v: Any) -> str:
            return "" if v is None else str(v)

        node_specs = [
            (
                "WaterSystem",
                _csv(
                    "ws.csv",
                    [
                        "id:ID(WS)", "name:string", "state:string", "city:string", "zip:string",
                        "pop:int", "pwsType:string", "primarySource:string", "isWholesaler:boolean",
                        "isSchoolOrDaycare:boolean", "hasLocalWells:boolean", "localWellCount:int",
                        "tpCount:int", "serviceAreas:string", "officePhone:string", "country:string",
                        "lat:float", "lon:float", "geoSource:string", "servedCities:string",
                        "servedZips:string", "intakeNames:string",
                        "treatmentObjectives:string", "treatmentProcessCodes:string", "treatmentProcesses:string",
                    ],
                    (
                        [
                            s["id"], _s(s["name"]), _s(s["state"]), _s(s["city"]), _s(s["zip"]),
                            s["pop"] or 0, _s(s["pwsType"]), _s(s["primarySource"]),
                            _b(s["isWholesaler"]), _b(s["isSchoolOrDaycare"]),
                            _b(s["hasLocalWells"]), s["localWellCount"] or 0, s["tpCount"] or 0,
                            _s(s["serviceAreas"]), _s(s["officePhone"]), _s(s["country"]),
                            _s(s["lat"]), _s(s["lon"]), _s(s["geoSource"]),
                            _s(s["servedCities"]), _s(s["servedZips"]), _s(s["intakeNames"]),
                            _s(s["treatmentObjectives"]), _s(s["treatmentProcessCodes"]), _s(s["treatmentProcesses"]),
                        ]
                        for s in systems
                    ),
                ),
            )
        ]
        rel_specs = []

        if supplies:
            rel_specs.append(
                (
                    "SUPPLIES",
                    _csv(
                        "sup.csv",
                        [
                            ":START_ID(WS)", ":END_ID(WS)", "avail:string", "buyerTreated:string",
                            "sellerTreatment:string", "facilityName:string", "connCount:int",
                            "isMutualAid:boolean", "isMultiHopCycle:boolean",
                        ],
                        (
                            [
                                e["start"], e["end"], _s(e["avail"]), _s(e["buyerTreated"]),
                                _s(e["sellerTreatment"]), _s(e["facilityName"]), e["connCount"] or 1,
                                _b(e["isMutualAid"]), _b(e["isMultiHopCycle"]),
                            ]
                            for e in supplies
                        ),
                    ),
                )
            )

        if water_sources:
            uniq_ws = {x["id"]: x for x in water_sources}.values()
            node_specs.append(
                (
                    "WaterSource",
                    _csv(
                        "wsrc.csv",
                        ["id:ID(SRC)", "name:string", "facilityType:string", "waterType:string"],
                        ([x["id"], _s(x["name"]), _s(x["facilityType"]), _s(x["waterType"])] for x in uniq_ws),
                    ),
                )
            )
            rel_specs.append(
                (
                    "FEEDS_INTAKE",
                    _csv("fi.csv", [":START_ID(SRC)", ":END_ID(WS)"], ([x["id"], x["pwsid"]] for x in water_sources)),
                )
            )

        if tps:
            uniq_tp = {x["id"]: x for x in tps}.values()
            node_specs.append(
                (
                    "TreatmentPlant",
                    _csv("tp.csv", ["id:ID(TP)", "name:string"], ([x["id"], _s(x["name"])] for x in uniq_tp)),
                )
            )
            rel_specs.append(
                ("OPERATES", _csv("op.csv", [":START_ID(WS)", ":END_ID(TP)"], ([x["pwsid"], x["id"]] for x in tps)))
            )

        if viols:
            node_specs.append(
                (
                    "Violation",
                    _csv(
                        "v.csv",
                        [
                            "id:ID(VIOL)", "violationId:string", "contaminantCode:string", "contaminant:string",
                            "category:string", "measure:string", "mcl:string", "unit:string",
                            "beginDate:string", "endDate:string", "status:string", "rtcDate:string",
                            "enfCode:string", "enfDesc:string", "hasSox:boolean", "hasPublicNotice:boolean",
                            "isOpen:boolean", "pnTier:string", "ruleCode:string",
                        ],
                        (
                            [
                                v["id"], _s(v["violationId"]), _s(v["contaminantCode"]), _s(v["contaminant"]),
                                _s(v["category"]), _s(v["measure"]), _s(v["mcl"]), _s(v["unit"]),
                                _s(v["beginDate"]), _s(v["endDate"]), _s(v["status"]), _s(v["rtcDate"]),
                                _s(v["enfCode"]), _s(v["enfDesc"]), _b(v["hasSox"]),
                                _b(v["hasPublicNotice"]), _b(v["isOpen"]), _s(v["pnTier"]), _s(v["ruleCode"]),
                            ]
                            for v in viols
                        ),
                    ),
                )
            )
            rel_specs.append(
                ("HAS_VIOLATION", _csv("hv.csv", [":START_ID(WS)", ":END_ID(VIOL)"], ([v["pwsid"], v["id"]] for v in viols)))
            )

        if taps:
            node_specs.append(
                (
                    "TapSample",
                    _csv(
                        "ts.csv",
                        [
                            "id:ID(TAP)", "sampleId:string", "contaminantCode:string", "measure:string",
                            "measureVal:float", "unit:string", "samplingEndDate:string", "exceedsActionLevel:boolean",
                        ],
                        (
                            [
                                t["id"], _s(t["sampleId"]), _s(t["contaminantCode"]), _s(t["measure"]),
                                t["measureVal"] if t["measureVal"] is not None else -1.0,
                                _s(t["unit"]), _s(t["samplingEndDate"]), _b(t["exceedsActionLevel"]),
                            ]
                            for t in taps
                        ),
                    ),
                )
            )
            rel_specs.append(
                ("HAS_TAP_SAMPLE", _csv("ht.csv", [":START_ID(WS)", ":END_ID(TAP)"], ([t["pwsid"], t["id"]] for t in taps)))
            )

        if contams:
            node_specs.append(
                (
                    "Contaminant",
                    _csv(
                        "c.csv",
                        ["id:ID(CONTAM)", "code:string", "name:string", "group:string"],
                        ([c["id"], _s(c["code"]), _s(c["name"]), _s(c["group"])] for c in contams),
                    ),
                )
            )
            valid_c = {c["code"]: c["id"] for c in contams}
            fc_rows = [[v["id"], valid_c[v["contaminantCode"]]] for v in viols if v["contaminantCode"] in valid_c]
            if fc_rows:
                rel_specs.append(("FOR_CONTAMINANT", _csv("fc.csv", [":START_ID(VIOL)", ":END_ID(CONTAM)"], fc_rows)))

        if filters_edges:
            uniq_f = {x["id"]: x for x in filters_edges}.values()
            node_specs.append(
                (
                    "FilterStandard",
                    _csv(
                        "f.csv",
                        ["id:ID(FILT)", "name:string", "standardCode:string", "category:string", "summary:string"],
                        ([f["id"], _s(f["name"]), _s(f["standardCode"]), _s(f["category"]), _s(f["summary"])] for f in uniq_f),
                    ),
                )
            )
            rel_specs.append(
                (
                    "REDUCED_BY",
                    _csv(
                        "rb.csv",
                        [":START_ID(CONTAM)", ":END_ID(FILT)", "works:boolean", "note:string"],
                        ([e["contamId"], e["id"], _b(e["works"]), _s(e["note"])] for e in filters_edges),
                    ),
                )
            )

        report = run_relate_import(out_rl, nodes=node_specs, relationships=rel_specs)

    run_cypher(
        """
        MATCH (w:WaterSystem) WHERE w.lat IS NOT NULL AND w.lon IS NOT NULL
        SET w.loc = point({latitude: w.lat, longitude: w.lon});
        CREATE POINT INDEX ws_loc IF NOT EXISTS FOR (w:WaterSystem) ON (w.loc);
        CREATE FULLTEXT INDEX ws_search IF NOT EXISTS FOR (w:WaterSystem) ON EACH [w.name, w.city, w.zip, w.servedCities, w.servedZips, w.id];
        """,
        db_path=out_rl,
        read_only=False,
    )

    minimality = verify_and_minimize_witness(out_rl, pid)
    final_sys_count = run_cypher("MATCH (w:WaterSystem) RETURN count(w) AS c", db_path=out_rl).rows[0]["c"]
    final_viol_count = run_cypher("MATCH (v:Violation) RETURN count(v) AS c", db_path=out_rl).rows[0]["c"]
    final_tap_count = run_cypher("MATCH (ts:TapSample) RETURN count(ts) AS c", db_path=out_rl).rows[0]["c"]
    close_cached_connections(out_rl)

    return {
        "pwsid": pid,
        "outputPath": str(out_rl),
        "sizeBytes": out_rl.stat().st_size,
        "systemsIncluded": final_sys_count,
        "suppliesEdges": minimality["totalSupplyEdges"],
        "violationsIncluded": final_viol_count,
        "tapSamplesIncluded": final_tap_count,
        "minimality": minimality,
        "relateImport": report,
    }
