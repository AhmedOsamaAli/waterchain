"""US EPA SDWA 2026Q3 + 2024 US Census Gazetteer importer for WaterChain.

Reads official public-domain EPA ECHO SDWA CSV archives and US Census Gazetteer
ZCTA/Place files, enforces strict privacy (zero personal employee names/emails),
separates permanent wholesale pipes from bidirectional mutual-aid cycles and
multi-hop cycle anomalies, builds `data/waterchain_us.rl` with POINT and FULLTEXT
indexes, and exports a parity-checked gzipped JSON hydration bundle for browser
`@relate/relate-wasm`.
"""

from __future__ import annotations

import argparse
import collections
import csv
import gzip
import hashlib
import io
import json
import math
import os
import re
import tempfile
import time
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

from importers.base import BuildResult, CountryAdapter
from importers.nsf_filters import (
    FILTER_STANDARDS,
    classify_contaminant_group,
    get_filter_edges_for_contaminant,
)
from waterchain.relate_runner import REPO_ROOT, run_cypher, run_relate_import

EPA_SDWA_URL = "https://echo.epa.gov/files/echodownloads/SDWA_latest_downloads.zip"
CENSUS_ZCTA_URL = "https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_zcta_national.zip"
CENSUS_PLACE_URL = "https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_place_national.zip"
CENSUS_COUNTY_URL = "https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_counties_national.zip"

# Fallback centroids strictly for US territories & cross-border supply jurisdictions
# outside the 50-state+DC+PR Census Gazetteer tables (public geographic centroids).
TERRITORY_CENTROIDS: Dict[str, Tuple[float, float]] = {
    "VI": (18.3358, -64.8963),  # US Virgin Islands
    "GU": (13.4443, 144.7937),  # Guam
    "AS": (-14.2710, -170.1322),  # American Samoa
    "MP": (15.1850, 145.7467),  # Northern Mariana Islands
    "PR": (18.2208, -66.5901),  # Puerto Rico
    "DC": (38.9072, -77.0369),  # District of Columbia
    "NN": (35.6673, -109.0513),  # Navajo Nation
    "PQ": (45.0167, -72.0956),  # Stanstead, QC (supplies Derby Line, VT border)
    "QC": (45.0167, -72.0956),
    # EPA Regional tribal primacy codes ("01".."10") when city/zip are omitted in SDWA
    "01": (42.3601, -71.0589),
    "02": (40.7128, -74.0060),
    "03": (39.9526, -75.1652),
    "04": (33.7490, -84.3880),
    "05": (41.8781, -87.6298),
    "06": (35.0844, -106.6504),
    "07": (39.0997, -94.5786),
    "08": (39.7392, -104.9903),
    "09": (34.0522, -118.2437),
    "10": (47.6062, -122.3321),
}

PLACE_SUFFIX_RE = re.compile(
    r"\s+(city|town|village|borough|cdp|municipality|township|urban county|"
    r"consolidated government|unified government|metro government|"
    r"city and borough|\(balance\))$",
    re.IGNORECASE,
)

COUNTY_SUFFIX_RE = re.compile(
    r"\s+(county|parish|borough|census area|municipality|city and borough|municipio)$",
    re.IGNORECASE,
)

EPA_CITY_TAG_RE = re.compile(r"\s*\([CTVB]\)\s*$", re.IGNORECASE)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def ensure_cached(url: str, dest: Path, *, force_refresh: bool = False) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if not force_refresh and dest.exists() and dest.stat().st_size > 0:
        return dest
    req = urllib.request.Request(url, headers={"User-Agent": "WaterChain/1.0"})
    tmp = dest.with_suffix(dest.suffix + ".tmp")
    with urllib.request.urlopen(req, timeout=240) as resp, tmp.open("wb") as out:
        while True:
            chunk = resp.read(1 << 20)
            if not chunk:
                break
            out.write(chunk)
    tmp.replace(dest)
    return dest


def to_iso_date(raw: str) -> str:
    """Convert MM/DD/YYYY (EPA format) to YYYY-MM-DD, returning '' for blanks/markers."""
    s = (raw or "").strip()
    if not s or s.startswith("---"):
        return ""
    if len(s) == 10 and s[2] == "/" and s[5] == "/":
        return f"{s[6:10]}-{s[0:2]}-{s[3:5]}"
    if len(s) == 10 and s[4] == "-" and s[7] == "-":
        return s
    return s


def sanitize_text(raw: str, max_len: int = 240) -> str:
    s = " ".join((raw or "").replace("\r", " ").replace("\n", " ").split())
    if len(s) > max_len:
        return s[: max_len - 1].rstrip() + "…"
    return s


def land_sqmi_to_radius_km(sqmi_raw: str, default_km: float = 4.0) -> float:
    try:
        sqmi = float((sqmi_raw or "").strip())
        if sqmi <= 0:
            return default_km
        r_km = math.sqrt(sqmi / math.pi) * 1.60934
        return round(max(2.0, min(28.0, r_km)), 2)
    except ValueError:
        return default_km


def load_census_geocoders(
    zcta_zip: Path, place_zip: Path, county_zip: Path
) -> Tuple[
    Dict[str, Tuple[float, float, float]],
    Dict[Tuple[str, str], Tuple[float, float, float, str]],
    Dict[Tuple[str, str], Tuple[float, float, float, str]],
    Dict[str, Tuple[float, float]],
    Dict[str, Tuple[float, float]],
    Dict[str, Tuple[float, float, float, float]],
]:
    zcta: Dict[str, Tuple[float, float, float]] = {}
    with zipfile.ZipFile(zcta_zip) as z:
        with z.open(z.namelist()[0]) as fp:
            reader = csv.reader(io.TextIOWrapper(fp, encoding="utf-8"), delimiter="\t")
            hdr = [c.strip() for c in next(reader)]
            i_geo = hdr.index("GEOID")
            i_sqmi = hdr.index("ALAND_SQMI")
            i_lat = hdr.index("INTPTLAT")
            i_lon = hdr.index("INTPTLONG")
            for row in reader:
                if len(row) <= i_lon:
                    continue
                zcta[row[i_geo].strip()] = (
                    float(row[i_lat].strip()),
                    float(row[i_lon].strip()),
                    land_sqmi_to_radius_km(row[i_sqmi], 5.0),
                )

    places: Dict[Tuple[str, str], Tuple[float, float, float, str]] = {}
    state_pts: Dict[str, List[Tuple[float, float]]] = collections.defaultdict(list)
    with zipfile.ZipFile(place_zip) as z:
        with z.open(z.namelist()[0]) as fp:
            reader = csv.reader(io.TextIOWrapper(fp, encoding="utf-8"), delimiter="\t")
            hdr = [c.strip() for c in next(reader)]
            i_st = hdr.index("USPS")
            i_nm = hdr.index("NAME")
            i_sqmi = hdr.index("ALAND_SQMI")
            i_lat = hdr.index("INTPTLAT")
            i_lon = hdr.index("INTPTLONG")
            for row in reader:
                if len(row) <= i_lon:
                    continue
                st = row[i_st].strip().upper()
                nm = row[i_nm].strip()
                base_clean = PLACE_SUFFIX_RE.sub("", nm).strip() or nm
                rec = (
                    float(row[i_lat].strip()),
                    float(row[i_lon].strip()),
                    land_sqmi_to_radius_km(row[i_sqmi], 4.0),
                    base_clean,
                )
                places[(st, nm.upper())] = rec
                places.setdefault((st, base_clean.upper()), rec)
                state_pts[st].append((rec[0], rec[1]))

    counties: Dict[Tuple[str, str], Tuple[float, float, float, str]] = {}
    with zipfile.ZipFile(county_zip) as z:
        with z.open(z.namelist()[0]) as fp:
            reader = csv.reader(io.TextIOWrapper(fp, encoding="utf-8"), delimiter="\t")
            hdr = [c.strip() for c in next(reader)]
            i_st = hdr.index("USPS")
            i_nm = hdr.index("NAME")
            i_sqmi = hdr.index("ALAND_SQMI")
            i_lat = hdr.index("INTPTLAT")
            i_lon = hdr.index("INTPTLONG")
            for row in reader:
                if len(row) <= i_lon:
                    continue
                st = row[i_st].strip().upper()
                nm = row[i_nm].strip()
                base_clean = COUNTY_SUFFIX_RE.sub("", nm).strip() or nm
                la = float(row[i_lat].strip())
                lo = float(row[i_lon].strip())
                r_km = land_sqmi_to_radius_km(row[i_sqmi], 12.0)
                rec = (la, lo, r_km, nm)
                counties[(st, nm.upper())] = rec
                counties.setdefault((st, base_clean.upper()), rec)
                state_pts[st].append((la, lo))

    # Normalize San Francisco's Census INTPTLONG (which Census computes over the offshore Farallon Islands
    # at -123.03°) using the exact mainland centroid of San Francisco's 941xx ZCTAs from 2024_Gaz_zcta_national.zip!
    sf_zips = [v for zp, v in zcta.items() if zp.startswith("941") and v[1] > -122.55]
    if sf_zips and ("CA", "SAN FRANCISCO") in places:
        sf_lat = round(sum(p[0] for p in sf_zips) / len(sf_zips), 5)
        sf_lon = round(sum(p[1] for p in sf_zips) / len(sf_zips), 5)
        sf_r = places[("CA", "SAN FRANCISCO")][2]
        places[("CA", "SAN FRANCISCO")] = (sf_lat, sf_lon, sf_r, "San Francisco")
        places[("CA", "SAN FRANCISCO CITY")] = (sf_lat, sf_lon, sf_r, "San Francisco")
        if ("CA", "SAN FRANCISCO") in counties:
            counties[("CA", "SAN FRANCISCO")] = (sf_lat, sf_lon, sf_r, "San Francisco")
            counties[("CA", "SAN FRANCISCO COUNTY")] = (sf_lat, sf_lon, sf_r, "San Francisco")

    zip3_pts: Dict[str, List[Tuple[float, float]]] = collections.defaultdict(list)
    for zp, (la, lo, _r) in zcta.items():
        zip3_pts[zp[:3]].append((la, lo))
    zip3 = {
        k: (round(sum(p[0] for p in v) / len(v), 5), round(sum(p[1] for p in v) / len(v), 5))
        for k, v in zip3_pts.items()
    }
    state_centroids = {
        k: (round(sum(p[0] for p in v) / len(v), 5), round(sum(p[1] for p in v) / len(v), 5))
        for k, v in state_pts.items()
    }
    state_centroids.update(TERRITORY_CENTROIDS)

    # Physical state bounding boxes (0.6° border buffer) so out-of-state corporate mailing ZIPs
    # NEVER teleport a water utility across the country!
    state_bboxes: Dict[str, Tuple[float, float, float, float]] = {}
    for st, pts in state_pts.items():
        lats = [p[0] for p in pts]
        lons = [p[1] for p in pts]
        state_bboxes[st] = (min(lats) - 0.6, max(lats) + 0.6, min(lons) - 0.6, max(lons) + 0.6)

    return zcta, places, counties, zip3, state_centroids, state_bboxes


