"""Extract a tiny (~80 KB) real-EPA fast-boot seed subgraph from waterchain-wasm.json.gz.

Used by the browser Web Worker for instant (<300 ms) Stage-1 Relate WASM interactivity
on all showcase cases, Detroit/GLWA's complete 115-town cascade, and top pop=0 hubs
while Stage-2 hydrates the complete 50-state 17,196-system graph in the background.
"""

from __future__ import annotations

import collections
import gzip
import json
from pathlib import Path

from waterchain.relate_runner import REPO_ROOT

SEED_SYSTEMS = [
    "TX1050002",  # City of Kyle, TX (2-hop TTHM)
    "TX1050149",  # GBRA IH-35 (pop=0)
    "TX1050001",  # City of San Marcos, TX
    "MI0002838",  # Great Lakes Water Authority (pop=0 -> 115 towns, 3.51M pop)
    "MI0006160",  # Southfield, MI
    "MI0002310",  # Flint, MI (independent backup via Genesee -> Karegnondi)
    "MI0002615",  # Genesee County Water System
    "MI0003563",  # Karegnondi Water Authority (SW origin keeping Flint + Hurley + McLaren alive!)
    "MI0070003",  # Hurley Medical Center
    "MI0070006",  # McLaren Flint Hospital
    "CA3410010",  # Cal Am Suburban Rosemont, CA (OPEN upstream Lead/Copper + local PB90=0)
    "CA3410704",  # SCWA Mather-Sunrise
    "CA3410029",  # SCWA Laguna/Vineyard
    "NY2212214",  # Fort Drum, NY (Re-treated context-only)
    "NY2230013",  # DANC
    "NY2202346",  # Watertown City, NY
    "TX1010013",  # City of Houston, TX (own-source supplemental trap)
    "TX0840153",  # Gulf Coast Water Authority TX City (pop=0)
    "TX0200497",  # Brazosport Water Authority (pop=0)
    "OR4100580",  # North Clackamas County Water Commission (pop=0)
    "TX0150562",  # Water Exploration Stein Roger Well Field (pop=0 -> San Antonio)
    "CA1910087",  # Metropolitan Water Dist. of So. Cal. (major outage hub)
    "IL0316000",  # City of Chicago (major outage hub)
    "IL1430500",  # Mapleton IL (['N','U'] UNKNOWN treatment trap)
    "NY1400422",  # Buffalo Water Authority (major self-supplied city!)
    "NY1400443",  # ECWA Direct (Buffalo metro wholesale)
    "AZ0407090",  # Chandler, City of (major self-supplied city!)
    "NY7003493",  # New York City (8.27M pop, CN boroughs)
    "CA3810011",  # San Francisco PUC (848k pop, CN city-county)
    "IL1650250",  # Verdict-vs-primaryChain parity test case
    "MO2010780",  # Verdict-vs-primaryChain parity test case
    "NJ1431001",  # 3-cycle node-simple path test case
    "TX0840003",  # City of Galveston TX (verified TARGETED_TREATMENT: Polyphosphate vs LCR)
    "MD0130002",  # Howard County MD (false-'Y' trap: tpCount=0)
    "SC0820002",  # BCWSA Sangaree SC (resolved former-UNKNOWN: tpCount=0)
    "TX0840007",  # League City TX (PARTIAL_PIPE_TREATMENT)
    "FL4130871",  # Miami-Dade MDWASA (PFOS 33.0 ppt in EPA UCMR 5)
    "GA1210002",  # College Park GA (untested PFAS blindspot <- East Point PFOA 9.3 ppt)
    "KY0241001",  # Fort Campbell KY (untested PFAS blindspot <- Fort Campbell WS PFHxS 33.6 ppt)
    "WA5342250",  # Kirkland, WA (Seattle Public Utilities -> Cedar & Tolt Rivers)
    "WA5305575",  # Bellevue, WA (Seattle Public Utilities -> Cedar & Tolt Rivers)
    "WA5371650",  # Redmond, WA (Seattle Public Utilities + local EPA UCMR 5 PFAS)
    "WA5377050",  # Seattle Public Utilities (25-town Puget Sound hub)
]


