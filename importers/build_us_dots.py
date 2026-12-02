"""Generate compact 5-byte/point verdict-aligned binary `web/public/data/us-dots.bin`.

Format (`WCD2`):
  - 24-byte header: magic `WCD2` (4B) + uint32 count + 4 float32 (lonMin, lonSpan, latMin, latSpan)
  - `count` records of 5 bytes (`<HHB`): uint16 quantized lon, uint16 quantized lat, uint8 verdict category
    (used BOTH for color AND MapLibre `circle-sort-key` so higher-severity alerts draw on top!)
    - 4 = Red   (#C93326): Open Direct Violation OR Hidden Upstream Untreated
    - 3 = Amber (#B8650A): Resolved Direct Violation, Unknown (partial-pipe), OR PFAS > 2024 MCL
    - 2 = Green (#157E53): Verified Targeted Downstream Re-Treatment / Supplemental Context
    - 1 = Blue  (#0F6FB8): Clean 2022-2026 (No Recorded Health Violations or PFAS Exceedance)
"""

from __future__ import annotations

import struct
from pathlib import Path
from typing import Dict

from waterchain.relate_runner import DEFAULT_DB_PATH, REPO_ROOT, run_cypher
from waterchain.verdict import classify_verdict, sort_violations_deterministically

LON_MIN, LON_SPAN = -180.0, 360.0  # Full global span: includes Guam (+144.8E), CNMI (+145.8E), AK, HI, CONUS, PR, VI
LAT_MIN, LAT_SPAN = -20.0, 95.0    # Full US-territory span: includes American Samoa (-14.3S) through northern Alaska (+71.3N)


def build_verdict_dots_bin(
    db_path: Path = DEFAULT_DB_PATH,
    out_path: Path = REPO_ROOT / "web" / "public" / "data" / "us-dots.bin",
) -> Dict[str, int]:
    q = """
    MATCH (target:WaterSystem)
    OPTIONAL MATCH (target)-[:HAS_VIOLATION]->(dv:Violation)
    WITH target, collect(DISTINCT CASE WHEN dv IS NULL THEN NULL ELSE {
      violationId: dv.violationId, contaminantCode: dv.contaminantCode, contaminant: dv.contaminant,
      isOpen: dv.isOpen, status: dv.status, beginDate: dv.beginDate
    } END) AS directViolations
    OPTIONAL MATCH p = (target)<-[rels:SUPPLIES*1..5]-(src:WaterSystem)
    WHERE all(r IN rels WHERE r.isMutualAid = false) AND src.id <> target.id
      AND all(i IN range(0, size(nodes(p))-2) WHERE none(j IN range(i+1, size(nodes(p))-1) WHERE nodes(p)[i].id = nodes(p)[j].id))
    WITH target, directViolations, p, src,
         CASE WHEN p IS NULL THEN [] ELSE reverse(nodes(p)) END AS ord,
         CASE WHEN p IS NULL THEN [] ELSE reverse(rels) END AS ordRels
    OPTIONAL MATCH (src)-[:HAS_VIOLATION]->(uv:Violation)
    WITH target, directViolations, p, src, ord, ordRels,
         collect(DISTINCT CASE WHEN uv IS NULL THEN NULL ELSE {
           violationId: uv.violationId, contaminantCode: uv.contaminantCode, contaminant: uv.contaminant,
           isOpen: uv.isOpen, status: uv.status, beginDate: uv.beginDate
         } END) AS uviols
    WITH target, directViolations,
         collect(CASE WHEN src IS NULL THEN NULL ELSE {
           hops: length(p),
           isPurePurchasedChain: all(n IN tail(ord) WHERE n.primarySource IN ['SWP','GWP','GUP']),
           upstreamId: src.id, upstreamName: src.name,
           pipeTreatedFlags: [r IN ordRels | r.buyerTreated],
           chainNodes: [n IN ord | {
             id: n.id, name: n.name, tpCount: n.tpCount, primarySource: n.primarySource, intakeNames: n.intakeNames, pop: n.pop,
             treatmentObjectives: n.treatmentObjectives, treatmentProcessCodes: n.treatmentProcessCodes, treatmentProcesses: n.treatmentProcesses,
             pfasAbove2024Mcl: n.pfasAbove2024Mcl, pfasSummary: n.pfasSummary
           }],
           violations: uviols
         } END) AS chains
    RETURN target.id AS id, target.name AS name, target.primarySource AS primarySource,
           target.lat AS lat, target.lon AS lon,
           target.tpCount AS tpCount, target.hasLocalWells AS hasLocalWells, target.localWellCount AS localWellCount,
           target.treatmentObjectives AS treatmentObjectives, target.treatmentProcessCodes AS treatmentProcessCodes,
           target.treatmentProcesses AS treatmentProcesses,
           target.pfasTested AS pfasTested, target.pfasAbove2024Mcl AS pfasAbove2024Mcl, target.pfasSummary AS pfasSummary,
           directViolations, chains
    """
    rows = run_cypher(q, db_path=db_path).rows
    counts = {1: 0, 2: 0, 3: 0, 4: 0}
    records = bytearray()
    valid = 0
    for r in rows:
        lat, lon = r.get("lat"), r.get("lon")
        if lat is None or lon is None:
            continue
        direct = [x for x in (r["directViolations"] or []) if x is not None]
        chains = []
        for ch in (r["chains"] or []):
            if ch is None:
                continue
            ch["violations"] = sort_violations_deterministically(
                [x for x in (ch["violations"] or []) if x is not None]
            )
            chains.append(ch)
        v = classify_verdict(r, direct, chains)
        sev = v["severity"]
        tier = v["tier"]
        if sev == "alert":
            cat = 4  # Red: Open Direct OR Hidden Upstream Untreated
        elif sev == "amber":
            cat = 3  # Amber: Resolved Direct OR Unknown (partial-pipe)
        else:
            has_pfas_caution = bool(r.get("pfasAbove2024Mcl")) or (
                not r.get("pfasTested")
                and any(
                    ch.get("isPurePurchasedChain")
                    and any(n.get("pfasAbove2024Mcl") for n in (ch.get("chainNodes") or [])[:-1])
                    for ch in chains
                )
            )
            if has_pfas_caution:
                cat = 3  # Amber: PFAS > 2024 MCL
            elif tier == "UPSTREAM_RETREATED_OR_SUPPLEMENTAL":
                cat = 2  # Green: Verified Targeted Re-Treatment / Supplemental
            else:
                cat = 1  # Hydro Blue: Clean 2022-2026 water
        counts[cat] += 1
        qx = max(0, min(65535, int(round((float(lon) - LON_MIN) / LON_SPAN * 65535.0))))
        qy = max(0, min(65535, int(round((float(lat) - LAT_MIN) / LAT_SPAN * 65535.0))))
        records.extend(struct.pack("<HHB", qx, qy, cat))
        valid += 1

    header = struct.pack("<4sIffff", b"WCD2", valid, LON_MIN, LON_SPAN, LAT_MIN, LAT_SPAN)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(header + bytes(records))
    return {
        "total": valid,
        "red": counts[4],
        "amber": counts[3],
        "green": counts[2],
        "blue": counts[1],
        "bytes": 24 + len(records),
    }


if __name__ == "__main__":
    print(build_verdict_dots_bin())