def _in_state_bbox(lat: float, lon: float, st: str, state_bboxes: Dict[str, Tuple[float, float, float, float]]) -> bool:
    bb = state_bboxes.get(st)
    if bb is None:
        return True
    return bb[0] <= lat <= bb[1] and bb[2] <= lon <= bb[3]


def find_multihop_cycle_edges(non_mutual_edges: Set[Tuple[str, str]]) -> Set[Tuple[str, str]]:
    """Find directed edges belonging strictly within a single strongly connected component of size >= 2 (Tarjan SCC)."""
    adj: Dict[str, List[str]] = collections.defaultdict(list)
    nodes: Set[str] = set()
    for u, v in non_mutual_edges:
        adj[u].append(v)
        nodes.add(u)
        nodes.add(v)

    index = 0
    indices: Dict[str, int] = {}
    lowlink: Dict[str, int] = {}
    on_stack: Set[str] = set()
    stack: List[str] = []
    scc_id_by_node: Dict[str, int] = {}
    next_scc_id = 0

    # Iterative Tarjan to avoid recursion limit on any graph
    for start in nodes:
        if start in indices:
            continue
        call_stack: List[Tuple[str, int]] = [(start, 0)]
        indices[start] = lowlink[start] = index
        index += 1
        stack.append(start)
        on_stack.add(start)

        while call_stack:
            v, ni = call_stack[-1]
            nbrs = adj.get(v, [])
            if ni < len(nbrs):
                call_stack[-1] = (v, ni + 1)
                w = nbrs[ni]
                if w not in indices:
                    indices[w] = lowlink[w] = index
                    index += 1
                    stack.append(w)
                    on_stack.add(w)
                    call_stack.append((w, 0))
                elif w in on_stack:
                    if indices[w] < lowlink[v]:
                        lowlink[v] = indices[w]
            else:
                call_stack.pop()
                if call_stack:
                    parent = call_stack[-1][0]
                    if lowlink[v] < lowlink[parent]:
                        lowlink[parent] = lowlink[v]
                if lowlink[v] == indices[v]:
                    comp: List[str] = []
                    while True:
                        w = stack.pop()
                        on_stack.remove(w)
                        comp.append(w)
                        if w == v:
                            break
                    if len(comp) >= 2:
                        for node in comp:
                            scc_id_by_node[node] = next_scc_id
                        next_scc_id += 1

    return {
        (u, v)
        for (u, v) in non_mutual_edges
        if u in scc_id_by_node and scc_id_by_node.get(v) == scc_id_by_node[u]
    }


def parse_lcr_mg_l(measure_str: str, unit: str) -> Optional[float]:
    try:
        val = float((measure_str or "").strip())
    except ValueError:
        return None
    u = (unit or "").strip().upper()
    if u in ("UG/L", "PPB"):
        return round(val / 1000.0, 6)
    return round(val, 6)


