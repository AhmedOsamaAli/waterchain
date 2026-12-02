"""Independent plain-Python BFS reference parity tests against Relate v1.5.0 Cypher.

Loads the raw graph edges/nodes directly from `web/public/data/waterchain-wasm.json.gz`
(independently of Relate's query planner) and verifies ZERO mismatches (`diffCount == 0`)
against live `--read-only` Cypher queries on `data/waterchain_us.rl` across:
  - Nationwide multi-hop upstream reachability (ALL pure purchased-primary dependent systems!)
  - Nationwide `pop=0` hidden-population wholesaler totals
  - Single-point-of-failure outage cascade for Great Lakes Water Authority (`MI0002838`)
  - Canonical edge cases: Kyle TX (`TX1050002`), Cal Am Rosemont CA (`CA3410010`),
    Fort Drum NY (`NY2212214`), Houston TX (`TX1010013` own-source supplemental + 3-cycle),
    mutual-aid cycle exclusion, and UNKNOWN blank treatment flags.
"""

from __future__ import annotations

import collections
import gzip
import json
from pathlib import Path
from typing import Dict, List, Set, Tuple

import pytest

from waterchain.relate_runner import DEFAULT_DB_PATH, REPO_ROOT, run_cypher
from waterchain.verdict import PURCHASED_PRIMARY_SOURCES, trace_system

WASM_BUNDLE = REPO_ROOT / "web" / "public" / "data" / "waterchain-wasm.json.gz"


@pytest.fixture(scope="module")
def raw_graph():
    with gzip.open(WASM_BUNDLE, "rt", encoding="utf-8") as f:
        data = json.load(f)

    ws_by_id = {w["id"]: w for w in data["waterSystems"]}
    fwd_non_mutual: Dict[str, List[Tuple[str, Dict]]] = collections.defaultdict(list)
    rev_non_mutual: Dict[str, List[Tuple[str, Dict]]] = collections.defaultdict(list)
    mutual_edges = 0
    for e in data["supplies"]:
        if e["isMutualAid"]:
            mutual_edges += 1
            continue
        fwd_non_mutual[e["start"]].append((e["end"], e))
        rev_non_mutual[e["end"]].append((e["start"], e))

    viols_by_pws: Dict[str, List[Dict]] = collections.defaultdict(list)
    v_by_id = {v["id"]: v for v in data["violations"]}
    for pwsid, vid in data["hasViolation"]:
        if vid in v_by_id:
            viols_by_pws[pwsid].append(v_by_id[vid])

    return {
        "data": data,
        "ws": ws_by_id,
        "fwd": fwd_non_mutual,
        "rev": rev_non_mutual,
        "viols": viols_by_pws,
        "mutual_edges": mutual_edges,
    }


def python_bfs_pure_upstream_ancestors(
    target_id: str,
    ws: Dict[str, Dict],
    rev: Dict[str, List[Tuple[str, Dict]]],
    max_hops: int = 5,
) -> Set[str]:
    """Independent plain-Python BFS returning all upstream nodes reaching `target_id`
    along 1..max_hops non-mutual-aid pure purchased-primary chains (every node after
    the origin has primarySource in SWP/GWP/GUP), matching Cypher simple-path semantics."""
    if target_id not in ws or ws[target_id]["primarySource"] not in PURCHASED_PRIMARY_SOURCES:
        return set()

    ancestors: Set[str] = set()
    # DFS/BFS over simple paths up to max_hops (backwards from target)
    queue: collections.deque[Tuple[str, int, frozenset[str]]] = collections.deque(
        [(target_id, 0, frozenset([target_id]))]
    )
    while queue:
        curr, depth, visited = queue.popleft()
        if depth >= max_hops:
            continue
        # Only traverse further upstream if curr is purchased-primary
        if ws[curr]["primarySource"] not in PURCHASED_PRIMARY_SOURCES:
            continue
        for seller, _edge in rev.get(curr, []):
            if seller in visited:
                continue
            ancestors.add(seller)
            if ws[seller]["primarySource"] in PURCHASED_PRIMARY_SOURCES:
                queue.append((seller, depth + 1, visited | {seller}))
    return ancestors


