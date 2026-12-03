"""Canonical 4-tier honest verdict engine and Relate trace orchestrator.

Scientifically honest water-supply evaluation:
- Never claims tap water is "unsafe" solely from an upstream violation.
- Separates pure purchased-primary chains (SWP/GWP/GUP) from own-source
  supplemental interties and bidirectional mutual-aid connections.
- Surfaces middleman re-treatment (buyerTreated='Y', active TreatmentPlants),
  official EPA cleanup/return-to-compliance (SOX, CALCULATED_RTC_DATE),
  recent downstream Lead/Copper tap samples (PB90/CU90), and local well blends.
- Makes UNKNOWN a first-class verdict when EPA treatment flags are blank ('U')
  or data is insufficient.
"""

from __future__ import annotations

from dataclasses import dataclass, field, asdict
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from waterchain.relate_runner import DEFAULT_DB_PATH, run_cypher

PURCHASED_PRIMARY_SOURCES = {"SWP", "GWP", "GUP"}

US_STATE_NAMES: Dict[str, str] = {
    "AL": "ALABAMA", "AK": "ALASKA", "AZ": "ARIZONA", "AR": "ARKANSAS",
    "CA": "CALIFORNIA", "CO": "COLORADO", "CT": "CONNECTICUT", "DE": "DELAWARE",
    "DC": "DISTRICT OF COLUMBIA", "FL": "FLORIDA", "GA": "GEORGIA", "HI": "HAWAII",
    "ID": "IDAHO", "IL": "ILLINOIS", "IN": "INDIANA", "IA": "IOWA",
    "KS": "KANSAS", "KY": "KENTUCKY", "LA": "LOUISIANA", "ME": "MAINE",
    "MD": "MARYLAND", "MA": "MASSACHUSETTS", "MI": "MICHIGAN", "MN": "MINNESOTA",
    "MS": "MISSISSIPPI", "MO": "MISSOURI", "MT": "MONTANA", "NE": "NEBRASKA",
    "NV": "NEVADA", "NH": "NEW HAMPSHIRE", "NJ": "NEW JERSEY", "NM": "NEW MEXICO",
    "NY": "NEW YORK", "NC": "NORTH CAROLINA", "ND": "NORTH DAKOTA", "OH": "OHIO",
    "OK": "OKLAHOMA", "OR": "OREGON", "PA": "PENNSYLVANIA", "RI": "RHODE ISLAND",
    "SC": "SOUTH CAROLINA", "SD": "SOUTH DAKOTA", "TN": "TENNESSEE", "TX": "TEXAS",
    "UT": "UTAH", "VT": "VERMONT", "VA": "VIRGINIA", "WA": "WASHINGTON",
    "WV": "WEST VIRGINIA", "WI": "WISCONSIN", "WY": "WYOMING", "PR": "PUERTO RICO",
    "VI": "VIRGIN ISLANDS", "GU": "GUAM", "AS": "AMERICAN SAMOA", "MP": "NORTHERN MARIANA ISLANDS",
}
US_STATE_BY_NAME: Dict[str, str] = {name: code for code, name in US_STATE_NAMES.items()}

_DBP_CODES = {"2950", "2456", "0400", "2920", "1009", "1011"}
_DISINFECTANT_CODES = {"0999", "1006", "1008"}
_ASBESTOS_CODES = {"1094"}
_MICROBIAL_CODES = {"8000", "3014", "3000", "3013", "0200", "0300", "0700", "0800", "0100"}
_LEAD_COPPER_CODES = {"5000", "5200", "1030", "1022", "PB90", "CU90"}
_RADIONUCLIDE_CODES = {"4000", "4006", "4010", "4020", "4030", "4101"}
_INORGANIC_CODES = {
    "1005", "1040", "1041", "1025", "1010", "1045", "1074",
    "1015", "1020", "1035", "1085", "1024", "1038",
}

_CHEM_TARGET_RULES = {
    "dbp": ({"B", "O"}, {"100", "101", "102", "105", "110", "115", "120", "125", "341", "480", "640"}),
    "disinfectant": ({"O", "B", "T"}, {"120", "121", "125", "341", "640"}),
    "asbestos": ({"P", "C"}, {"345", "346", "347", "348", "349", "520", "640"}),
    "microbial": (
        {"D", "P"},
        {"345", "346", "347", "348", "349", "400", "401", "403", "420", "421", "423", "461", "540", "541", "543", "720"},
    ),
    "lead_copper": ({"C"}, {"440", "441", "442", "443", "444", "445", "447", "449", "460", "640", "740"}),
    "inorganics": ({"I", "F", "M", "S"}, {"121", "341", "460", "480", "640"}),
    "radionuclides": ({"R", "S"}, {"460", "480", "640"}),
    "organics": ({"O", "B"}, {"100", "101", "102", "105", "110", "115", "120", "125", "341", "460", "640"}),
}


def classify_chem_class(code: str, name: str = "") -> str:
    c = str(code or "").strip().upper()
    n = str(name or "").upper()
    if c in _DISINFECTANT_CODES or "CHLORAMINE" in n or "CHLORINE DIOXIDE" in n or n.strip() == "CHLORINE":
        return "disinfectant"
    if c in _ASBESTOS_CODES or "ASBESTOS" in n:
        return "asbestos"
    if c in _DBP_CODES or any(k in n for k in ("TTHM", "TRIHALOMETHANE", "HAA5", "HALOACETIC", "DISINFECTION BYPRODUCT", "CHLORITE", "BROMATE", "CARBON, TOTAL")):
        return "dbp"
    if c in _MICROBIAL_CODES or any(k in n for k in ("COLIFORM", "E. COLI", "SURFACE WATER TREATMENT", "GROUNDWATER RULE", "TURBIDITY", "CRYPTOSPORIDIUM")):
        return "microbial"
    if c in _LEAD_COPPER_CODES or any(k in n for k in ("LEAD", "COPPER")):
        return "lead_copper"
    if c in _RADIONUCLIDE_CODES or any(k in n for k in ("RADIUM", "URANIUM", "ALPHA", "BETA", "RADIONUCLIDE")):
        return "radionuclides"
    if c in _INORGANIC_CODES or any(k in n for k in ("ARSENIC", "NITRATE", "NITRITE", "FLUORIDE", "BARIUM", "SELENIUM", "CHROMIUM", "MERCURY", "CADMIUM", "ANTIMONY", "CYANIDE")):
        return "inorganics"
    return "organics"