def build_fast_seed(
    full_gz: Path = REPO_ROOT / "web" / "public" / "data" / "waterchain-wasm.json.gz",
    out_json: Path = REPO_ROOT / "web" / "public" / "data" / "waterchain-fast.json",
) -> dict:
    with gzip.open(full_gz, "rt", encoding="utf-8") as f:
        full = json.load(f)

    fwd = collections.defaultdict(list)
    rev = collections.defaultdict(list)
    for e in full["supplies"]:
        fwd[e["start"]].append(e["end"])
        rev[e["end"]].append(e["start"])

    keep: set[str] = set(SEED_SYSTEMS)

    # Include all upstream ancestors (up to 5 hops) of every seed system
    for s in list(SEED_SYSTEMS):
        seen_up = {s}
        q = collections.deque([(s, 0)])
        while q:
            u, d = q.popleft()
            if d >= 5:
                continue
            for p in rev.get(u, []):
                keep.add(p)
                if p not in seen_up:
                    seen_up.add(p)
                    q.append((p, d + 1))

    # Include complete downstream subtrees (up to 5 hops) for GLWA + top pop=0 & major outage hubs
    for hub in (
        "MI0002838",
        "CA1910087",
        "IL0316000",
        "TX0840153",
        "TX0200497",
        "OR4100580",
        "TX1050001",
        "CA3410029",
        "NY2202346",
        "TX0150562",
    ):
        seen_dn = {hub}
        q = collections.deque([(hub, 0)])
        while q:
            u, d = q.popleft()
            if d >= 5:
                continue
            for nxt in fwd.get(u, []):
                keep.add(nxt)
                if nxt not in seen_dn:
                    seen_dn.add(nxt)
                    q.append((nxt, d + 1))
                # Also keep full upstream backup chains of downstream towns so surviving-reachability matches 100%!
                up_q = collections.deque([(nxt, 0)])
                seen_b = {nxt}
                while up_q:
                    bu, bd = up_q.popleft()
                    if bd >= 3:
                        continue
                    for alt in rev.get(bu, []):
                        keep.add(alt)
                        if alt not in seen_b:
                            seen_b.add(alt)
                            up_q.append((alt, bd + 1))

    ws = [w for w in full["waterSystems"] if w["id"] in keep]
    sup = [e for e in full["supplies"] if e["start"] in keep and e["end"] in keep]
    emerg = [e for e in full.get("emergencyBackups", []) if e["start"] in keep and e["end"] in keep]
    hv = [x for x in full["hasViolation"] if x[0] in keep]
    v_ids = {x[1] for x in hv}
    viols = [v for v in full["violations"] if v["id"] in v_ids]
    fc = [x for x in full["forContaminant"] if x[0] in v_ids]
    fi = [x for x in full["feedsIntake"] if x[1] in keep]
    src_ids = {x[0] for x in fi}
    srcs = [s for s in full["waterSources"] if s["id"] in src_ids]
    op = [x for x in full["operates"] if x[0] in keep]
    tp_ids = {x[1] for x in op}
    tps = [t for t in full["treatmentPlants"] if t["id"] in tp_ids]
    htp = [x for x in full.get("hasTreatmentProcess", []) if x[0] in keep]
    tprocs = full.get("treatmentProcesses", [])
    ht = [x for x in full["hasTapSample"] if x[0] in keep]
    ts_ids = {x[1] for x in ht}
    taps = [t for t in full["tapSamples"] if t["id"] in ts_ids]

    sa_edges = [x for x in full.get("servesArea", []) if x[0] in keep]
    sa_ids = {x[1] for x in sa_edges}
    sas = [s for s in full.get("serviceAreas", []) if s["id"] in sa_ids]
    cov_edges = [x for x in full.get("covers", []) if x[1] in sa_ids]
    tile_keys = {x[0] for x in cov_edges}
    tiles = [t for t in full.get("spatialTiles", []) if t["key"] in tile_keys]

    payload = {
        "version": 2,
        "seedOnly": True,
        "submissionQuarter": full["submissionQuarter"],
        "country": full["country"],
        "sourceHashes": full["sourceHashes"],
        "waterSystems": ws,
        "supplies": sup,
        "emergencyBackups": emerg,
        "waterSources": srcs,
        "feedsIntake": fi,
        "treatmentPlants": tps,
        "operates": op,
        "treatmentProcesses": tprocs,
        "hasTreatmentProcess": htp,
        "violations": viols,
        "hasViolation": hv,
        "forContaminant": fc,
        "tapSamples": taps,
        "hasTapSample": ht,
        "contaminants": full["contaminants"],
        "filterStandards": full["filterStandards"],
        "reducedBy": full["reducedBy"],
        "serviceAreas": sas,
        "servesArea": sa_edges,
        "spatialTiles": tiles,
        "covers": cov_edges,
    }
    out_json.parent.mkdir(parents=True, exist_ok=True)
    out_json.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    return {
        "systems": len(ws),
        "supplies": len(sup),
        "violations": len(viols),
        "waterSources": len(srcs),
        "serviceAreas": len(sas),
        "spatialTiles": len(tiles),
        "sizeBytes": out_json.stat().st_size,
    }


if __name__ == "__main__":
    print(json.dumps(build_fast_seed(), indent=2))