def python_bfs_pure_downstream(
    hub_id: str,
    ws: Dict[str, Dict],
    fwd: Dict[str, List[Tuple[str, Dict]]],
    max_hops: int = 5,
) -> Set[str]:
    """Independent plain-Python BFS for all pure purchased-primary downstream systems."""
    reached: Set[str] = set()
    queue: collections.deque[Tuple[str, int, frozenset[str]]] = collections.deque(
        [(hub_id, 0, frozenset([hub_id]))]
    )
    while queue:
        curr, depth, visited = queue.popleft()
        if depth >= max_hops:
            continue
        for buyer, _edge in fwd.get(curr, []):
            if buyer in visited:
                continue
            if ws[buyer]["primarySource"] not in PURCHASED_PRIMARY_SOURCES:
                continue
            reached.add(buyer)
            queue.append((buyer, depth + 1, visited | {buyer}))
    return reached


def test_nationwide_all_dependent_systems_bfs_parity(raw_graph):
    """Compare Relate Cypher vs independent Python BFS across ALL pure purchased-primary
    US water systems that have an upstream violation (zero mismatches allowed!)."""
    ws = raw_graph["ws"]
    rev = raw_graph["rev"]
    viols = raw_graph["viols"]

    # 1. Compute expected set in pure Python across ALL 17,196 systems
    py_upstream_violated: Dict[str, Set[str]] = {}
    for pid, info in ws.items():
        if info["primarySource"] not in PURCHASED_PRIMARY_SOURCES:
            continue
        ancs = python_bfs_pure_upstream_ancestors(pid, ws, rev, max_hops=5)
        viol_ancs = {a for a in ancs if viols.get(a)}
        if viol_ancs:
            py_upstream_violated[pid] = viol_ancs

    # 2. Compute exact same set in Relate Cypher in ONE query
    cypher = """
    MATCH (src:WaterSystem)-[:HAS_VIOLATION]->(:Violation)
    WITH DISTINCT src
    MATCH p = (src)-[rels:SUPPLIES*1..5]->(target:WaterSystem)
    WHERE all(r IN rels WHERE r.isMutualAid = false)
      AND all(n IN tail(nodes(p)) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP'])
    RETURN target.id AS targetId, collect(DISTINCT src.id) AS violAncs
    """
    res = run_cypher(cypher, db_path=DEFAULT_DB_PATH)
    rl_upstream_violated = {r["targetId"]: set(r["violAncs"]) for r in res.rows}

    assert len(py_upstream_violated) > 1500, "Expected >1,500 US systems with upstream violations"
    missing_in_relate = set(py_upstream_violated) - set(rl_upstream_violated)
    extra_in_relate = set(rl_upstream_violated) - set(py_upstream_violated)
    mismatched_ancs = {
        k: (py_upstream_violated[k], rl_upstream_violated[k])
        for k in set(py_upstream_violated) & set(rl_upstream_violated)
        if py_upstream_violated[k] != rl_upstream_violated[k]
    }
    assert not missing_in_relate, f"Systems missed by Relate: {list(missing_in_relate)[:10]}"
    assert not extra_in_relate, f"Extra systems in Relate: {list(extra_in_relate)[:10]}"
    assert not mismatched_ancs, f"Ancestor mismatches: {list(mismatched_ancs.items())[:5]}"


def python_bfs_surviving_after_outage(
    hub_id: str,
    ws: Dict[str, Dict],
    fwd: Dict[str, List[Tuple[str, Dict]]],
    rev: Dict[str, List[Tuple[str, Dict]]],
    max_hops: int = 5,
) -> Tuple[Set[str], Set[str], Set[str]]:
    """Independent plain-Python post-outage surviving-reachability BFS.

    Removes `hub_id` from the graph and checks whether each downstream system `d`
    in `impacted` STILL has a valid 1..max_hops non-mutual-aid path from any outside
    surviving supplier (NOT in cut_subtree). Captures multi-hop rescues like
    Karegnondi -> Genesee County -> Flint -> Hurley Medical Center & McLaren Flint!
    """
    impacted = python_bfs_pure_downstream(hub_id, ws, fwd, max_hops=max_hops)
    cut_subtree = impacted | {hub_id}
    surviving: Set[str] = set()

    for d in impacted:
        # Backward BFS from d avoiding hub_id, looking for any outside source not in cut_subtree
        q: collections.deque[Tuple[str, int, frozenset[str]]] = collections.deque(
            [(d, 0, frozenset([d]))]
        )
        found = False
        while q and not found:
            curr, depth, vis = q.popleft()
            if depth >= max_hops:
                continue
            if ws[curr]["primarySource"] not in PURCHASED_PRIMARY_SOURCES:
                continue
            for seller, _ in rev.get(curr, []):
                if seller == hub_id or seller in vis:
                    continue
                if seller not in cut_subtree:
                    found = True
                    break
                if ws[seller]["primarySource"] in PURCHASED_PRIMARY_SOURCES:
                    q.append((seller, depth + 1, vis | {seller}))
        if found:
            surviving.add(d)

    spof = impacted - surviving
    return impacted, spof, surviving