def assess_downstream_treatment(target: Dict[str, Any], ch: Dict[str, Any], viols: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Evaluate downstream EPA Treatment Plants & exact sdwis.treatment chemistry against the primary upstream contaminant."""
    chain_nodes = ch.get("chainNodes") or []
    down_nodes = chain_nodes[1:] if len(chain_nodes) >= 2 else [target]
    has_down_tp = any(int(n.get("tpCount") or 0) > 0 for n in down_nodes) or int(target.get("tpCount") or 0) > 0

    objs = set()
    procs = set()
    proc_names: List[str] = []
    for n in down_nodes:
        for oc in str(n.get("treatmentObjectives") or "").split("|"):
            if oc.strip():
                objs.add(oc.strip().upper())
        for pc in str(n.get("treatmentProcessCodes") or "").split("|"):
            if pc.strip():
                procs.add(pc.strip())
        for pn in str(n.get("treatmentProcesses") or "").split(" | "):
            pn_s = pn.strip()
            if pn_s and pn_s not in proc_names:
                proc_names.append(pn_s)

    has_proc_data = bool(objs or procs)
    sorted_viols = sort_violations_deterministically(viols or [])
    uncovered_viols: List[Dict[str, Any]] = []
    uncovered_classes: List[str] = []
    for v in sorted_viols:
        v_cls = classify_chem_class(v.get("contaminantCode", ""), v.get("contaminant", ""))
        req_objs, req_procs = _CHEM_TARGET_RULES[v_cls]
        covered = bool((objs & req_objs) or (procs & req_procs))
        if not covered:
            uncovered_viols.append(v)
            if v_cls not in uncovered_classes:
                uncovered_classes.append(v_cls)

    primary_v = uncovered_viols[0] if uncovered_viols else (sorted_viols[0] if sorted_viols else {})
    chem_cls = classify_chem_class(primary_v.get("contaminantCode", ""), primary_v.get("contaminant", ""))
    targets_primary = bool(has_proc_data and len(uncovered_viols) == 0)

    return {
        "hasDownstreamTp": has_down_tp,
        "hasProcessData": has_proc_data,
        "targetsPrimary": targets_primary,
        "chemClass": chem_cls,
        "uncoveredViolation": uncovered_viols[0] if uncovered_viols else None,
        "uncoveredHasOpen": any(bool(v.get("isOpen")) for v in uncovered_viols),
        "uncoveredClasses": uncovered_classes,
        "processNames": proc_names[:6],
        "objectiveCodes": sorted(objs),
    }


def echo_facility_url(pwsid: str) -> str:
    return f"https://echo.epa.gov/detailed-facility-report?fid={pwsid}"


def envirofacts_violations_url(pwsid: str) -> str:
    return f"https://data.epa.gov/efservice/VIOLATION/PWSID/{pwsid}/JSON"


def envirofacts_facilities_url(pwsid: str) -> str:
    return f"https://data.epa.gov/efservice/WATER_SYSTEM_FACILITY/PWSID/{pwsid}/JSON"


def sort_violations_deterministically(viols: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Deterministic ordering: open first, then newest beginDate desc, then violationId asc."""
    def _key(v: Dict[str, Any]):
        is_open = bool(v.get("isOpen"))
        bd = str(v.get("beginDate") or "")
        inv_bd = "".join(chr(255 - ord(c)) for c in bd.ljust(10, "0"))
        vid = str(v.get("violationId") or "")
        return (0 if is_open else 1, inv_bd, vid)

    return sorted(viols, key=_key)


def annotate_tap_samples_temporally(
    tap_samples: List[Dict[str, Any]],
    direct_violations: List[Dict[str, Any]],
    upstream_chains: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """Compare each local PB90/CU90 tap sample date against the LATEST relevant violation date.

    Uses `max()` (prioritizing open Lead/Copper or open violations when present) so a historical
    sample collected between an older 2022 violation and a newer 2025 violation is never falsely
    marked as post-violation clearance!
    """
    all_viols = list(direct_violations) + [
        v for ch in upstream_chains for v in (ch.get("violations") or [])
    ]
    lead_open_dates = [
        str(v.get("beginDate") or "")
        for v in all_viols
        if v.get("contaminantCode") in ("5000", "5200", "1030", "1022") and v.get("beginDate") and v.get("isOpen")
    ]
    lead_dates = [
        str(v.get("beginDate") or "")
        for v in all_viols
        if v.get("contaminantCode") in ("5000", "5200", "1030", "1022") and v.get("beginDate")
    ]
    open_any_dates = [str(v.get("beginDate") or "") for v in all_viols if v.get("beginDate") and v.get("isOpen")]
    any_dates = [str(v.get("beginDate") or "") for v in all_viols if v.get("beginDate")]

    if lead_open_dates:
        ref_date = max(lead_open_dates)
    elif lead_dates:
        ref_date = max(lead_dates)
    elif open_any_dates:
        ref_date = max(open_any_dates)
    elif any_dates:
        ref_date = max(any_dates)
    else:
        ref_date = ""

    out: List[Dict[str, Any]] = []
    for ts in tap_samples:
        rec = dict(ts)
        s_date = str(rec.get("samplingEndDate") or "")
        if ref_date and s_date and s_date < ref_date:
            rec["preDatesViolation"] = True
            rec["temporalStatus"] = "PRE_DATES_VIOLATION"
            rec["temporalNote"] = (
                f"Historical sample ({s_date}) pre-dates latest violation ({ref_date}) — does not prove post-violation clearance."
            )
        elif ref_date and s_date:
            rec["preDatesViolation"] = False
            rec["temporalStatus"] = "POST_VIOLATION"
            rec["temporalNote"] = f"Sample ({s_date}) collected on/after latest violation start ({ref_date})."
        else:
            rec["preDatesViolation"] = False
            rec["temporalStatus"] = "BASELINE"
            rec["temporalNote"] = "Latest baseline tap sample recorded in EPA SDWA."
        out.append(rec)
    out.sort(key=lambda x: (str(x.get("contaminantCode") or ""), str(x.get("samplingEndDate") or "")))
    return out


def _pick_default_chain_index(upstream_chains: List[Dict[str, Any]]) -> Optional[int]:
    """Pick the best display chain when no upstream violation drives the verdict:
    prefer a true origin producer (SW/GW/GU or named intakes) over a purchased relay,
    breaking ties by highest origin population and fewest hops."""
    if not upstream_chains:
        return None
    own_sources = {"SW", "GW", "GU"}
    best_idx = 0
    best_key = None
    for idx, ch in enumerate(upstream_chains):
        nodes = ch.get("chainNodes") or []
        orig = nodes[0] if nodes else {}
        is_own = 1 if (orig.get("primarySource") in own_sources or bool(orig.get("intakeNames"))) else 0
        is_pure = 1 if ch.get("isPurePurchasedChain") else 0
        pop = int(orig.get("pop") or 0)
        hops = int(ch.get("hops") or 99)
        key = (is_own, is_pure, pop, -hops, -idx)
        if best_key is None or key > best_key:
            best_key = key
            best_idx = idx
    return best_idx


def classify_verdict(
    target: Dict[str, Any],
    direct_violations: List[Dict[str, Any]],
    upstream_chains: List[Dict[str, Any]],
    cleanup_updates: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Compute the canonical 4-tier honest verdict from verified graph evidence."""
    direct_sorted = sort_violations_deterministically(direct_violations)
    updates = sorted(
        list(cleanup_updates or []),
        key=lambda u: str(u.get("recordedAt") or ""),
        reverse=True,
    )
    latest_sync = updates[0] if updates else None
    caveats = _collect_caveats(target, upstream_chains, latest_sync)

    open_direct = [v for v in direct_sorted if v.get("isOpen")]
    if direct_sorted:
        return {
            "tier": "DIRECT_VIOLATION",
            "subStatus": "OPEN" if open_direct else "RESOLVED",
            "treatmentReason": "DIRECT",
            "label": "Direct EPA Health Violation (Open)" if open_direct else "Direct EPA Health Violation (Resolved)",
            "severity": "alert" if open_direct else "amber",
            "summary": (
                f"{target['name']} has {len(direct_sorted)} recorded direct EPA health-based "
                f"violation(s) (2022-2026), including {len(open_direct)} still open/unaddressed."
                if open_direct
                else f"{target['name']} has {len(direct_sorted)} direct EPA health-based "
                f"violation(s) (2022-2026), all marked Resolved/Archived by regulators."
            ),
            "caveats": caveats,
            "latestSyncUpdate": latest_sync,
            "primaryChainIndex": _pick_default_chain_index(upstream_chains),
        }

    untreated_open: List[Tuple[int, Dict[str, Any], str, Dict[str, Any]]] = []
    untreated_resolved: List[Tuple[int, Dict[str, Any], str, Dict[str, Any]]] = []
    unknown_chains: List[Tuple[int, Dict[str, Any], str, Dict[str, Any]]] = []
    retreated_chains: List[Tuple[int, Dict[str, Any], str, Dict[str, Any]]] = []
    supplemental_chains: List[Tuple[int, Dict[str, Any]]] = []

    for idx, ch in enumerate(upstream_chains):
        viols = sort_violations_deterministically(ch.get("violations") or [])
        if not viols:
            continue
        is_pure = bool(ch.get("isPurePurchasedChain"))
        flags = [str(f or "U").upper() for f in (ch.get("pipeTreatedFlags") or [])]
        any_treated_y = any(f == "Y" for f in flags)
        all_explicit_n = len(flags) > 0 and all(f == "N" for f in flags)
        has_partial_p = any(f == "P" for f in flags)
        has_open = any(bool(v.get("isOpen")) for v in viols)
        t_info = assess_downstream_treatment(target, ch, viols)

        if not is_pure:
            supplemental_chains.append((idx, ch))
            continue

        if any_treated_y:
            if t_info["hasProcessData"] and t_info["targetsPrimary"]:
                retreated_chains.append((idx, ch, "TARGETED_TREATMENT", t_info))
            elif t_info["hasProcessData"] and not t_info["targetsPrimary"]:
                # Downstream EPA sdwis.treatment confirms it runs ONLY non-targeted processes
                # for at least one upstream contaminant class (e.g., Chlorination vs HAA5/TTHM/Lead/Arsenic)!
                bucket = untreated_open if t_info["uncoveredHasOpen"] else untreated_resolved
                bucket.append((idx, ch, "NON_TARGETED_TREATMENT_ONLY", t_info))
            elif not t_info["hasDownstreamTp"]:
                # EPA reporting trap (e.g., Howard County MD): 'Y' reflects seller filtration,
                # with ZERO active downstream treatment plants and ZERO sdwis.treatment rows!
                bucket = untreated_open if has_open else untreated_resolved
                bucket.append((idx, ch, "SELLER_TREATED_FLAG_NO_LOCAL_TP", t_info))
            else:
                retreated_chains.append((idx, ch, "RETREATED", t_info))
        elif all_explicit_n:
            bucket = untreated_open if has_open else untreated_resolved
            bucket.append((idx, ch, "EXPLICIT_UNTREATED", t_info))
        elif has_partial_p:
            # Zero-assumption check on parallel-pipe ('P') connections:
            # if downstream has NO treatment plant AND NO sdwis.treatment rows, OR its processes
            # do not chemically target every upstream contaminant class, neither pipe removes it!
            if not t_info["hasDownstreamTp"] and not t_info["hasProcessData"]:
                bucket = untreated_open if has_open else untreated_resolved
                bucket.append((idx, ch, "SELLER_TREATED_FLAG_NO_LOCAL_TP", t_info))
            elif t_info["hasProcessData"] and not t_info["targetsPrimary"]:
                bucket = untreated_open if t_info["uncoveredHasOpen"] else untreated_resolved
                bucket.append((idx, ch, "NON_TARGETED_TREATMENT_ONLY", t_info))
            else:
                unknown_chains.append((idx, ch, "PARTIAL_PIPE_TREATMENT", t_info))
        else:
            # Blank pipe treatment flag ('U') — resolve deterministically using EPA sdwis.treatment & tpCount!
            if t_info["hasProcessData"] and t_info["targetsPrimary"]:
                retreated_chains.append((idx, ch, "TARGETED_TREATMENT", t_info))
            elif t_info["hasProcessData"] and not t_info["targetsPrimary"]:
                bucket = untreated_open if t_info["uncoveredHasOpen"] else untreated_resolved
                bucket.append((idx, ch, "BLANK_FLAG_NON_TARGETED_TP", t_info))
            elif not t_info["hasDownstreamTp"]:
                bucket = untreated_open if has_open else untreated_resolved
                bucket.append((idx, ch, "BLANK_FLAG_ZERO_LOCAL_TP", t_info))
            else:
                unknown_chains.append((idx, ch, "UPSTREAM_TREATMENT_UNKNOWN", t_info))

    def _untreated_summary(top: Dict[str, Any], reason: str, t_info: Dict[str, Any], is_open: bool) -> str:
        top_v = (
            t_info.get("uncoveredViolation")
            if reason in ("NON_TARGETED_TREATMENT_ONLY", "BLANK_FLAG_NON_TARGETED_TP") and t_info.get("uncoveredViolation")
            else (top.get("violations") or [{}])[0]
        )
        contam = top_v.get("contaminant") or "a regulated contaminant"
        state_word = "an open/unaddressed" if is_open else "a resolved 2022-2026"
        hops_txt = f"{top['hops']} hop{'s' if top['hops'] != 1 else ''} away"
        procs_txt = ", ".join(t_info["processNames"][:3])
        if reason == "SELLER_TREATED_FLAG_NO_LOCAL_TP":
            return (
                f"{target['name']} shows 0 local EPA violations, but upstream supplier {top['upstreamName']} ({hops_txt}) "
                f"had {state_word} {contam} violation. Although EPA marks the wholesale pipe as treated by the seller, "
                f"EPA lists 0 active downstream treatment plants along this route."
            )
        if reason in ("NON_TARGETED_TREATMENT_ONLY", "BLANK_FLAG_NON_TARGETED_TP"):
            return (
                f"{target['name']} shows 0 local EPA violations, but upstream supplier {top['upstreamName']} ({hops_txt}) "
                f"had {state_word} {contam} violation. Downstream plant processes on file in EPA ({procs_txt}) do not "
                f"target {contam} — check local tap results."
            )
        if reason == "BLANK_FLAG_ZERO_LOCAL_TP":
            return (
                f"{target['name']} shows 0 local EPA violations, but upstream supplier {top['upstreamName']} ({hops_txt}) "
                f"had {state_word} {contam} violation. EPA left the pipe treatment flag blank and lists 0 active "
                f"downstream treatment plants along this route."
            )
        return (
            f"{target['name']} shows 0 local EPA violations, but upstream supplier {top['upstreamName']} ({hops_txt}) "
            f"had {state_word} {contam} violation with no downstream re-treatment recorded along the wholesale chain."
        )

    if untreated_open:
        top_idx, top, reason, t_info = untreated_open[0]
        return {
            "tier": "UPSTREAM_UNTREATED",
            "subStatus": "OPEN",
            "treatmentReason": reason,
            "label": "Upstream Violation (OPEN) · Check Recommended",
            "severity": "alert",
            "summary": _untreated_summary(top, reason, t_info, True),
            "caveats": caveats,
            "latestSyncUpdate": latest_sync,
            "primaryChainIndex": top_idx,
        }

    if untreated_resolved:
        top_idx, top, reason, t_info = untreated_resolved[0]
        return {
            "tier": "UPSTREAM_UNTREATED",
            "subStatus": "RESOLVED",
            "treatmentReason": reason,
            "label": "Upstream Violation (Resolved) · Check Recommended",
            "severity": "alert",
            "summary": _untreated_summary(top, reason, t_info, False),
            "caveats": caveats,
            "latestSyncUpdate": latest_sync,
            "primaryChainIndex": top_idx,
        }

    if unknown_chains:
        top_idx, top, sub_st, t_info = unknown_chains[0]
        hops_txt = f"{top['hops']} hop{'s' if top['hops'] != 1 else ''} away"
        if sub_st == "PARTIAL_PIPE_TREATMENT":
            lbl = "Partially Treated Wholesale Connection"
            summ = (
                f"Upstream supplier {top['upstreamName']} ({hops_txt}) had a 2022-2026 EPA health violation, and EPA "
                f"records multiple pipes along this connection where some are treated and others are untreated."
            )
        else:
            lbl = "Unknown — EPA Treatment Process Not Listed"
            summ = (
                f"Upstream supplier {top['upstreamName']} ({hops_txt}) had a 2022-2026 EPA health violation. Downstream "
                f"operates a treatment plant, but EPA left both the pipe flag and treatment process list blank — confirm directly with your utility."
            )
        return {
            "tier": "UNKNOWN",
            "subStatus": sub_st,
            "treatmentReason": sub_st,
            "label": lbl,
            "severity": "amber",
            "summary": summ,
            "caveats": caveats,
            "latestSyncUpdate": latest_sync,
            "primaryChainIndex": top_idx,
        }

    if retreated_chains:
        top_idx, top, sub_st, t_info = retreated_chains[0]
        hops_txt = f"{top['hops']} hop{'s' if top['hops'] != 1 else ''} away"
        top_v = (top.get("violations") or [{}])[0]
        contam = top_v.get("contaminant") or "this contaminant"
        procs_txt = ", ".join(t_info["processNames"][:3])
        if sub_st == "TARGETED_TREATMENT" and procs_txt:
            lbl = "Targeted Downstream Treatment On File"
            summ = (
                f"Upstream supplier {top['upstreamName']} ({hops_txt}) had a 2022-2026 {contam} notice, and EPA's "
                f"treatment registry lists downstream processes targeting this contaminant class ({procs_txt})."
            )
        else:
            lbl = "Downstream Treatment Plant Recorded — Verify Process"
            summ = (
                f"Upstream supplier {top['upstreamName']} ({hops_txt}) had a 2022-2026 {contam} notice. EPA records "
                f"downstream treatment at an active treatment plant, though specific processes are not listed in EPA's registry — verify with your utility."
            )
        return {
            "tier": "UPSTREAM_RETREATED_OR_SUPPLEMENTAL",
            "subStatus": sub_st,
            "treatmentReason": sub_st,
            "label": lbl,
            "severity": "safe",
            "summary": summ,
            "caveats": caveats,
            "latestSyncUpdate": latest_sync,
            "primaryChainIndex": top_idx,
        }

    if supplemental_chains:
        top_idx, top = supplemental_chains[0]
        return {
            "tier": "UPSTREAM_RETREATED_OR_SUPPLEMENTAL",
            "subStatus": "SUPPLEMENTAL",
            "treatmentReason": "SUPPLEMENTAL",
            "label": "Context Only — Own-Source Secondary Link",
            "severity": "safe",
            "summary": (
                f"{target['name']} produces its own primary water and only connects to {top['upstreamName']} "
                f"as a secondary wholesale link (not sole-source dependency)."
            ),
            "caveats": caveats,
            "latestSyncUpdate": latest_sync,
            "primaryChainIndex": top_idx,
        }

    return {
        "tier": "NO_RECORDED_VIOLATION",
        "subStatus": "CLEAN_WINDOW",
        "treatmentReason": "CLEAN",
        "label": "No 2022–2026 Health Violations Recorded",
        "severity": "safe",
        "summary": (
            f"No 2022–2026 health-based EPA SDWA violations were recorded for {target['name']} "
            f"or its permanent upstream wholesale suppliers."
        ),
        "caveats": caveats,
        "latestSyncUpdate": latest_sync,
        "primaryChainIndex": _pick_default_chain_index(upstream_chains),
    }


def _collect_caveats(
    target: Dict[str, Any],
    upstream_chains: List[Dict[str, Any]],
    latest_sync: Optional[Dict[str, Any]] = None,
) -> List[str]:
    caveats: List[str] = []
    if target.get("hasLocalWells"):
        cnt = target.get("localWellCount", 0)
        caveats.append(
            f"Blended supply: {target['name']} also operates {cnt} active local groundwater well(s) in addition to purchased wholesale water."
        )
    if target.get("tpCount", 0) > 0:
        tprocs = str(target.get("treatmentProcesses") or "").strip()
        if tprocs:
            caveats.append(
                f"Local EPA treatment processes ({target['tpCount']} plant(s)): {tprocs} (EPA lists process presence, not operating dosage)."
            )
        else:
            caveats.append(
                f"Local treatment facilities: {target['name']} lists {target['tpCount']} active EPA treatment plant(s) — confirm with the utility whether they treat purchased water or local wells."
            )
    if any(
        classify_chem_class(v.get("contaminantCode", ""), v.get("contaminant", "")) == "lead_copper"
        for ch in upstream_chains
        for v in (ch.get("violations") or [])
    ):
        caveats.append(
            "Lead & Copper plumbing context: lead and copper primarily enter water from local service lines and household plumbing; an upstream Lead & Copper Rule notice matters because corrosive water chemistry can travel through wholesale pipes — check local tap lab tests."
        )
    direct_sellers = {
        ch["chainNodes"][-2]["id"]
        for ch in upstream_chains
        if ch.get("chainNodes") and len(ch["chainNodes"]) >= 2
    }
    if len(direct_sellers) >= 2:
        viol_branches = {
            ch["chainNodes"][-2]["id"]
            for ch in upstream_chains
            if ch.get("violations") and ch.get("chainNodes") and len(ch["chainNodes"]) >= 2
        }
        if viol_branches and len(viol_branches) < len(direct_sellers):
            caveats.append(
                f"BLENDED_MULTI_SOURCE: {target['name']} receives permanent wholesale water from {len(direct_sellers)} direct suppliers ({len(direct_sellers) - len(viol_branches)} clean branch(es) and {len(viol_branches)} branch(es) with upstream violations)."
            )
    if any(not ch.get("isPurePurchasedChain") for ch in upstream_chains):
        caveats.append(
            "Supplemental intertie present: at least one connection feeds an own-source system (not sole-source purchased water)."
        )
    if any("U" in (ch.get("pipeTreatedFlags") or []) or "P" in (ch.get("pipeTreatedFlags") or []) for ch in upstream_chains):
        caveats.append(
            "Incomplete EPA metadata: at least one wholesale pipe has a blank ('U') or partial ('P') IS_SOURCE_TREATED_IND flag."
        )
    if target.get("pfasAbove2024Mcl") and target.get("pfasSummary"):
        caveats.append(
            f"EPA UCMR 5 PFAS detection: {target['pfasSummary']} (EPA April 2024 final MCL compliance starts 2029, so PFAS does not appear in SDWA violations yet — NSF-53 Activated Carbon or NSF-58 RO reduces PFAS)."
        )
    elif not target.get("pfasTested"):
        up_pfas = next(
            (
                n
                for ch in upstream_chains
                if ch.get("isPurePurchasedChain")
                for n in (ch.get("chainNodes") or [])[:-1]
                if n.get("pfasAbove2024Mcl") and n.get("pfasSummary")
            ),
            None,
        )
        if up_pfas:
            caveats.append(
                f"Upstream EPA UCMR 5 PFAS blind spot: {target['name']} was not tested in UCMR 5, but upstream supplier {up_pfas['name']} ({up_pfas['id']}) detected {up_pfas['pfasSummary']} (EPA 2024 PFAS compliance starts 2029; NSF-53 Carbon or NSF-58 RO reduces PFAS)."
            )
    if int(target.get("sigDeficiencyCount") or 0) > 0:
        caveats.append(
            f"EPA Sanitary Survey inspection: {target['sigDeficiencyCount']} physical Significant Deficiency finding(s) recorded in 2022–2026 (latest {target.get('sigDeficiencyDate') or 'recent'}: {target.get('sigDeficiencyAreas') or 'see EPA ECHO'})."
        )
    if latest_sync:
        caveats.append(
            f"Live EPA sync attached ({latest_sync.get('recordedAt')}): {latest_sync.get('note')}"
        )
    return caveats


def resolve_system_id(query_text: str, *, db_path: Path | str = DEFAULT_DB_PATH) -> List[Dict[str, Any]]:
    """Resolve a US PWSID, 5-digit ZIP, city, served area, or system name to candidate WaterSystems.

    Combines Relate full-text index (`ws_search`) with offline `(:ServiceArea)` matches
    and ranks using population-weighted relevance (matching the browser engine) so major
    municipal utilities (e.g., NYC 8.27M, SFPUC 848k, Miami-Dade 2.38M) always rank #1.
    """
    import math
    import re as _re

    q = (query_text or "").strip()
    if not q:
        return []
    q_up = q.upper()

    # Exact PWSID match first
    exact = run_cypher(
        """
        MATCH (w:WaterSystem {id: $id})
        RETURN w.id AS id, w.name AS name, w.state AS state, w.city AS city,
               w.zip AS zip, w.pop AS pop, w.primarySource AS primarySource,
               w.isSchoolOrDaycare AS isSchoolOrDaycare, w.lat AS lat, w.lon AS lon
        """,
        db_path=db_path,
        params={"id": q_up},
    )
    if exact.rows:
        return exact.rows

    # Exact full US state name or 2-letter state code lookup (e.g. "North Carolina" -> NC top utilities)
    q_norm = " ".join(q_up.split())
    state_code = US_STATE_BY_NAME.get(q_norm) or (q_norm if len(q_norm) == 2 and q_norm in US_STATE_NAMES else None)
    if state_code:
        st_rows = run_cypher(
            """
            MATCH (w:WaterSystem {state: $st})
            RETURN w.id AS id, w.name AS name, w.state AS state, w.city AS city,
                   w.zip AS zip, w.pop AS pop, w.primarySource AS primarySource,
                   w.isSchoolOrDaycare AS isSchoolOrDaycare, w.lat AS lat, w.lon AS lon
            ORDER BY w.pop DESC
            LIMIT 15
            """,
            db_path=db_path,
            params={"st": state_code},
        ).rows
        if st_rows:
            return st_rows

    safe_q = "".join(ch if ch.isalnum() or ch in (" ", "-", "_") else " " for ch in q).strip()
    if not safe_q:
        return []
    terms = [t for t in safe_q.upper().split() if t]
    is_zip = bool(_re.fullmatch(r"\d{5}(-\d{4})?", q))

    # Candidate pool 1: Relate full-text index (`ws_search`) — prefer AND for multi-word queries
    ft_query = " AND ".join(terms) if len(terms) > 1 else safe_q
    ft = run_cypher(
        """
        CALL db.index.fulltext.queryNodes('ws_search', $q) YIELD node, score
        RETURN node.id AS id, node.name AS name, node.state AS state, node.city AS city,
               node.zip AS zip, node.pop AS pop, node.primarySource AS primarySource,
               node.isSchoolOrDaycare AS isSchoolOrDaycare, node.lat AS lat, node.lon AS lon,
               coalesce(node.servedCities, '') AS servedCities,
               coalesce(node.servedZips, '') AS servedZips,
               score
        ORDER BY score DESC, node.pop DESC
        LIMIT 80
        """,
        db_path=db_path,
        params={"q": ft_query},
    ).rows

    # Candidate pool 2: Offline EPA (:ServiceArea) matches (e.g. "San Francisco" -> CA3810011 SFPUC)
    sa_rows = run_cypher(
        """
        MATCH (w:WaterSystem)-[:SERVES_AREA]->(sa:ServiceArea)
        WHERE toUpper(sa.name) CONTAINS $qUp
        RETURN DISTINCT w.id AS id, w.name AS name, w.state AS state, w.city AS city,
               w.zip AS zip, w.pop AS pop, w.primarySource AS primarySource,
               w.isSchoolOrDaycare AS isSchoolOrDaycare, w.lat AS lat, w.lon AS lon,
               coalesce(w.servedCities, '') AS servedCities,
               coalesce(w.servedZips, '') AS servedZips,
               sa.name AS matchedArea
        ORDER BY w.pop DESC
        LIMIT 40
        """,
        db_path=db_path,
        params={"qUp": q_up},
    ).rows

    # Fallback OR full-text only if AND + ServiceArea both empty
    if not ft and not sa_rows and len(terms) > 1:
        ft = run_cypher(
            """
            CALL db.index.fulltext.queryNodes('ws_search', $q) YIELD node, score
            RETURN node.id AS id, node.name AS name, node.state AS state, node.city AS city,
                   node.zip AS zip, node.pop AS pop, node.primarySource AS primarySource,
                   node.isSchoolOrDaycare AS isSchoolOrDaycare, node.lat AS lat, node.lon AS lon,
                   coalesce(node.servedCities, '') AS servedCities,
                   coalesce(node.servedZips, '') AS servedZips,
                   score
            ORDER BY score DESC, node.pop DESC
            LIMIT 40
            """,
            db_path=db_path,
            params={"q": safe_q},
        ).rows

    by_id: Dict[str, Dict[str, Any]] = {}
    sa_areas: Dict[str, List[str]] = {}
    for r in ft:
        by_id[r["id"]] = r
    for r in sa_rows:
        pid = r["id"]
        if pid not in by_id:
            by_id[pid] = r
        if r.get("matchedArea"):
            sa_areas.setdefault(pid, []).append(str(r["matchedArea"]).upper())

    scored: List[Tuple[float, int, Dict[str, Any]]] = []
    for pid, r in by_id.items():
        name_up = str(r.get("name") or "").upper()
        city_up = str(r.get("city") or "").upper()
        zip_str = str(r.get("zip") or "")
        served_up = " ".join(
            [str(r.get("servedCities") or "").upper(), str(r.get("servedZips") or "").upper()]
            + sa_areas.get(pid, [])
        )
        hay = f"{pid} {name_up} {city_up} {str(r.get('state') or '').upper()} {zip_str} {served_up}"
        all_terms = all(t in hay for t in terms)
        pop = int(r.get("pop") or 0)

        sc = 0.0
        if pid == q_up:
            sc += 300.0
        elif is_zip and zip_str.startswith(q[:5]):
            sc += 150.0
        elif name_up == q_up:
            sc += 58.0
        elif name_up.startswith(q_up):
            sc += 54.0 if city_up == q_up else 44.0
        elif city_up == q_up:
            sc += 42.0
        elif q_up in served_up:
            sc += 38.0
        elif q_up in name_up:
            sc += 30.0
        elif all_terms:
            sc += 18.0
        else:
            sc += 5.0
        if not all_terms:
            sc -= 35.0
        sc += math.log10(max(1, pop)) * 14.0
        if pop >= 10000 and r.get("primarySource") in {"SWP", "GWP", "GUP"}:
            sc += 2.0

        clean_row = {
            k: r[k]
            for k in ("id", "name", "state", "city", "zip", "pop", "primarySource", "isSchoolOrDaycare", "lat", "lon")
            if k in r
        }
        scored.append((sc, pop, clean_row))

    scored.sort(key=lambda item: (-item[0], -item[1], item[2]["id"]))
    return [item[2] for item in scored[:15]]


def trace_system(pwsid: str, *, db_path: Path | str = DEFAULT_DB_PATH) -> Dict[str, Any]:
    """Run a full multi-hop Relate Cypher trace for one WaterSystem and compute its 4-tier verdict."""
    pid = pwsid.strip().upper()
    total_ms = 0.0

    # 1. Target details via sequential WITH-collect stages (eliminates 6-way OPTIONAL MATCH Cartesian product!)
    q_target = """
    MATCH (w:WaterSystem {id: $pwsid})
    OPTIONAL MATCH (w)-[:HAS_VIOLATION]->(v:Violation)
    WITH w, collect(DISTINCT CASE WHEN v IS NULL THEN NULL ELSE {
      id: v.id, violationId: v.violationId, contaminantCode: v.contaminantCode,
      contaminant: v.contaminant, category: v.category, measure: v.measure,
      mcl: v.mcl, unit: v.unit, beginDate: v.beginDate, endDate: v.endDate,
      status: v.status, rtcDate: v.rtcDate, enfCode: v.enfCode, enfDesc: v.enfDesc,
      hasSox: v.hasSox, hasPublicNotice: v.hasPublicNotice, isOpen: v.isOpen, pnTier: v.pnTier
    } END) AS directViolations
    OPTIONAL MATCH (w)-[:HAS_TAP_SAMPLE]->(ts:TapSample)
    WITH w, directViolations, collect(DISTINCT CASE WHEN ts IS NULL THEN NULL ELSE {
      sampleId: ts.sampleId, contaminantCode: ts.contaminantCode, measure: ts.measure,
      measureVal: ts.measureVal, unit: ts.unit, samplingEndDate: ts.samplingEndDate,
      exceedsActionLevel: ts.exceedsActionLevel
    } END) AS tapSamples
    OPTIONAL MATCH (ws:WaterSource)-[:FEEDS_INTAKE]->(w)
    WITH w, directViolations, tapSamples, collect(DISTINCT CASE WHEN ws IS NULL THEN NULL ELSE {
      id: ws.id, name: ws.name, facilityType: ws.facilityType, waterType: ws.waterType
    } END) AS waterSources
    OPTIONAL MATCH (w)-[:OPERATES]->(tp:TreatmentPlant)
    WITH w, directViolations, tapSamples, waterSources,
         collect(DISTINCT CASE WHEN tp IS NULL THEN NULL ELSE {id: tp.id, name: tp.name} END) AS treatmentPlants
    OPTIONAL MATCH (w)-[:HAS_CLEANUP_UPDATE]->(cu:CleanupUpdate)
    WITH w, directViolations, tapSamples, waterSources, treatmentPlants,
         collect(DISTINCT CASE WHEN cu IS NULL THEN NULL ELSE {
           recordedAt: cu.recordedAt, sourceUrl: cu.sourceUrl, note: cu.note,
           openViolationCount: cu.openViolationCount
         } END) AS cleanupUpdates
    OPTIONAL MATCH (m:WaterSystem)-[mr:SUPPLIES]->(w) WHERE mr.isMutualAid = true
    RETURN w.id AS id, w.name AS name, w.state AS state, w.city AS city, w.zip AS zip,
           w.pop AS pop, w.pwsType AS pwsType, w.primarySource AS primarySource,
           w.isWholesaler AS isWholesaler, w.isSchoolOrDaycare AS isSchoolOrDaycare,
           w.hasLocalWells AS hasLocalWells, w.localWellCount AS localWellCount,
           w.tpCount AS tpCount, w.serviceAreas AS serviceAreas,
           w.officePhone AS officePhone, w.country AS country,
           w.lat AS lat, w.lon AS lon, w.geoSource AS geoSource,
           w.intakeNames AS intakeNames,
           w.treatmentObjectives AS treatmentObjectives,
           w.treatmentProcessCodes AS treatmentProcessCodes,
           w.treatmentProcesses AS treatmentProcesses,
           coalesce(w.pfasTested, false) AS pfasTested,
           coalesce(w.pfasAbove2024Mcl, false) AS pfasAbove2024Mcl,
           coalesce(w.pfasMaxPpt, 0.0) AS pfasMaxPpt,
           coalesce(w.pfasSummary, '') AS pfasSummary,
           coalesce(w.sigDeficiencyCount, 0) AS sigDeficiencyCount,
           coalesce(w.sigDeficiencyDate, '') AS sigDeficiencyDate,
           coalesce(w.sigDeficiencyAreas, '') AS sigDeficiencyAreas,
           directViolations,
           tapSamples,
           waterSources,
           treatmentPlants,
           cleanupUpdates,
           collect(DISTINCT CASE WHEN m IS NULL THEN NULL ELSE {id: m.id, name: m.name} END) AS mutualAidPeers
    """
    r_target = run_cypher(q_target, db_path=db_path, params={"pwsid": pid})
    total_ms += r_target.elapsed_ms
    if not r_target.rows:
        raise ValueError(f"WaterSystem '{pid}' not found in {db_path}")

    row = r_target.rows[0]
    direct_viols = sort_violations_deterministically(
        [x for x in (row.pop("directViolations") or []) if x is not None]
    )
    raw_tap_samples = [x for x in (row.pop("tapSamples") or []) if x is not None]
    water_sources = [x for x in (row.pop("waterSources") or []) if x is not None]
    treatment_plants = [x for x in (row.pop("treatmentPlants") or []) if x is not None]
    cleanup_updates = [x for x in (row.pop("cleanupUpdates") or []) if x is not None]
    mutual_aid = [x for x in (row.pop("mutualAidPeers") or []) if x is not None]
    target = row

    # 2. Multi-hop upstream permanent non-mutual-aid node-simple paths (1..5 hops, target-anchored)
    q_up = """
    MATCH (target:WaterSystem {id: $pwsid})
    MATCH p = (target)<-[rels:SUPPLIES*1..5]-(src:WaterSystem)
    WHERE all(r IN rels WHERE r.isMutualAid = false)
      AND src.id <> target.id
      AND all(i IN range(0, size(nodes(p)) - 2) WHERE none(j IN range(i + 1, size(nodes(p)) - 1) WHERE nodes(p)[i].id = nodes(p)[j].id))
    WITH p, src, reverse(nodes(p)) AS orderedNodes, reverse(rels) AS orderedRels
    WITH p, src, orderedNodes, orderedRels,
         all(n IN tail(orderedNodes) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP']) AS isPurePurchasedChain
    OPTIONAL MATCH (src)-[:HAS_VIOLATION]->(v:Violation)
    OPTIONAL MATCH (src)-[:HAS_CLEANUP_UPDATE]->(cu:CleanupUpdate)
    RETURN length(p) AS hops,
           isPurePurchasedChain,
           [n IN orderedNodes | {
             id: n.id, name: n.name, state: n.state, city: n.city, pop: n.pop,
             primarySource: n.primarySource, hasLocalWells: n.hasLocalWells,
             tpCount: n.tpCount, officePhone: n.officePhone, lat: n.lat, lon: n.lon,
             intakeNames: n.intakeNames,
             treatmentObjectives: n.treatmentObjectives,
             treatmentProcessCodes: n.treatmentProcessCodes,
             treatmentProcesses: n.treatmentProcesses,
             pfasTested: coalesce(n.pfasTested, false),
             pfasAbove2024Mcl: coalesce(n.pfasAbove2024Mcl, false),
             pfasMaxPpt: coalesce(n.pfasMaxPpt, 0.0),
             pfasSummary: coalesce(n.pfasSummary, ''),
             sigDeficiencyCount: coalesce(n.sigDeficiencyCount, 0),
             sigDeficiencyDate: coalesce(n.sigDeficiencyDate, ''),
             sigDeficiencyAreas: coalesce(n.sigDeficiencyAreas, '')
           }] AS chainNodes,
           [r IN orderedRels | {
             buyerTreated: r.buyerTreated, sellerTreatment: r.sellerTreatment,
             facilityName: r.facilityName, connCount: r.connCount,
             isMultiHopCycle: r.isMultiHopCycle
           }] AS chainPipes,
           src.id AS upstreamId,
           src.name AS upstreamName,
           collect(DISTINCT CASE WHEN v IS NULL THEN NULL ELSE {
             id: v.id, violationId: v.violationId, contaminantCode: v.contaminantCode,
             contaminant: v.contaminant, category: v.category, measure: v.measure,
             mcl: v.mcl, unit: v.unit, beginDate: v.beginDate, endDate: v.endDate,
             status: v.status, rtcDate: v.rtcDate, enfCode: v.enfCode, enfDesc: v.enfDesc,
             hasSox: v.hasSox, hasPublicNotice: v.hasPublicNotice, isOpen: v.isOpen, pnTier: v.pnTier
           } END) AS violations,
           collect(DISTINCT CASE WHEN cu IS NULL THEN NULL ELSE {
             pwsid: src.id, recordedAt: cu.recordedAt, sourceUrl: cu.sourceUrl,
             note: cu.note, openViolationCount: cu.openViolationCount
           } END) AS upstreamCleanupUpdates
    ORDER BY hops ASC, src.id ASC
    """
    r_up = run_cypher(q_up, db_path=db_path, params={"pwsid": pid})
    total_ms += r_up.elapsed_ms

    upstream_chains: List[Dict[str, Any]] = []
    contaminant_codes: List[str] = [v["contaminantCode"] for v in direct_viols if v.get("contaminantCode")]
    all_cleanup_updates = list(cleanup_updates)
    for ch in r_up.rows:
        viols = sort_violations_deterministically(
            [x for x in (ch.get("violations") or []) if x is not None]
        )
        for cu in (ch.get("upstreamCleanupUpdates") or []):
            if cu is not None:
                all_cleanup_updates.append(cu)
        for v in viols:
            if v.get("contaminantCode") and v["contaminantCode"] not in contaminant_codes:
                contaminant_codes.append(v["contaminantCode"])
        upstream_chains.append(
            {
                "hops": ch["hops"],
                "isPurePurchasedChain": ch["isPurePurchasedChain"],
                "upstreamId": ch["upstreamId"],
                "upstreamName": ch["upstreamName"],
                "chainNodes": ch["chainNodes"],
                "chainPipes": ch["chainPipes"],
                "pipeTreatedFlags": [p["buyerTreated"] for p in ch["chainPipes"]],
                "violations": viols,
            }
        )

    tap_samples = annotate_tap_samples_temporally(raw_tap_samples, direct_viols, upstream_chains)

    # 3. Graph-native NSF filter standards for observed contaminants
    filter_guidance: List[Dict[str, Any]] = []
    if contaminant_codes:
        r_filt = run_cypher(
            """
            MATCH (c:Contaminant)-[rb:REDUCED_BY]->(f:FilterStandard)
            WHERE c.code IN $codes
            RETURN c.code AS contaminantCode, c.name AS contaminant, c.group AS group,
                   f.id AS filterId, f.name AS filterName, f.standardCode AS standardCode,
                   rb.works AS works, rb.note AS note
            ORDER BY c.code ASC, rb.works DESC
            """,
            db_path=db_path,
            params={"codes": contaminant_codes},
        )
        total_ms += r_filt.elapsed_ms
        filter_guidance = r_filt.rows

    verdict = classify_verdict(target, direct_viols, upstream_chains, all_cleanup_updates)

    from waterchain.recommendations import build_action_plan

    action_plan = build_action_plan(target, verdict, direct_viols, upstream_chains, tap_samples)

    # 4. Build pre-filled utility inquiry email text
    inquiry = build_utility_inquiry(target, verdict, direct_viols, upstream_chains, tap_samples)

    # 5. Official verifiable evidence links for every unique system in the trace
    seen_ids = [target["id"]]
    for ch in upstream_chains:
        for n in ch["chainNodes"]:
            if n["id"] not in seen_ids:
                seen_ids.append(n["id"])
    evidence_links = [
        {
            "pwsid": sid,
            "echoDetailedFacilityReport": echo_facility_url(sid),
            "envirofactsViolationsJson": envirofacts_violations_url(sid),
            "envirofactsFacilitiesJson": envirofacts_facilities_url(sid),
        }
        for sid in seen_ids
    ]

    return {
        "target": target,
        "verdict": verdict,
        "actionPlan": action_plan,
        "directViolations": direct_viols,
        "upstreamChains": upstream_chains,
        "waterSources": water_sources,
        "treatmentPlants": treatment_plants,
        "tapSamples": tap_samples,
        "cleanupUpdates": all_cleanup_updates,
        "mutualAidPeers": mutual_aid,
        "filterGuidance": filter_guidance,
        "utilityInquiry": inquiry,
        "evidenceLinks": evidence_links,
        "elapsedMs": round(total_ms, 2),
    }


def build_utility_inquiry(
    target: Dict[str, Any],
    verdict: Dict[str, Any],
    direct_viols: List[Dict[str, Any]],
    upstream_chains: List[Dict[str, Any]],
    tap_samples: List[Dict[str, Any]],
) -> Dict[str, str]:
    """Generate a respectful, status-aware (OPEN vs RESOLVED + PFAS) citation-backed inquiry email."""
    name = target["name"]
    pid = target["id"]
    pidx = verdict.get("primaryChainIndex")
    top_chain = (
        upstream_chains[pidx]
        if (pidx is not None and 0 <= pidx < len(upstream_chains) and upstream_chains[pidx].get("violations"))
        else next((c for c in upstream_chains if c.get("violations")), None)
    )
    pfas_note = ""
    if target.get("pfasAbove2024Mcl") and target.get("pfasSummary"):
        pfas_note = (
            f"\n- Separately, EPA UCMR 5 data lists {target['pfasSummary']} (above EPA's April 2024 final PFAS MCL). "
            f"What PFAS treatment or mitigation timeline is planned ahead of 2029?\n"
        )

    if verdict.get("tier") == "DIRECT_VIOLATION" and direct_viols:
        v = direct_viols[0]
        is_open = bool(v.get("isOpen"))
        status_phrase = (
            "currently marked OPEN/UNADDRESSED in EPA records"
            if is_open
            else f"marked RESOLVED by regulators (RTC: {v.get('rtcDate') or 'on file'})"
        )
        q1_direct = (
            "Whether any active health advisory or precaution is currently in effect and what remediation timeline is scheduled?"
            if is_open
            else f"The latest post-resolution local test results confirming {v['contaminant']} remains below EPA limits?"
        )
        subject = f"{'Active' if is_open else 'Follow-up on Resolved'} EPA Violation {v['violationId']} ({v['contaminant']}) — {name} ({pid})"
        body = (
            f"Hello {name} Water Department,\n\n"
            f"I reviewed official US EPA SDWA records for {name} ({pid}) noting Violation ID "
            f"{v['violationId']} ({v['contaminant']}, begin date {v['beginDate']}), which is {status_phrase}.\n\n"
            f"Could you please share:\n"
            f"1. {q1_direct}\n"
            f"2. A copy or link to the latest annual Consumer Confidence Report (CCR)?"
            f"{pfas_note}\n\nThank you for your time and public service."
        )
    elif top_chain:
        v = top_chain["violations"][0]
        is_open = bool(v.get("isOpen"))
        chain_str = " -> ".join(f"{n['name']} ({n['id']})" for n in top_chain["chainNodes"])
        status_phrase = (
            "currently OPEN/UNADDRESSED"
            if is_open
            else f"marked Resolved (RTC: {v.get('rtcDate') or 'on file'})"
        )
        subject = f"Water quality & latest {v['contaminant']} test inquiry — {name} ({pid})"
        body = (
            f"Hello {name} Water Department,\n\n"
            f"I am a resident/customer reviewing official US EPA SDWA public records (2026Q3). "
            f"EPA facility records trace a wholesale water connection along:\n"
            f"  {chain_str}\n\n"
            f"Upstream supplier {top_chain['upstreamName']} ({top_chain['upstreamId']}) has EPA "
            f"Violation ID {v['violationId']} ({v['contaminant']}, {v['category']}, "
            f"begin date {v['beginDate']}, {status_phrase}).\n\n"
            f"Could you please share:\n"
            f"1. {'Whether any current advisory applies and the latest local tap-water reading for ' + v['contaminant'] + '?' if is_open else 'The most recent post-cleanup local tap-water test results for ' + v['contaminant'] + ' in ' + name + ' (' + pid + ')?'}\n"
            f"2. Whether {name} applies treatment targeting {v['contaminant']} on purchased water from this connection?\n"
            f"3. A link or copy of the latest annual Consumer Confidence Report (CCR)?"
            f"{pfas_note}\n\nThank you for your time and public service."
        )
    else:
        subject = (
            f"PFAS & Consumer Confidence Report inquiry — {name} ({pid})"
            if pfas_note
            else f"Request for latest Consumer Confidence Report — {name} ({pid})"
        )
        body = (
            f"Hello {name} Water Department,\n\n"
            f"Could you please share a link or copy of the latest annual Consumer Confidence Report (CCR) "
            f"and recent tap-water quality results for {name} ({pid})?"
            f"{pfas_note}\n\nThank you!"
        )

    return {
        "officePhone": target.get("officePhone") or "",
        "subject": subject,
        "body": body,
    }