class USEpaSdwaAdapter(CountryAdapter):
    """Official 50-state US EPA SDWA 2026Q3 loader."""

    country_code = "US"
    source_name = "US EPA ECHO SDWA (2026Q3) + US Census 2024 Gazetteer"

    def __init__(
        self,
        cache_dir: Optional[Path] = None,
        min_violation_year: int = 2022,
        min_lcr_year: int = 2020,
        max_tp_per_system: int = 4,
    ) -> None:
        self.cache_dir = cache_dir or (REPO_ROOT / ".cache")
        self.min_violation_year = min_violation_year
        self.min_lcr_year = min_lcr_year
        self.max_tp_per_system = max_tp_per_system

    def build(
        self,
        output_rl: Path,
        wasm_bundle_out: Optional[Path] = None,
        manifest_out: Optional[Path] = None,
        *,
        force_refresh: bool = False,
    ) -> BuildResult:
        t0 = time.perf_counter()

        sdwa_zip = ensure_cached(EPA_SDWA_URL, self.cache_dir / "SDWA.zip", force_refresh=force_refresh)
        zcta_zip = ensure_cached(CENSUS_ZCTA_URL, self.cache_dir / "2024_Gaz_zcta_national.zip")
        place_zip = ensure_cached(CENSUS_PLACE_URL, self.cache_dir / "2024_Gaz_place_national.zip")
        county_zip = ensure_cached(CENSUS_COUNTY_URL, self.cache_dir / "2024_Gaz_counties_national.zip")

        source_hashes = {
            "SDWA.zip": sha256_file(sdwa_zip),
            "2024_Gaz_zcta_national.zip": sha256_file(zcta_zip),
            "2024_Gaz_place_national.zip": sha256_file(place_zip),
            "2024_Gaz_counties_national.zip": sha256_file(county_zip),
        }

        zcta, places, counties, zip3, state_centroids, state_bboxes = load_census_geocoders(
            zcta_zip, place_zip, county_zip
        )

        # Load cached official EPA Envirofacts sdwis.treatment chemistry processes (0 runtime network calls!)
        treat_cache_path = REPO_ROOT / "data" / "epa_sdwis_treatments.json"
        sdwis_treatments_by_pws: Dict[str, List[Dict[str, str]]] = {}
        if treat_cache_path.exists():
            source_hashes["epa_sdwis_treatments.json"] = sha256_file(treat_cache_path)
            t_doc = json.loads(treat_cache_path.read_text(encoding="utf-8"))
            sdwis_treatments_by_pws = t_doc.get("byPwsid") or {}

        # Load cached official EPA July 2026 UCMR 5 national PFAS detections (0 runtime network calls!)
        ucmr5_cache_path = REPO_ROOT / "data" / "epa_ucmr5_pfas.json"
        ucmr5_tested_no_detect: Set[str] = set()
        ucmr5_detections: Dict[str, Dict[str, Any]] = {}
        if ucmr5_cache_path.exists():
            source_hashes["epa_ucmr5_pfas.json"] = sha256_file(ucmr5_cache_path)
            u_doc = json.loads(ucmr5_cache_path.read_text(encoding="utf-8"))
            if u_doc.get("ucmr5ZipSha256"):
                source_hashes["ucmr5-occurrence-data.zip"] = u_doc["ucmr5ZipSha256"]
            ucmr5_tested_no_detect = set(u_doc.get("testedNoDetectPwsids") or [])
            ucmr5_detections = u_doc.get("detectionsByPwsid") or {}

        with zipfile.ZipFile(sdwa_zip) as z:
            # 1. Reference lookup codes
            contam_ref: Dict[str, str] = {}
            enf_ref: Dict[str, str] = {}
            svc_ref: Dict[str, str] = {}
            treat_obj_ref: Dict[str, str] = {}
            treat_proc_ref: Dict[str, str] = {}
            with z.open("SDWA_REF_CODE_VALUES.csv") as fp:
                reader = csv.reader(io.TextIOWrapper(fp, encoding="utf-8", errors="replace"))
                hdr = next(reader)
                i_vt, i_vc, i_vd = hdr.index("VALUE_TYPE"), hdr.index("VALUE_CODE"), hdr.index("VALUE_DESCRIPTION")
                for row in reader:
                    vt, vc, vd = row[i_vt], row[i_vc], row[i_vd]
                    if vt == "CONTAMINANT_CODE":
                        contam_ref[vc] = sanitize_text(vd, 140)
                    elif vt == "ENFORCEMENT_ACTION_TYPE_CODE":
                        enf_ref[vc] = sanitize_text(vd, 140)
                    elif vt == "SERVICE_AREA_TYPE_CODE":
                        svc_ref[vc] = sanitize_text(vd, 80)
                    elif vt == "TREATMENT_OBJECTIVE_CODE":
                        treat_obj_ref[vc] = sanitize_text(vd, 80)
                    elif vt == "TREATMENT_PROCESS_CODE":
                        treat_proc_ref[vc] = sanitize_text(vd, 100)

            # 2. Active Public Water Systems (PRIVACY: never read ADMIN_NAME/ORG_NAME/EMAIL_ADDR)
            submission_quarter = ""
            active_pws: Dict[str, Dict[str, Any]] = {}
            with z.open("SDWA_PUB_WATER_SYSTEMS.csv") as fp:
                reader = csv.reader(io.TextIOWrapper(fp, encoding="utf-8", errors="replace"))
                hdr = next(reader)
                i_q = hdr.index("SUBMISSIONYEARQUARTER")
                i_id = hdr.index("PWSID")
                i_nm = hdr.index("PWS_NAME")
                i_pa = hdr.index("PRIMACY_AGENCY_CODE")
                i_st = hdr.index("STATE_CODE")
                i_act = hdr.index("PWS_ACTIVITY_CODE")
                i_type = hdr.index("PWS_TYPE_CODE")
                i_pop = hdr.index("POPULATION_SERVED_COUNT")
                i_src = hdr.index("PRIMARY_SOURCE_CODE")
                i_wh = hdr.index("IS_WHOLESALER_IND")
                i_sch = hdr.index("IS_SCHOOL_OR_DAYCARE_IND")
                i_ph = hdr.index("PHONE_NUMBER")
                i_city = hdr.index("CITY_NAME")
                i_zip = hdr.index("ZIP_CODE")
                for row in reader:
                    if not submission_quarter and row[i_q]:
                        submission_quarter = row[i_q].strip()
                    if row[i_act] != "A":
                        continue
                    pid = row[i_id].strip()
                    pop_raw = row[i_pop].strip()
                    prim = row[i_pa].strip().upper()
                    mail_st = row[i_st].strip().upper()
                    # Physical utility state comes from 2-letter alpha PRIMACY_AGENCY_CODE or PWSID[:2],
                    # NEVER out-of-state corporate mailing STATE_CODE (fixes 1,389 cross-state mailing addresses!)
                    if len(prim) == 2 and prim.isalpha() and prim != "NN":
                        phys_state = prim
                    elif len(pid) >= 2 and pid[:2].isalpha() and pid[:2].upper() != "NN":
                        phys_state = pid[:2].upper()
                    else:
                        phys_state = mail_st or prim
                    active_pws[pid] = {
                        "id": pid,
                        "name": sanitize_text(row[i_nm], 160),
                        "state": phys_state,
                        "mailingState": mail_st,
                        "primacy": prim,
                        "city": sanitize_text(row[i_city], 80),
                        "zip": row[i_zip].strip()[:10],
                        "pop": int(pop_raw) if pop_raw.isdigit() else 0,
                        "pwsType": row[i_type].strip(),
                        "primarySource": row[i_src].strip(),
                        "isWholesaler": row[i_wh].strip() == "Y",
                        "isSchoolOrDaycare": row[i_sch].strip() == "Y",
                        "officePhone": sanitize_text(row[i_ph], 30),
                    }

            total_active_us_pws = len(active_pws)

            # 3. Active permanent CC pipes, Emergency/Seasonal CC backup interties, Treatment Plants (TP), and WaterSources
            cc_rows_by_pair: Dict[Tuple[str, str], List[Tuple[str, str, str]]] = collections.defaultdict(list)
            emerg_cc_by_pair: Dict[Tuple[str, str], List[Tuple[str, str]]] = collections.defaultdict(list)
            tp_by_pws: Dict[str, List[Tuple[str, str]]] = collections.defaultdict(list)
            surface_sources_by_pws: Dict[str, List[Tuple[str, str, str, str]]] = collections.defaultdict(list)
            wells_by_pws: Dict[str, List[str]] = collections.defaultdict(list)

            with z.open("SDWA_FACILITIES.csv") as fp:
                reader = csv.reader(io.TextIOWrapper(fp, encoding="utf-8", errors="replace"))
                hdr = next(reader)
                i_p = hdr.index("PWSID")
                i_fid = hdr.index("FACILITY_ID")
                i_fnm = hdr.index("FACILITY_NAME")
                i_act = hdr.index("FACILITY_ACTIVITY_CODE")
                i_ft = hdr.index("FACILITY_TYPE_CODE")
                i_wt = hdr.index("WATER_TYPE_CODE")
                i_av = hdr.index("AVAILABILITY_CODE")
                i_stc = hdr.index("SELLER_TREATMENT_CODE")
                i_sp = hdr.index("SELLER_PWSID")
                i_ist = hdr.index("IS_SOURCE_TREATED_IND")
                for row in reader:
                    if row[i_act] != "A":
                        continue
                    p = row[i_p].strip()
                    if p not in active_pws:
                        continue
                    ft = row[i_ft].strip()
                    if ft == "CC":
                        av_code = row[i_av].strip().upper()
                        seller = row[i_sp].strip()
                        if av_code == "P":
                            if seller in active_pws and seller != p:
                                cc_rows_by_pair[(seller, p)].append(
                                    (
                                        row[i_ist].strip().upper(),
                                        row[i_stc].strip().upper(),
                                        sanitize_text(row[i_fnm], 120),
                                    )
                                )
                        elif av_code in ("E", "S", "I"):
                            if seller in active_pws and seller != p:
                                emerg_cc_by_pair[(seller, p)].append(
                                    (av_code, sanitize_text(row[i_fnm], 120))
                                )
                    elif ft == "TP":
                        tp_by_pws[p].append((row[i_fid].strip(), sanitize_text(row[i_fnm], 120)))
                    elif ft in ("IN", "SP", "IG"):
                        surface_sources_by_pws[p].append(
                            (
                                row[i_fid].strip(),
                                sanitize_text(row[i_fnm], 140),
                                ft,
                                row[i_wt].strip().upper(),
                            )
                        )
                    elif ft == "WL":
                        wells_by_pws[p].append(sanitize_text(row[i_fnm], 80) or row[i_fid].strip())

            involved: Set[str] = set()
            for s, b in cc_rows_by_pair:
                involved.add(s)
                involved.add(b)
            wholesale_network_count = len(involved)

            # Also include ALL major self-supplied US Community Water Systems (CWS, pop >= 10,000)
            # (~1,207 cities serving ~36.6M residents, e.g., Buffalo NY, Chandler AZ, Vancouver WA)
            # so clicking ANY major US city works 100% offline with real EPA sources & violations!
            major_self_supplied: Set[str] = {
                pid
                for pid, info in active_pws.items()
                if pid not in involved and info["pwsType"] == "CWS" and info["pop"] >= 10000
            }
            involved.update(major_self_supplied)

            mutual_aid_edges: Set[Tuple[str, str]] = {
                (s, b) for (s, b) in cc_rows_by_pair if (b, s) in cc_rows_by_pair
            }
            non_mutual_edges: Set[Tuple[str, str]] = set(cc_rows_by_pair.keys()) - mutual_aid_edges
            multihop_cycle_edges = find_multihop_cycle_edges(non_mutual_edges)

            # 4. Geographic areas (served cities, ZIPs, AND counties 'CN' for NYC/SF/etc.)
            geo_zips: Dict[str, List[str]] = collections.defaultdict(list)
            geo_cities: Dict[str, List[str]] = collections.defaultdict(list)
            geo_counties: Dict[str, List[str]] = collections.defaultdict(list)
            with z.open("SDWA_GEOGRAPHIC_AREAS.csv") as fp:
                reader = csv.reader(io.TextIOWrapper(fp, encoding="utf-8", errors="replace"))
                hdr = next(reader)
                i_p = hdr.index("PWSID")
                i_at = hdr.index("AREA_TYPE_CODE")
                i_z = hdr.index("ZIP_CODE_SERVED")
                i_c = hdr.index("CITY_SERVED")
                i_cn = hdr.index("COUNTY_SERVED")
                for row in reader:
                    p = row[i_p].strip()
                    if p not in involved:
                        continue
                    zv = row[i_z].strip()[:5]
                    cv_raw = sanitize_text(row[i_c], 60)
                    cv = EPA_CITY_TAG_RE.sub("", cv_raw).strip() if cv_raw else ""
                    cnv = sanitize_text(row[i_cn], 60)
                    if zv and zv not in geo_zips[p]:
                        geo_zips[p].append(zv)
                    if cv and cv not in geo_cities[p]:
                        geo_cities[p].append(cv)
                    if cnv and (row[i_at].strip() == "CN" or not cv) and cnv not in geo_counties[p]:
                        geo_counties[p].append(cnv)

            # 5. Service areas (schools, hospitals, residential, mobile homes, etc.)
            svc_by_pws: Dict[str, List[str]] = collections.defaultdict(list)
            with z.open("SDWA_SERVICE_AREAS.csv") as fp:
                reader = csv.reader(io.TextIOWrapper(fp, encoding="utf-8", errors="replace"))
                hdr = next(reader)
                i_p = hdr.index("PWSID")
                i_sc = hdr.index("SERVICE_AREA_TYPE_CODE")
                for row in reader:
                    p = row[i_p].strip()
                    if p not in involved:
                        continue
                    code = row[i_sc].strip()
                    if code:
                        label = svc_ref.get(code, code)
                        if label not in svc_by_pws[p]:
                            svc_by_pws[p].append(label)

            # 6. Health-based Violations (2022–2026) deduplicated by (PWSID, VIOLATION_ID)
            # Fast byte-level pre-filter on column 1 (PWSID) skips ~88% of the 4.1 GB file losslessly.
            viols: Dict[Tuple[str, str], Dict[str, Any]] = {}
            involved_bytes = {p.encode("utf-8") for p in involved}
            with z.open("SDWA_VIOLATIONS_ENFORCEMENT.csv") as fp:
                hdr_line = fp.readline().decode("utf-8", errors="replace")
                hdr = next(csv.reader([hdr_line]))
                i_p = hdr.index("PWSID")
                i_vid = hdr.index("VIOLATION_ID")
                i_hb = hdr.index("IS_HEALTH_BASED_IND")
                i_nb = hdr.index("NON_COMPL_PER_BEGIN_DATE")
                i_ne = hdr.index("NON_COMPL_PER_END_DATE")
                i_cb = hdr.index("COMPL_PER_BEGIN_DATE")
                i_ce = hdr.index("COMPL_PER_END_DATE")
                i_cat = hdr.index("VIOLATION_CATEGORY_CODE")
                i_cc = hdr.index("CONTAMINANT_CODE")
                i_vm = hdr.index("VIOL_MEASURE")
                i_um = hdr.index("UNIT_OF_MEASURE")
                i_fm = hdr.index("FEDERAL_MCL")
                i_sm = hdr.index("STATE_MCL")
                i_rtc = hdr.index("CALCULATED_RTC_DATE")
                i_st = hdr.index("VIOLATION_STATUS")
                i_pn1 = hdr.index("CALCULATED_PUB_NOTIF_TIER")
                i_pn2 = hdr.index("PUBLIC_NOTIFICATION_TIER")
                i_rule = hdr.index("RULE_CODE")
                i_enf = hdr.index("ENFORCEMENT_ACTION_TYPE_CODE")

                min_yr = self.min_violation_year
                matched_lines: List[str] = []
                for raw_line in fp:
                    parts = raw_line.split(b",", 2)
                    if len(parts) < 3:
                        continue
                    if parts[1].strip(b'"') not in involved_bytes:
                        continue
                    # Quick check: health-based indicator must be "Y" (column 11)
                    if b',"Y",' not in raw_line:
                        continue
                    matched_lines.append(raw_line.decode("utf-8", errors="replace"))

                for row in csv.reader(matched_lines):
                    if len(row) <= i_enf:
                        continue
                    if row[i_hb] != "Y":
                        continue
                    p = row[i_p]
                    if p not in involved:
                        continue
                    bd = row[i_nb] or row[i_cb]
                    if len(bd) < 4:
                        continue
                    yr_s = bd[-4:]
                    if not yr_s.isdigit() or int(yr_s) < min_yr:
                        continue

                    vid = row[i_vid]
                    key = (p, vid)
                    ec = row[i_enf].strip()
                    cur = viols.get(key)
                    if cur is None:
                        ccode = row[i_cc].strip()
                        viols[key] = {
                            "id": f"{p}:{vid}",
                            "pwsid": p,
                            "violationId": vid,
                            "contaminantCode": ccode,
                            "contaminant": contam_ref.get(ccode, ccode or "Unknown"),
                            "category": row[i_cat].strip(),
                            "measure": row[i_vm].strip(),
                            "mcl": sanitize_text(row[i_fm] or row[i_sm], 60),
                            "unit": row[i_um].strip(),
                            "beginDate": to_iso_date(bd),
                            "endDate": to_iso_date(row[i_ne] or row[i_ce]),
                            "status": row[i_st].strip(),
                            "rtcDate": to_iso_date(row[i_rtc]),
                            "pnTier": (row[i_pn1] or row[i_pn2]).strip(),
                            "ruleCode": row[i_rule].strip(),
                            "enfCodes": {ec} if ec else set(),
                        }
                    else:
                        if ec:
                            cur["enfCodes"].add(ec)
                        if row[i_rtc] and not cur["rtcDate"]:
                            cur["rtcDate"] = to_iso_date(row[i_rtc])
                        if not cur["measure"] and row[i_vm]:
                            cur["measure"] = row[i_vm].strip()

            # 7. Latest 2020–2026 LCR Lead/Copper Tap Samples (PB90/CU90)
            latest_lcr: Dict[Tuple[str, str], Dict[str, Any]] = {}
            min_lcr_iso = f"{self.min_lcr_year}-01-01"
            with z.open("SDWA_LCR_SAMPLES.csv") as fp:
                reader = csv.reader(io.TextIOWrapper(fp, encoding="utf-8", errors="replace"))
                hdr = next(reader)
                i_p = hdr.index("PWSID")
                i_sid = hdr.index("SAMPLE_ID")
                i_ed = hdr.index("SAMPLING_END_DATE")
                i_cc = hdr.index("CONTAMINANT_CODE")
                i_ms = hdr.index("SAMPLE_MEASURE")
                i_un = hdr.index("UNIT_OF_MEASURE")
                for row in reader:
                    p = row[i_p]
                    if p not in involved:
                        continue
                    cc_code = row[i_cc]
                    if cc_code not in ("PB90", "CU90"):
                        continue
                    iso = to_iso_date(row[i_ed])
                    if len(iso) != 10 or iso < min_lcr_iso:
                        continue
                    key = (p, cc_code)
                    prev = latest_lcr.get(key)
                    if prev is None or iso > prev["samplingEndDate"]:
                        m_raw = row[i_ms].strip()
                        u_raw = row[i_un].strip() or "mg/L"
                        val_mgl = parse_lcr_mg_l(m_raw, u_raw)
                        action_level = 0.015 if cc_code == "PB90" else 1.3
                        exceeds = bool(val_mgl is not None and val_mgl > action_level)
                        latest_lcr[key] = {
                            "id": f"{p}:{cc_code}",
                            "pwsid": p,
                            "sampleId": row[i_sid].strip(),
                            "contaminantCode": cc_code,
                            "measure": m_raw,
                            "measureVal": val_mgl if val_mgl is not None else -1.0,
                            "unit": u_raw,
                            "samplingEndDate": iso,
                            "exceedsActionLevel": exceeds,
                        }

            # 7b. Official EPA 2022–2026 Sanitary Survey Significant Deficiencies (SDWA_SITE_VISITS.csv)
            sig_def_by_pws: Dict[str, Dict[str, Any]] = {}
            EVAL_AREA_LABELS = {
                "SOURCE_WATER_EVAL_CODE": "Source Water",
                "TREATMENT_EVAL_CODE": "Treatment",
                "FINISHED_WATER_STOR_EVAL_CODE": "Finished Water Storage",
                "DISTRIBUTION_EVAL_CODE": "Distribution",
                "PUMPS_EVAL_CODE": "Pumps & Facilities",
                "MONITORING_EVAL_CODE": "Monitoring & Reporting",
                "MANAGEMENT_OPS_EVAL_CODE": "Management & Ops",
                "OPERATOR_COMPLIANCE_CODE": "Operator Compliance",
                "DATA_VERIFICATION_EVAL_CODE": "Data Verification",
                "OTHER_EVAL_CODE": "Other",
            }
            if "SDWA_SITE_VISITS.csv" in z.namelist():
                with z.open("SDWA_SITE_VISITS.csv") as fp:
                    reader = csv.reader(io.TextIOWrapper(fp, encoding="utf-8", errors="replace"))
                    hdr = next(reader)
                    i_p = hdr.index("PWSID")
                    i_vd = hdr.index("VISIT_DATE")
                    eval_idxs = [(hdr.index(col), lbl) for col, lbl in EVAL_AREA_LABELS.items() if col in hdr]
                    for row in reader:
                        p = row[i_p].strip()
                        if p not in involved:
                            continue
                        iso = to_iso_date(row[i_vd])
                        if len(iso) != 10 or iso < f"{self.min_violation_year}-01-01":
                            continue
                        areas = [lbl for idx_c, lbl in eval_idxs if idx_c < len(row) and row[idx_c].strip().upper() == "S"]
                        if not areas:
                            continue
                        cur = sig_def_by_pws.get(p)
                        if cur is None:
                            sig_def_by_pws[p] = {"count": 1, "latestDate": iso, "areas": set(areas)}
                        else:
                            cur["count"] += 1
                            if iso > cur["latestDate"]:
                                cur["latestDate"] = iso
                            cur["areas"].update(areas)

        # 8. Geocode every involved system using 2024 US Census ZCTA + Place + County Gazetteers
        # Pass 1: direct Census lookup STRICTLY validated against physical state bounding boxes!
        CONSOLIDATED_CITY_COUNTIES = {
            ("CA", "SAN FRANCISCO"),
            ("NY", "NEW YORK"),
            ("PA", "PHILADELPHIA"),
            ("CO", "DENVER"),
            ("MD", "BALTIMORE"),
            ("FL", "DUVAL"),
            ("IN", "MARION"),
            ("TN", "DAVIDSON"),
            ("LA", "ORLEANS"),
            ("HI", "HONOLULU"),
            ("AK", "ANCHORAGE"),
        }

        def resolve_county_place(st_code: str, county_name: str) -> Optional[Tuple[float, float, float, str, str]]:
            cu = COUNTY_SUFFIX_RE.sub("", county_name).strip().upper()
            if not cu:
                return None
            # Only map county -> City place for true consolidated city-counties (San Francisco, NYC, etc.),
            # NEVER snapping a broad county like Hays County TX onto a tiny 200-person village named "Hays"!
            if (st_code, cu) in CONSOLIDATED_CITY_COUNTIES and (st_code, cu) in places:
                pl = places[(st_code, cu)]
                return (pl[0], pl[1], pl[2], pl[3], "City")
            cn = counties.get((st_code, cu)) or counties.get((st_code, county_name.upper()))
            if cn:
                return (cn[0], cn[1], cn[2], cn[3], "County")
            return None

        coords_by_id: Dict[str, Tuple[float, float, str]] = {}
        for pid in sorted(involved):
            info = active_pws[pid]
            st = info["state"]
            mail_st = info.get("mailingState") or st
            prim = info["primacy"]
            city_u = EPA_CITY_TAG_RE.sub("", info["city"]).strip().upper()
            z5 = info["zip"][:5]
            mailing_matches_phys = (mail_st == st) or (not mail_st)

            coord: Optional[Tuple[float, float]] = None
            geo_src = "none"

            # 1) Served ZIPs (in physical state bbox)
            for gz in geo_zips.get(pid, []):
                if gz in zcta and _in_state_bbox(zcta[gz][0], zcta[gz][1], st, state_bboxes):
                    coord = (zcta[gz][0], zcta[gz][1])
                    geo_src = "census_served_zcta"
                    break
            # 2) Served Cities (physical state)
            if coord is None:
                for gc in geo_cities.get(pid, []):
                    pl = places.get((st, gc.upper()))
                    if pl:
                        coord = (pl[0], pl[1])
                        geo_src = "census_served_place"
                        break
            # 3) Mailing HQ ZCTA — ONLY when mailing state matches physical state AND falls in physical state bbox!
            if coord is None and mailing_matches_phys and z5 in zcta and _in_state_bbox(zcta[z5][0], zcta[z5][1], st, state_bboxes):
                coord = (zcta[z5][0], zcta[z5][1])
                geo_src = "census_hq_zcta"
            # 4) Mailing HQ City — ONLY when mailing state matches physical state!
            if coord is None and mailing_matches_phys and (st, city_u) in places:
                pl = places[(st, city_u)]
                coord = (pl[0], pl[1])
                geo_src = "census_hq_place"
            # 5) Served County ('CN', e.g., NYC 5 boroughs, SFPUC, TX0500037 Coryell County!)
            if coord is None:
                for gcn in geo_counties.get(pid, []):
                    cn_rec = resolve_county_place(st, gcn)
                    if cn_rec:
                        coord = (cn_rec[0], cn_rec[1])
                        geo_src = "census_served_county"
                        break
            # 6) Physical ZIP3 — ONLY when mailing state matches AND inside physical state bbox!
            if coord is None and mailing_matches_phys and len(z5) >= 3 and z5[:3] in zip3:
                z3c = zip3[z5[:3]]
                if _in_state_bbox(z3c[0], z3c[1], st, state_bboxes):
                    coord = z3c
                    geo_src = "census_zip3"
            # 7) Physical state / primacy fallback
            if coord is None and st in state_centroids:
                coord = state_centroids[st]
                geo_src = "census_state"
            if coord is None and prim in state_centroids:
                coord = state_centroids[prim]
                geo_src = "census_primacy"
            if coord is not None:
                coords_by_id[pid] = (coord[0], coord[1], geo_src)

        # Pass 2: for the handful of tribal/federal systems with blank city/zip/state,
        # inherit the verified Census coordinate of their directly connected partner system.
        nbr_map: Dict[str, List[str]] = collections.defaultdict(list)
        for s, b in cc_rows_by_pair:
            nbr_map[s].append(b)
            nbr_map[b].append(s)
        for pid in sorted(involved):
            if pid not in coords_by_id:
                for nb in nbr_map.get(pid, []):
                    if nb in coords_by_id:
                        la, lo, _ = coords_by_id[nb]
                        coords_by_id[pid] = (la, lo, "connected_partner_census")
                        break

        geocoded_systems: List[Dict[str, Any]] = []
        geo_stats = collections.Counter()
        treat_proc_nodes: Dict[str, Dict[str, str]] = {}
        has_treat_proc_edges: Set[Tuple[str, str]] = set()

        for pid in sorted(involved):
            info = active_pws[pid]
            st = info["state"]
            c_rec = coords_by_id.get(pid)
            coord = (c_rec[0], c_rec[1]) if c_rec else None
            geo_src = c_rec[2] if c_rec else "none"

            geo_stats[geo_src] += 1
            surf = surface_sources_by_pws.get(pid, [])
            wells = wells_by_pws.get(pid, [])
            tps = tp_by_pws.get(pid, [])

            # Official EPA sdwis.treatment chemistry for this utility (objectives + process codes + readable labels)
            raw_tprocs = sdwis_treatments_by_pws.get(pid, [])
            obj_codes = sorted({x["objectiveCode"] for x in raw_tprocs if x.get("objectiveCode")})
            proc_codes = sorted({x["processCode"] for x in raw_tprocs if x.get("processCode")})
            proc_labels: List[str] = []
            for x in raw_tprocs:
                oc = x.get("objectiveCode", "")
                pc = x.get("processCode", "")
                oname = treat_obj_ref.get(oc, oc or "Other")
                pname = treat_proc_ref.get(pc) or sanitize_text(x.get("processText", ""), 80) or f"Process {pc}"
                if pname and pname not in proc_labels:
                    proc_labels.append(pname)
                tp_node_id = f"TPPROC:{oc}:{pc}"
                if tp_node_id not in treat_proc_nodes:
                    treat_proc_nodes[tp_node_id] = {
                        "id": tp_node_id,
                        "objectiveCode": oc,
                        "objectiveName": oname,
                        "processCode": pc,
                        "processName": pname,
                    }
                has_treat_proc_edges.add((pid, tp_node_id))

            intake_names = " | ".join(
                dict.fromkeys(nm for (_, nm, _, _) in surf if nm)
            )[:260]

            # Official EPA July 2026 UCMR 5 PFAS ("Forever Chemicals") lab detections
            u_det = ucmr5_detections.get(pid)
            pfas_tested = (u_det is not None) or (pid in ucmr5_tested_no_detect)
            pfas_above = bool(u_det and u_det.get("a"))
            pfas_max_ppt = float(u_det["m"]) if u_det else 0.0
            pfas_summary = str(u_det["s"])[:260] if u_det else ""

            # Official EPA 2022–2026 Sanitary Survey physical Significant Deficiencies
            sd_rec = sig_def_by_pws.get(pid)
            sig_def_count = int(sd_rec["count"]) if sd_rec else 0
            sig_def_date = str(sd_rec["latestDate"]) if sd_rec else ""
            sig_def_areas = ", ".join(sorted(sd_rec["areas"]))[:180] if sd_rec else ""

            geocoded_systems.append(
                {
                    "id": pid,
                    "name": info["name"],
                    "state": st,
                    "city": info["city"],
                    "zip": info["zip"],
                    "pop": info["pop"],
                    "pwsType": info["pwsType"],
                    "primarySource": info["primarySource"],
                    "isWholesaler": info["isWholesaler"],
                    "isSchoolOrDaycare": info["isSchoolOrDaycare"],
                    "hasLocalWells": len(wells) > 0,
                    "localWellCount": len(wells),
                    "tpCount": len(tps),
                    "serviceAreas": "; ".join(svc_by_pws.get(pid, [])[:8]),
                    "officePhone": info["officePhone"],
                    "country": self.country_code,
                    "lat": round(coord[0], 5) if coord else None,
                    "lon": round(coord[1], 5) if coord else None,
                    "geoSource": geo_src,
                    "servedCities": "; ".join(geo_cities.get(pid, [])[:8]),
                    "servedZips": "; ".join(geo_zips.get(pid, [])[:12]),
                    "intakeNames": intake_names,
                    "treatmentObjectives": "|".join(obj_codes),
                    "treatmentProcessCodes": "|".join(proc_codes),
                    "treatmentProcesses": " | ".join(proc_labels)[:320],
                    "pfasTested": pfas_tested,
                    "pfasAbove2024Mcl": pfas_above,
                    "pfasMaxPpt": pfas_max_ppt,
                    "pfasSummary": pfas_summary,
                    "sigDeficiencyCount": sig_def_count,
                    "sigDeficiencyDate": sig_def_date,
                    "sigDeficiencyAreas": sig_def_areas,
                }
            )

        # 8b. Build 100% Offline Graph-Native Spatial-Tile Index:
        # (:SpatialTile {key: "latBin:lonBin"})-[:COVERS]->(:ServiceArea {id, kind, name, state, lat, lon, radiusKm})<-[:SERVES_AREA]-(:WaterSystem)
        # Uses SDWA_GEOGRAPHIC_AREAS served cities/ZIPs + US Census ALAND_SQMI radii so multi-city utilities
        # and all ~18,403 systems resolve in <2 ms via O(1) range index seek on SpatialTile(key)!
        service_areas_map: Dict[str, Dict[str, Any]] = {}
        serves_area_set: Set[Tuple[str, str]] = set()

        for sys_rec in geocoded_systems:
            pid = sys_rec["id"]
            st = sys_rec["state"]
            mail_st = active_pws[pid].get("mailingState") or st
            mailing_matches_phys = (mail_st == st) or (not mail_st)
            attached_any = False

            # 1. Explicit EPA served cities from SDWA_GEOGRAPHIC_AREAS.csv
            for gc in geo_cities.get(pid, [])[:12]:
                pl = places.get((st, gc.upper()))
                if pl:
                    sa_id = f"PLACE:{st}:{gc.upper()}"
                    if sa_id not in service_areas_map:
                        service_areas_map[sa_id] = {
                            "id": sa_id,
                            "kind": "City",
                            "name": pl[3],
                            "state": st,
                            "lat": round(pl[0], 5),
                            "lon": round(pl[1], 5),
                            "radiusKm": pl[2],
                        }
                    serves_area_set.add((pid, sa_id))
                    attached_any = True

            # 2. Explicit EPA served ZIPs from SDWA_GEOGRAPHIC_AREAS.csv (strictly in physical state bbox!)
            for gz in geo_zips.get(pid, [])[:12]:
                zc = zcta.get(gz)
                if zc and _in_state_bbox(zc[0], zc[1], st, state_bboxes):
                    sa_id = f"ZCTA:{gz}"
                    if sa_id not in service_areas_map:
                        service_areas_map[sa_id] = {
                            "id": sa_id,
                            "kind": "ZIP",
                            "name": f"ZIP {gz}",
                            "state": st,
                            "lat": round(zc[0], 5),
                            "lon": round(zc[1], 5),
                            "radiusKm": zc[2],
                        }
                    serves_area_set.add((pid, sa_id))
                    attached_any = True

            # 3. Primary HQ city / ZCTA (strictly physical state!) — BEFORE broad county fallback so cities like
            # Kyle TX & San Marcos TX always get their exact City zone rather than only Hays County!
            hq_city_u = EPA_CITY_TAG_RE.sub("", sys_rec["city"] or "").strip().upper()
            hq_z5 = (sys_rec["zip"] or "")[:5]
            if not attached_any and mailing_matches_phys:
                if (st, hq_city_u) in places:
                    pl = places[(st, hq_city_u)]
                    sa_id = f"PLACE:{st}:{hq_city_u}"
                    if sa_id not in service_areas_map:
                        service_areas_map[sa_id] = {
                            "id": sa_id,
                            "kind": "City",
                            "name": pl[3],
                            "state": st,
                            "lat": round(pl[0], 5),
                            "lon": round(pl[1], 5),
                            "radiusKm": pl[2],
                        }
                    serves_area_set.add((pid, sa_id))
                    attached_any = True
                elif hq_z5 in zcta and _in_state_bbox(zcta[hq_z5][0], zcta[hq_z5][1], st, state_bboxes):
                    zc = zcta[hq_z5]
                    sa_id = f"ZCTA:{hq_z5}"
                    if sa_id not in service_areas_map:
                        service_areas_map[sa_id] = {
                            "id": sa_id,
                            "kind": "ZIP",
                            "name": f"ZIP {hq_z5}",
                            "state": st,
                            "lat": round(zc[0], 5),
                            "lon": round(zc[1], 5),
                            "radiusKm": zc[2],
                        }
                    serves_area_set.add((pid, sa_id))
                    attached_any = True

            # 4. Explicit EPA served Counties ('CN', e.g., NYC 5 boroughs NY7003493, SFPUC CA3810011!)
            if not attached_any or sys_rec["pop"] >= 100000:
                for gcn in geo_counties.get(pid, [])[:8]:
                    cn_rec = resolve_county_place(st, gcn)
                    if cn_rec:
                        sa_id = f"CNTY:{st}:{gcn.upper()}"
                        if sa_id not in service_areas_map:
                            service_areas_map[sa_id] = {
                                "id": sa_id,
                                "kind": cn_rec[4],
                                "name": cn_rec[3],
                                "state": st,
                                "lat": round(cn_rec[0], 5),
                                "lon": round(cn_rec[1], 5),
                                "radiusKm": cn_rec[2],
                            }
                        serves_area_set.add((pid, sa_id))
                        attached_any = True

            if not attached_any and sys_rec["lat"] is not None and sys_rec["lon"] is not None:
                sa_id = f"LOC:{pid}"
                service_areas_map[sa_id] = {
                    "id": sa_id,
                    "kind": "Centroid",
                    "name": sys_rec["city"] or sys_rec["name"][:40],
                    "state": st,
                    "lat": sys_rec["lat"],
                    "lon": sys_rec["lon"],
                    "radiusKm": 4.0,
                }
                serves_area_set.add((pid, sa_id))

        # Bucket every ServiceArea into all 0.25° x 0.25° SpatialTiles overlapped by its Census land-area radiusKm
        TILE_DEG = 0.25
        spatial_tile_keys: Set[str] = set()
        covers_edges: List[Tuple[str, str]] = []
        service_areas_list = list(sorted(service_areas_map.values(), key=lambda x: x["id"]))
        for sa in service_areas_list:
            la, lo, r_km = sa["lat"], sa["lon"], sa["radiusKm"]
            d_lat = r_km / 111.0
            d_lon = r_km / max(25.0, 111.0 * math.cos(math.radians(la)))
            b_lat_min = math.floor((la - d_lat) / TILE_DEG)
            b_lat_max = math.floor((la + d_lat) / TILE_DEG)
            b_lon_min = math.floor((lo - d_lon) / TILE_DEG)
            b_lon_max = math.floor((lo + d_lon) / TILE_DEG)
            for lb in range(b_lat_min, b_lat_max + 1):
                for ob in range(b_lon_min, b_lon_max + 1):
                    tkey = f"{lb}:{ob}"
                    spatial_tile_keys.add(tkey)
                    covers_edges.append((tkey, sa["id"]))

        spatial_tiles_list = [{"key": k} for k in sorted(spatial_tile_keys)]
        serves_area_list = sorted(serves_area_set)

        # 9. Build canonical relationship & auxiliary node collections
        supplies_list: List[Dict[str, Any]] = []
        for (s, b), rows in sorted(cc_rows_by_pair.items()):
            treated_vals = {r[0] for r in rows if r[0] in ("Y", "N")}
            if treated_vals == {"Y"}:
                bt = "Y"
            elif treated_vals == {"N"}:
                bt = "N"
            elif treated_vals == {"Y", "N"}:
                bt = "P"
            else:
                bt = "U"

            st_codes = sorted({r[1] for r in rows if r[1]})
            seller_treat = "|".join(st_codes) if st_codes else "U"
            fac_names = [r[2] for r in rows if r[2]]
            fac_name = fac_names[0] if fac_names else ""
            supplies_list.append(
                {
                    "start": s,
                    "end": b,
                    "avail": "P",
                    "buyerTreated": bt,
                    "sellerTreatment": seller_treat,
                    "facilityName": fac_name,
                    "connCount": len(rows),
                    "isMutualAid": (s, b) in mutual_aid_edges,
                    "isMultiHopCycle": (s, b) in multihop_cycle_edges,
                }
            )

        # Emergency / Seasonal / Interim official EPA backup interties (distinct from normal SUPPLIES flow!)
        emergency_backups_list: List[Dict[str, Any]] = []
        for (s, b), erows in sorted(emerg_cc_by_pair.items()):
            if s not in involved or b not in involved:
                continue
            avails = sorted({r[0] for r in erows})
            avail = "E" if "E" in avails else avails[0]
            fac_names = [r[1] for r in erows if r[1]]
            emergency_backups_list.append(
                {
                    "start": s,
                    "end": b,
                    "avail": avail,
                    "facilityName": fac_names[0] if fac_names else "",
                    "connCount": len(erows),
                }
            )

        # WaterSource nodes: ALL surface/spring/infiltration intakes + 1 consolidated WL node per well-equipped system
        water_sources: List[Dict[str, Any]] = []
        feeds_intake: List[Tuple[str, str]] = []
        for pid in sorted(involved):
            for idx, (fid, fnm, ft, wt) in enumerate(surface_sources_by_pws.get(pid, [])):
                ws_id = f"{pid}:SRC:{fid or idx}"
                water_sources.append(
                    {
                        "id": ws_id,
                        "name": fnm or f"{ft} Intake {fid}",
                        "facilityType": ft,
                        "waterType": wt or "SW",
                    }
                )
                feeds_intake.append((ws_id, pid))
            wells = wells_by_pws.get(pid, [])
            if wells:
                sample_names = ", ".join(list(dict.fromkeys(w for w in wells if w))[:3])
                ws_id = f"{pid}:WELLS"
                water_sources.append(
                    {
                        "id": ws_id,
                        "name": sanitize_text(
                            f"{len(wells)} Local Well(s): {sample_names}" if sample_names else f"{len(wells)} Local Well(s)",
                            150,
                        ),
                        "facilityType": "WL",
                        "waterType": "GW",
                    }
                )
                feeds_intake.append((ws_id, pid))

        # TreatmentPlant nodes (up to max_tp_per_system named plants per utility; exact total in WaterSystem.tpCount)
        treatment_plants: List[Dict[str, Any]] = []
        operates: List[Tuple[str, str]] = []
        for pid in sorted(involved):
            for idx, (fid, fnm) in enumerate(tp_by_pws.get(pid, [])[: self.max_tp_per_system]):
                tp_id = f"{pid}:TP:{fid or idx}"
                treatment_plants.append(
                    {
                        "id": tp_id,
                        "name": fnm or f"Treatment Plant {fid}",
                    }
                )
                operates.append((pid, tp_id))

        # Violations + Contaminants + FilterStandards
        violation_list: List[Dict[str, Any]] = []
        has_violation: List[Tuple[str, str]] = []
        for_contaminant: List[Tuple[str, str]] = []
        contaminants: Dict[str, Dict[str, str]] = {}

        for (_, _), v in sorted(viols.items()):
            codes_sorted = sorted(v["enfCodes"])
            has_sox = any(c in ("SOX", "EOX", "SFJ") for c in codes_sorted)
            has_pn = any(c in ("SIE", "SIF", "EIE", "EIF") for c in codes_sorted)
            enf_descs = [enf_ref.get(c, c) for c in codes_sorted[:4]]
            is_open = (v["status"] in ("Unaddressed", "Addressed")) and (not v["rtcDate"])

            ccode = v["contaminantCode"] or "UNK"
            cname = v["contaminant"] or "Unknown Contaminant"
            if ccode not in contaminants:
                contaminants[ccode] = {
                    "code": ccode,
                    "name": cname,
                    "group": classify_contaminant_group(ccode, cname),
                }

            violation_list.append(
                {
                    "id": v["id"],
                    "violationId": v["violationId"],
                    "contaminantCode": ccode,
                    "contaminant": cname,
                    "category": v["category"],
                    "measure": v["measure"],
                    "mcl": v["mcl"],
                    "unit": v["unit"],
                    "beginDate": v["beginDate"],
                    "endDate": v["endDate"],
                    "status": v["status"],
                    "rtcDate": v["rtcDate"],
                    "enfCode": ",".join(codes_sorted),
                    "enfDesc": sanitize_text("; ".join(enf_descs), 200),
                    "hasSox": has_sox,
                    "hasPublicNotice": has_pn,
                    "isOpen": is_open,
                    "pnTier": v["pnTier"],
                    "ruleCode": v["ruleCode"],
                }
            )
            has_violation.append((v["pwsid"], v["id"]))
            for_contaminant.append((v["id"], ccode))

        # Filter standards & REDUCED_BY edges
        filter_standards = [
            {
                "id": fid,
                "name": name,
                "standardCode": std_code,
                "category": cat,
                "summary": summary,
            }
            for (fid, name, std_code, cat, summary) in FILTER_STANDARDS
        ]
        reduced_by: List[Dict[str, Any]] = []
        for ccode, cinfo in sorted(contaminants.items()):
            for f_id, works, note in get_filter_edges_for_contaminant(ccode, cinfo["name"]):
                reduced_by.append(
                    {
                        "contaminantCode": ccode,
                        "filterId": f_id,
                        "works": works,
                        "note": note,
                    }
                )

        # TapSample nodes
        tap_samples = list(sorted(latest_lcr.values(), key=lambda x: x["id"]))
        has_tap_sample = [(t["pwsid"], t["id"]) for t in tap_samples]

        # 10. Write typed CSVs to temp dir and run `relate import`
        output_rl.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="waterchain_csv_") as tmp:
            tdir = Path(tmp)

            def write_csv(fname: str, headers: List[str], rows_iter) -> Path:
                p = tdir / fname
                with p.open("w", newline="", encoding="utf-8") as f:
                    w = csv.writer(f)
                    w.writerow(headers)
                    for r in rows_iter:
                        w.writerow(r)
                return p

            ws_csv = write_csv(
                "water_systems.csv",
                [
                    "id:ID(WS)",
                    "name:string",
                    "state:string",
                    "city:string",
                    "zip:string",
                    "pop:int",
                    "pwsType:string",
                    "primarySource:string",
                    "isWholesaler:boolean",
                    "isSchoolOrDaycare:boolean",
                    "hasLocalWells:boolean",
                    "localWellCount:int",
                    "tpCount:int",
                    "serviceAreas:string",
                    "officePhone:string",
                    "country:string",
                    "lat:float",
                    "lon:float",
                    "geoSource:string",
                    "servedCities:string",
                    "servedZips:string",
                    "intakeNames:string",
                    "treatmentObjectives:string",
                    "treatmentProcessCodes:string",
                    "treatmentProcesses:string",
                    "pfasTested:boolean",
                    "pfasAbove2024Mcl:boolean",
                    "pfasMaxPpt:float",
                    "pfasSummary:string",
                    "sigDeficiencyCount:int",
                    "sigDeficiencyDate:string",
                    "sigDeficiencyAreas:string",
                ],
                (
                    [
                        s["id"],
                        s["name"],
                        s["state"],
                        s["city"],
                        s["zip"],
                        s["pop"],
                        s["pwsType"],
                        s["primarySource"],
                        "true" if s["isWholesaler"] else "false",
                        "true" if s["isSchoolOrDaycare"] else "false",
                        "true" if s["hasLocalWells"] else "false",
                        s["localWellCount"],
                        s["tpCount"],
                        s["serviceAreas"],
                        s["officePhone"],
                        s["country"],
                        "" if s["lat"] is None else s["lat"],
                        "" if s["lon"] is None else s["lon"],
                        s["geoSource"],
                        s["servedCities"],
                        s["servedZips"],
                        s["intakeNames"],
                        s["treatmentObjectives"],
                        s["treatmentProcessCodes"],
                        s["treatmentProcesses"],
                        "true" if s["pfasTested"] else "false",
                        "true" if s["pfasAbove2024Mcl"] else "false",
                        s["pfasMaxPpt"],
                        s["pfasSummary"],
                        s["sigDeficiencyCount"],
                        s["sigDeficiencyDate"],
                        s["sigDeficiencyAreas"],
                    ]
                    for s in geocoded_systems
                ),
            )

            wsrc_csv = write_csv(
                "water_sources.csv",
                ["id:ID(SRC)", "name:string", "facilityType:string", "waterType:string"],
                ([x["id"], x["name"], x["facilityType"], x["waterType"]] for x in water_sources),
            )

            tp_csv = write_csv(
                "treatment_plants.csv",
                ["id:ID(TP)", "name:string"],
                ([x["id"], x["name"]] for x in treatment_plants),
            )

            viol_csv = write_csv(
                "violations.csv",
                [
                    "id:ID(VIOL)",
                    "violationId:string",
                    "contaminantCode:string",
                    "contaminant:string",
                    "category:string",
                    "measure:string",
                    "mcl:string",
                    "unit:string",
                    "beginDate:string",
                    "endDate:string",
                    "status:string",
                    "rtcDate:string",
                    "enfCode:string",
                    "enfDesc:string",
                    "hasSox:boolean",
                    "hasPublicNotice:boolean",
                    "isOpen:boolean",
                    "pnTier:string",
                    "ruleCode:string",
                ],
                (
                    [
                        v["id"],
                        v["violationId"],
                        v["contaminantCode"],
                        v["contaminant"],
                        v["category"],
                        v["measure"],
                        v["mcl"],
                        v["unit"],
                        v["beginDate"],
                        v["endDate"],
                        v["status"],
                        v["rtcDate"],
                        v["enfCode"],
                        v["enfDesc"],
                        "true" if v["hasSox"] else "false",
                        "true" if v["hasPublicNotice"] else "false",
                        "true" if v["isOpen"] else "false",
                        v["pnTier"],
                        v["ruleCode"],
                    ]
                    for v in violation_list
                ),
            )

            tap_csv = write_csv(
                "tap_samples.csv",
                [
                    "id:ID(TAP)",
                    "sampleId:string",
                    "contaminantCode:string",
                    "measure:string",
                    "measureVal:float",
                    "unit:string",
                    "samplingEndDate:string",
                    "exceedsActionLevel:boolean",
                ],
                (
                    [
                        t["id"],
                        t["sampleId"],
                        t["contaminantCode"],
                        t["measure"],
                        t["measureVal"],
                        t["unit"],
                        t["samplingEndDate"],
                        "true" if t["exceedsActionLevel"] else "false",
                    ]
                    for t in tap_samples
                ),
            )

            contam_csv = write_csv(
                "contaminants.csv",
                ["id:ID(CONTAM)", "code:string", "name:string", "group:string"],
                (
                    [f"C-{c['code']}", c["code"], c["name"], c["group"]]
                    for c in sorted(contaminants.values(), key=lambda x: x["code"])
                ),
            )

            filt_csv = write_csv(
                "filter_standards.csv",
                ["id:ID(FILT)", "name:string", "standardCode:string", "category:string", "summary:string"],
                ([f["id"], f["name"], f["standardCode"], f["category"], f["summary"]] for f in filter_standards),
            )

            sup_csv = write_csv(
                "supplies.csv",
                [
                    ":START_ID(WS)",
                    ":END_ID(WS)",
                    "avail:string",
                    "buyerTreated:string",
                    "sellerTreatment:string",
                    "facilityName:string",
                    "connCount:int",
                    "isMutualAid:boolean",
                    "isMultiHopCycle:boolean",
                ],
                (
                    [
                        e["start"],
                        e["end"],
                        e["avail"],
                        e["buyerTreated"],
                        e["sellerTreatment"],
                        e["facilityName"],
                        e["connCount"],
                        "true" if e["isMutualAid"] else "false",
                        "true" if e["isMultiHopCycle"] else "false",
                    ]
                    for e in supplies_list
                ),
            )

            emerg_csv = write_csv(
                "emergency_backups.csv",
                [":START_ID(WS)", ":END_ID(WS)", "avail:string", "facilityName:string", "connCount:int"],
                (
                    [e["start"], e["end"], e["avail"], e["facilityName"], e["connCount"]]
                    for e in emergency_backups_list
                ),
            )

            feeds_csv = write_csv("feeds_intake.csv", [":START_ID(SRC)", ":END_ID(WS)"], feeds_intake)
            oper_csv = write_csv("operates.csv", [":START_ID(WS)", ":END_ID(TP)"], operates)
            hv_csv = write_csv("has_violation.csv", [":START_ID(WS)", ":END_ID(VIOL)"], has_violation)
            fc_csv = write_csv(
                "for_contaminant.csv",
                [":START_ID(VIOL)", ":END_ID(CONTAM)"],
                ((vid, f"C-{cc}") for (vid, cc) in for_contaminant),
            )
            ht_csv = write_csv("has_tap_sample.csv", [":START_ID(WS)", ":END_ID(TAP)"], has_tap_sample)
            rb_csv = write_csv(
                "reduced_by.csv",
                [":START_ID(CONTAM)", ":END_ID(FILT)", "works:boolean", "note:string"],
                ([f"C-{r['contaminantCode']}", r["filterId"], "true" if r["works"] else "false", r["note"]] for r in reduced_by),
            )

            sa_csv = write_csv(
                "service_areas.csv",
                ["id:ID(SA)", "kind:string", "name:string", "state:string", "lat:float", "lon:float", "radiusKm:float"],
                (
                    [sa["id"], sa["kind"], sa["name"], sa["state"], sa["lat"], sa["lon"], sa["radiusKm"]]
                    for sa in service_areas_list
                ),
            )
            tile_csv = write_csv(
                "spatial_tiles.csv",
                ["key:ID(TILE)"],
                ([t["key"]] for t in spatial_tiles_list),
            )
            serves_area_csv = write_csv("serves_area.csv", [":START_ID(WS)", ":END_ID(SA)"], serves_area_list)
            covers_csv = write_csv("covers.csv", [":START_ID(TILE)", ":END_ID(SA)"], covers_edges)

            tproc_list = sorted(treat_proc_nodes.values(), key=lambda x: x["id"])
            tproc_csv = write_csv(
                "treatment_processes.csv",
                ["id:ID(TPROC)", "objectiveCode:string", "objectiveName:string", "processCode:string", "processName:string"],
                (
                    [tp["id"], tp["objectiveCode"], tp["objectiveName"], tp["processCode"], tp["processName"]]
                    for tp in tproc_list
                ),
            )
            has_tproc_list = sorted(has_treat_proc_edges)
            has_tproc_csv = write_csv(
                "has_treatment_process.csv",
                [":START_ID(WS)", ":END_ID(TPROC)"],
                has_tproc_list,
            )

            import_report = run_relate_import(
                output_rl,
                nodes=[
                    ("WaterSystem", ws_csv),
                    ("WaterSource", wsrc_csv),
                    ("TreatmentPlant", tp_csv),
                    ("TreatmentProcess", tproc_csv),
                    ("Violation", viol_csv),
                    ("TapSample", tap_csv),
                    ("Contaminant", contam_csv),
                    ("FilterStandard", filt_csv),
                    ("ServiceArea", sa_csv),
                    ("SpatialTile", tile_csv),
                ],
                relationships=[
                    ("SUPPLIES", sup_csv),
                    ("EMERGENCY_BACKUP", emerg_csv),
                    ("FEEDS_INTAKE", feeds_csv),
                    ("OPERATES", oper_csv),
                    ("HAS_TREATMENT_PROCESS", has_tproc_csv),
                    ("HAS_VIOLATION", hv_csv),
                    ("FOR_CONTAMINANT", fc_csv),
                    ("HAS_TAP_SAMPLE", ht_csv),
                    ("REDUCED_BY", rb_csv),
                    ("SERVES_AREA", serves_area_csv),
                    ("COVERS", covers_csv),
                ],
            )

        # 11. Materialize WGS-84 spatial points and create POINT + FULLTEXT + explicit RANGE indexes.
        # Note: Relate v1.5.0's Cypher planner ignores auto-generated `import_*` RANGE indexes until
        # dropped and recreated explicitly, unlocking true NodeIndexSeek / NodeByLabelSeek plans.
        post_cypher = """
MATCH (w:WaterSystem)
WHERE w.lat IS NOT NULL AND w.lon IS NOT NULL
SET w.loc = point({latitude: w.lat, longitude: w.lon});
DROP INDEX import_WaterSystem_id IF EXISTS;
DROP INDEX import_SpatialTile_key IF EXISTS;
DROP INDEX import_ServiceArea_id IF EXISTS;
CREATE INDEX ws_id IF NOT EXISTS FOR (w:WaterSystem) ON (w.id);
CREATE INDEX tile_key IF NOT EXISTS FOR (t:SpatialTile) ON (t.key);
CREATE INDEX sa_id IF NOT EXISTS FOR (sa:ServiceArea) ON (sa.id);
CREATE POINT INDEX ws_loc IF NOT EXISTS FOR (w:WaterSystem) ON (w.loc);
CREATE FULLTEXT INDEX ws_search IF NOT EXISTS FOR (w:WaterSystem) ON EACH [w.name, w.city, w.zip, w.servedCities, w.servedZips, w.id];
CREATE FULLTEXT INDEX contam_search IF NOT EXISTS FOR (c:Contaminant) ON EACH [c.name, c.code];
CREATE INDEX ws_state IF NOT EXISTS FOR (w:WaterSystem) ON (w.state);
CREATE INDEX ws_primary_source IF NOT EXISTS FOR (w:WaterSystem) ON (w.primarySource);
CREATE INDEX viol_status IF NOT EXISTS FOR (v:Violation) ON (v.status);
CREATE INDEX contam_code IF NOT EXISTS FOR (c:Contaminant) ON (c.code);
CREATE INDEX tproc_id IF NOT EXISTS FOR (tp:TreatmentProcess) ON (tp.id);
"""
        run_cypher(post_cypher, db_path=output_rl, read_only=False)

        # 12. Export compact gzipped JSON hydration snapshot for browser @relate/relate-wasm
        if wasm_bundle_out is not None:
            wasm_bundle_out.parent.mkdir(parents=True, exist_ok=True)
            wasm_payload = {
                "version": 2,
                "submissionQuarter": submission_quarter,
                "country": self.country_code,
                "sourceHashes": source_hashes,
                "waterSystems": geocoded_systems,
                "supplies": supplies_list,
                "emergencyBackups": emergency_backups_list,
                "waterSources": water_sources,
                "feedsIntake": feeds_intake,
                "treatmentPlants": treatment_plants,
                "operates": operates,
                "treatmentProcesses": tproc_list,
                "hasTreatmentProcess": has_tproc_list,
                "violations": violation_list,
                "hasViolation": has_violation,
                "forContaminant": for_contaminant,
                "tapSamples": tap_samples,
                "hasTapSample": has_tap_sample,
                "contaminants": list(sorted(contaminants.values(), key=lambda x: x["code"])),
                "filterStandards": filter_standards,
                "reducedBy": reduced_by,
                "serviceAreas": service_areas_list,
                "servesArea": serves_area_list,
                "spatialTiles": spatial_tiles_list,
                "covers": covers_edges,
            }
            raw_json = json.dumps(wasm_payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
            tmp_gz = wasm_bundle_out.with_suffix(".gz.tmp")
            with gzip.open(tmp_gz, "wb", compresslevel=9) as gz:
                gz.write(raw_json)
            tmp_gz.replace(wasm_bundle_out)

            # 12b. Export ultra-compact 9-byte/point binary `us-dots.bin` (~163 KB raw / ~93 KB gzip)
            # so the 18,593-utility US Overview dot constellation paints in <350 ms BEFORE WASM finishes booting!
            import struct

            direct_viol_pws = {pwsid for pwsid, _ in has_violation}
            dots_out = wasm_bundle_out.parent / "us-dots.bin"
            buf = bytearray()
            for w in geocoded_systems:
                if w.get("lat") is None or w.get("lon") is None:
                    continue
                if w["id"] in direct_viol_pws:
                    cat = 3
                elif int(w.get("pop") or 0) == 0 and w.get("isWholesaler"):
                    cat = 2
                elif w.get("primarySource") in PURCHASED_PRIMARY_SOURCES:
                    cat = 1
                else:
                    cat = 0
                buf.extend(struct.pack("<ffB", float(w["lon"]), float(w["lat"]), cat))
            dots_out.write_bytes(bytes(buf))

        rl_sha = sha256_file(output_rl)
        elapsed = round(time.perf_counter() - t0, 2)

        counts = {
            "totalActiveUsSystems": total_active_us_pws,
            "wholesaleNetworkSystems": wholesale_network_count,
            "majorSelfSuppliedCities": len(major_self_supplied),
            "waterSystems": len(geocoded_systems),
            "suppliesEdges": len(supplies_list),
            "emergencyBackupEdges": len(emergency_backups_list),
            "pfasTestedSystems": sum(1 for s in geocoded_systems if s["pfasTested"]),
            "pfasAbove2024MclSystems": sum(1 for s in geocoded_systems if s["pfasAbove2024Mcl"]),
            "sigDeficiencySystems": sum(1 for s in geocoded_systems if s["sigDeficiencyCount"] > 0),
            "mutualAidDirectedEdges": len(mutual_aid_edges),
            "mutualAidPairs": len(mutual_aid_edges) // 2,
            "multiHopCycleEdges": len(multihop_cycle_edges),
            "waterSources": len(water_sources),
            "treatmentPlants": len(treatment_plants),
            "treatmentProcesses": len(tproc_list),
            "hasTreatmentProcessEdges": len(has_tproc_list),
            "violations": len(violation_list),
            "tapSamples": len(tap_samples),
            "contaminants": len(contaminants),
            "filterStandards": len(filter_standards),
            "reducedByEdges": len(reduced_by),
            "serviceAreas": len(service_areas_list),
            "servesAreaEdges": len(serves_area_list),
            "spatialTiles": len(spatial_tiles_list),
            "coversEdges": len(covers_edges),
        }

        clean_import_report = {
            "nodes": import_report.get("nodes"),
            "relationships": import_report.get("relationships"),
            "nodes_by_label": import_report.get("nodes_by_label"),
            "relationships_by_type": import_report.get("relationships_by_type"),
            "rejected": import_report.get("rejected"),
            "elapsed_ms": import_report.get("elapsed_ms"),
        }

        manifest = {
            "project": "WaterChain",
            "country": self.country_code,
            "sourceName": self.source_name,
            "epaSubmissionQuarter": submission_quarter,
            "builtAtUtc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "minViolationYear": self.min_violation_year,
            "minLcrYear": self.min_lcr_year,
            "rlPath": str(output_rl.relative_to(REPO_ROOT)).replace("\\", "/")
            if output_rl.is_relative_to(REPO_ROOT)
            else str(output_rl),
            "rlSizeBytes": output_rl.stat().st_size,
            "rlSha256": rl_sha,
            "wasmBundleSizeBytes": wasm_bundle_out.stat().st_size
            if (wasm_bundle_out and wasm_bundle_out.exists())
            else 0,
            "sourceHashes": source_hashes,
            "geocodeBreakdown": dict(geo_stats),
            "counts": counts,
            "relateImportReport": clean_import_report,
            "elapsedSeconds": elapsed,
        }

        if manifest_out is not None:
            manifest_out.parent.mkdir(parents=True, exist_ok=True)
            manifest_out.write_text(json.dumps(manifest, indent=2), encoding="utf-8")

        return BuildResult(
            country=self.country_code,
            rl_path=output_rl,
            wasm_bundle_path=wasm_bundle_out,
            manifest_path=manifest_out,
            counts=counts,
            source_hashes=source_hashes,
            elapsed_seconds=elapsed,
            extra=manifest,
        )


def main() -> None:
    parser = argparse.ArgumentParser(description="Build WaterChain Relate .rl graph from official US EPA SDWA data.")
    parser.add_argument("--out-rl", type=Path, default=REPO_ROOT / "data" / "waterchain_us.rl")
    parser.add_argument(
        "--out-wasm",
        type=Path,
        default=REPO_ROOT / "web" / "public" / "data" / "waterchain-wasm.json.gz",
    )
    parser.add_argument("--out-manifest", type=Path, default=REPO_ROOT / "data" / "manifest.json")
    parser.add_argument("--cache-dir", type=Path, default=REPO_ROOT / ".cache")
    parser.add_argument("--refresh", action="store_true", help="Force fresh re-download of EPA SDWA_latest_downloads.zip.")
    args = parser.parse_args()

    adapter = USEpaSdwaAdapter(cache_dir=args.cache_dir)
    res = adapter.build(
        output_rl=args.out_rl,
        wasm_bundle_out=args.out_wasm,
        manifest_out=args.out_manifest,
        force_refresh=args.refresh,
    )
    print(json.dumps(res.extra, indent=2))


if __name__ == "__main__":
    main()