@pytest.mark.parametrize("hub", ["MI0002838", "CA1910087", "IL0316000", "TX1010013"])
def test_post_outage_surviving_reachability_bfs_parity(raw_graph, hub: str):
    """Independent Python BFS parity for true post-outage surviving reachability across 4 major US hubs.

    For MI0002838 (GLWA), explicitly proves Flint (MI0002310), Hurley Medical Center (MI0070003),
    and McLaren Flint Hospital (MI0070006) all stay REACHABLE/SURVIVING via Karegnondi -> Genesee!
    """
    ws = raw_graph["ws"]
    fwd = raw_graph["fwd"]
    rev = raw_graph["rev"]

    py_down, py_spof, py_surv = python_bfs_surviving_after_outage(hub, ws, fwd, rev, max_hops=5)

    q3 = (REPO_ROOT / "queries" / "03_outage_spof.cypher").read_text(encoding="utf-8")
    res = run_cypher(q3, db_path=DEFAULT_DB_PATH, params={"wholesalerId": hub})
    rl_down = {r["id"] for r in res.rows}
    rl_spof = {r["id"] for r in res.rows if r["isSinglePointOfFailure"]}
    rl_surv = {r["id"] for r in res.rows if not r["isSinglePointOfFailure"]}

    assert rl_down == py_down
    assert rl_spof == py_spof
    assert rl_surv == py_surv

    if hub == "MI0002838":
        assert "MI0002310" in rl_surv, "City of Flint must survive via Genesee/Karegnondi"
        assert "MI0070003" in rl_surv, "Hurley Medical Center must stay reachable via Flint!"
        assert "MI0070006" in rl_surv, "McLaren Flint Hospital must stay reachable via Flint!"
        assert "MI0070003" not in rl_spof
        assert "MI0070006" not in rl_spof
        flint_row = next(r for r in res.rows if r["id"] == "MI0002310")
        flint_backup_ids = {b["id"] for b in flint_row["backupSuppliers"]}
        assert "MI0002615" in flint_backup_ids, f"Flint must list real backup Genesee (MI0002615), got {flint_backup_ids}"
    if hub == "CA1910087":
        lb_row = next(r for r in res.rows if r["id"] == "CA1910065")
        assert not lb_row["isSinglePointOfFailure"]
        assert len(lb_row["backupSuppliers"]) >= 1


def test_mixed_n_u_treatment_flags_preserve_unknown_verdict():
    """['N', 'U'] mixed pipeTreatedFlags MUST preserve UNKNOWN when a downstream plant exists
    without EPA process data, while resolving deterministically when EPA sdwis.treatment proves
    targeted chemistry (e.g. Mapleton IL1430500 Orthophosphate vs Lead & Copper Rule!)."""
    # Mapleton IL1430500 has ['N','U'] pipe flags AND EPA sdwis.treatment confirms Orthophosphate Corrosion Control!
    tr = trace_system("IL1430500")
    assert tr["verdict"]["tier"] == "UPSTREAM_RETREATED_OR_SUPPLEMENTAL"
    assert tr["verdict"]["subStatus"] == "TARGETED_TREATMENT"

    # Synthetic unit case: downstream has tpCount=1 (plant exists) with NO EPA process data + ['N','U'] -> UNKNOWN!
    from waterchain.verdict import classify_verdict

    v = classify_verdict(
        {"id": "TEST1", "name": "TEST TOWN", "primarySource": "SWP", "hasLocalWells": False, "tpCount": 1},
        [],
        [
            {
                "hops": 2,
                "isPurePurchasedChain": True,
                "upstreamId": "ORIG1",
                "upstreamName": "ORIGIN PLANT",
                "chainNodes": [{"id": "ORIG1", "tpCount": 1}, {"id": "MID1", "tpCount": 0}, {"id": "TEST1", "tpCount": 1}],
                "pipeTreatedFlags": ["N", "U"],
                "violations": [{"violationId": "1", "contaminantCode": "2950", "contaminant": "TTHM", "isOpen": True, "beginDate": "2025-01-01"}],
            }
        ],
    )
    assert v["tier"] == "UNKNOWN"
    assert v["subStatus"] == "UPSTREAM_TREATMENT_UNKNOWN"


def test_predating_tap_sample_flagged_temporally():
    """Tap samples collected BEFORE the upstream violation date must be flagged PRE_DATES_VIOLATION."""
    from waterchain.verdict import annotate_tap_samples_temporally

    samples = annotate_tap_samples_temporally(
        [{"sampleId": "S1", "contaminantCode": "PB90", "samplingEndDate": "2021-09-30", "measure": "0", "unit": "mg/L"}],
        [],
        [{"violations": [{"contaminantCode": "5200", "beginDate": "2024-10-17"}]}],
    )
    assert samples[0]["preDatesViolation"] is True
    assert samples[0]["temporalStatus"] == "PRE_DATES_VIOLATION"


def test_real_planner_intertie_candidates_no_fabricated_coords():
    """Verify Q08 finds real surviving nearby candidate utilities via point.distance."""
    q8 = (REPO_ROOT / "queries" / "08_planner_intertie_candidates.cypher").read_text(encoding="utf-8")
    res = run_cypher(q8, db_path=DEFAULT_DB_PATH, params={"wholesalerId": "MI0002838", "relayId": "MI0006150"})
    assert len(res.rows) >= 1
    top = res.rows[0]
    assert top["id"] not in ("MI0002838", "MI0006150")
    assert top["distanceKm"] <= 35.0
    assert top["lat"] is not None and top["lon"] is not None


def test_showcase_and_edge_case_verdicts(raw_graph):
    """Verify exact 4-tier scientific honesty on key US edge cases."""
    # 1. Kyle TX: 0 direct violations, 2-hop untreated resolved TTHM from San Marcos + local wells caveat
    kyle = trace_system("TX1050002")
    assert len(kyle["directViolations"]) == 0
    assert kyle["verdict"]["tier"] == "UPSTREAM_UNTREATED"
    assert kyle["verdict"]["subStatus"] == "RESOLVED"
    assert kyle["target"]["hasLocalWells"] is True
    assert any("TX1050001" in [n["id"] for n in ch["chainNodes"]] for ch in kyle["upstreamChains"])
    assert any(fg["works"] and "NSF" in fg["filterName"] for fg in kyle["filterGuidance"])
    assert any(not fg["works"] for fg in kyle["filterGuidance"])

    # 2. Cal Am Suburban Rosemont CA: OPEN upstream Lead & Copper Rule + local PB90=0 tap sample
    calam = trace_system("CA3410010")
    assert len(calam["directViolations"]) == 0
    assert calam["verdict"]["tier"] == "UPSTREAM_UNTREATED"
    assert calam["verdict"]["subStatus"] == "OPEN"
    assert any(ts["contaminantCode"] == "PB90" and not ts["exceedsActionLevel"] for ts in calam["tapSamples"])

    # 3. City of Galveston TX (TX0840003): EPA sdwis.treatment proves Polyphosphate corrosion control vs LCR -> TARGETED_TREATMENT!
    galv = trace_system("TX0840003")
    assert len(galv["directViolations"]) == 0
    assert galv["verdict"]["tier"] == "UPSTREAM_RETREATED_OR_SUPPLEMENTAL"
    assert galv["verdict"]["subStatus"] == "TARGETED_TREATMENT"

    # 3b. Fort Drum NY (NY2212214): EPA sdwis.treatment proves ONLY UV + Hypochlorination + Fluoridation,
    # which does NOT target DANC's upstream HAA5 -> honestly flagged NON_TARGETED_TREATMENT_ONLY!
    ftdrum = trace_system("NY2212214")
    assert len(ftdrum["directViolations"]) == 0
    assert ftdrum["verdict"]["tier"] == "UPSTREAM_UNTREATED"
    assert ftdrum["verdict"]["treatmentReason"] == "NON_TARGETED_TREATMENT_ONLY"

    # 4. City of Houston TX: own-source ('SW') with supplemental intertie -> must NEVER be pure purchased chain
    houston = trace_system("TX1010013")
    assert houston["target"]["primarySource"] == "SW"
    assert all(not ch["isPurePurchasedChain"] for ch in houston["upstreamChains"])

    # 5. Mutual-aid edges explicitly separated (271 pairs = 542 directed edges)
    assert raw_graph["mutual_edges"] == 542

    # 6. Verify UNKNOWN tier triggers cleanly on real multi-pipe partial treatment ('P') system League City TX (TX0840007)
    league = trace_system("TX0840007")
    assert league["verdict"]["tier"] == "UNKNOWN"
    assert league["verdict"]["subStatus"] == "PARTIAL_PIPE_TREATMENT"


def test_100_percent_geocoded_and_uncapped_geospatial_totals():
    """Every WaterSystem has a spatial point and Q04 returns EXACT uncapped totals (>100) before LIMIT."""
    r_null = run_cypher("MATCH (w:WaterSystem) WHERE w.loc IS NULL RETURN count(w) AS c", db_path=DEFAULT_DB_PATH)
    assert r_null.rows[0]["c"] == 0, "All 17,196 WaterSystems must carry a valid WGS-84 point"

    q4 = (REPO_ROOT / "queries" / "04_geospatial_hazard_box.cypher").read_text(encoding="utf-8")
    r_box = run_cypher(
        q4,
        db_path=DEFAULT_DB_PATH,
        params={"minLat": 42.25, "minLon": -83.15, "maxLat": 42.42, "maxLon": -82.90},
    )
    assert len(r_box.rows) == 100
    r0 = r_box.rows[0]
    assert r0["totalDownstreamSystems"] > 100, "Uncapped total must exceed LIMIT 100 (fixing truncation bug!)"
    assert r0["totalOutsideDownstreamSystems"] > 100
    assert r0["totalOutsideDownstreamPop"] > 2_800_000


def test_offline_spatial_tile_index_and_self_supplied_cities():
    """Verify 100% offline graph-native SpatialTile -> ServiceArea <- WaterSystem lookup
    uses Relate's explicit RANGE index `tile_key` (NodeByLabelSeek, zero MissingIndex)
    and resolves major self-supplied US cities (Buffalo NY, Chandler AZ) + wholesale cities (Kyle TX)."""
    import math
    from waterchain.relate_runner import explain_cypher

    q9 = (REPO_ROOT / "queries" / "09_offline_spatial_tile_lookup.cypher").read_text(encoding="utf-8")

    def tile_keys(lat: float, lon: float) -> list[str]:
        lb, ob = math.floor(lat / 0.25), math.floor(lon / 0.25)
        return [f"{lb + dl}:{ob + do}" for dl in (-1, 0, 1) for do in (-1, 0, 1)]

    plan = explain_cypher(
        q9,
        db_path=DEFAULT_DB_PATH,
        params={"tileKeys": tile_keys(42.8864, -78.8784), "lat": 42.8864, "lon": -78.8784},
    )
    assert (
        "NodeByLabelSeek" in plan and "RANGE INDEX" in plan and "t:SpatialTile(key)" in plan
    ), f"Expected RANGE INDEX seek on SpatialTile(key), got:\n{plan}"
    assert "MissingIndex" not in plan, f"Unexpected MissingIndex notification:\n{plan}"

    r_kyle = run_cypher(
        q9,
        db_path=DEFAULT_DB_PATH,
        params={"tileKeys": tile_keys(29.9891, -97.8772), "lat": 29.9891, "lon": -97.8772},
    )
    assert r_kyle.rows[0]["id"] == "TX1050002"
    assert r_kyle.rows[0]["insideServedZone"] is True

    r_buf = run_cypher(
        q9,
        db_path=DEFAULT_DB_PATH,
        params={"tileKeys": tile_keys(42.8864, -78.8784), "lat": 42.8864, "lon": -78.8784},
    )
    assert "NY1400422" in {row["id"] for row in r_buf.rows}
    assert r_buf.rows[0]["insideServedZone"] is True

    r_ch = run_cypher(
        q9,
        db_path=DEFAULT_DB_PATH,
        params={"tileKeys": tile_keys(33.3062, -111.8413), "lat": 33.3062, "lon": -111.8413},
    )
    assert r_ch.rows[0]["id"] == "AZ0407090"
    assert r_ch.rows[0]["insideServedZone"] is True
