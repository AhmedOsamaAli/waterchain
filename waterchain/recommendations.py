"""Status-aware, contaminant-specific resident guidance engine (Python mirror of web/src/lib/recommendations.ts).

Ensures WaterChain NEVER gives generic boilerplate or misleading advice — e.g.:
  - Never tells residents to boil water for a RESOLVED past microbial notice!
  - Never says "no extra filter triggered" when EPA UCMR 5 PFAS exceeds EPA's 2024 MCL!
  - Distinguishes OPEN/UNADDRESSED vs RESOLVED (SOX/RTC date) vs PARTIAL/UNKNOWN vs
    TARGETED_TREATMENT vs SUPPLEMENTAL vs CLEAN across ALL 11 EPA contaminant families!
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from importers.nsf_filters import classify_contaminant_group


def _pick_primary_violation(
    verdict: Dict[str, Any],
    direct_violations: List[Dict[str, Any]],
    upstream_chains: List[Dict[str, Any]],
) -> Optional[Dict[str, Any]]:
    tier = verdict.get("tier")
    if tier == "DIRECT_VIOLATION" and direct_violations:
        return direct_violations[0]
    pidx = verdict.get("primaryChainIndex")
    if pidx is not None and 0 <= pidx < len(upstream_chains):
        viols = upstream_chains[pidx].get("violations") or []
        if viols:
            return viols[0]
    for ch in upstream_chains:
        viols = ch.get("violations") or []
        if viols:
            return viols[0]
    return direct_violations[0] if direct_violations else None


def build_action_plan(
    target: Dict[str, Any],
    verdict: Dict[str, Any],
    direct_violations: List[Dict[str, Any]],
    upstream_chains: List[Dict[str, Any]],
    tap_samples: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """Build verified, status-aware & contaminant-specific guidance for one traced system."""
    tier = str(verdict.get("tier") or "NO_RECORDED_VIOLATION")
    sub = str(verdict.get("subStatus") or "CLEAN_WINDOW")
    is_open = sub == "OPEN"
    top_v = _pick_primary_violation(verdict, direct_violations, upstream_chains)
    contam = (top_v.get("contaminant") or "regulated contaminant") if top_v else ""
    code = (top_v.get("contaminantCode") or "") if top_v else ""
    rtc = (top_v.get("rtcDate") or "") if top_v else ""
    has_sox = bool(top_v.get("hasSox")) if top_v else False
    group = classify_contaminant_group(code, contam) if top_v else "NONE"

    # Check local OR untested-upstream EPA UCMR 5 PFAS exceedance
    local_pfas = bool(target.get("pfasAbove2024Mcl") and target.get("pfasSummary"))
    up_pfas_node = None
    if not local_pfas and not target.get("pfasTested"):
        for ch in upstream_chains:
            if not ch.get("isPurePurchasedChain"):
                continue
            for n in (ch.get("chainNodes") or [])[:-1]:
                if n.get("pfasAbove2024Mcl") and n.get("pfasSummary"):
                    up_pfas_node = n
                    break
            if up_pfas_node:
                break
    has_pfas_alert = local_pfas or (up_pfas_node is not None)

    has_predating_tap = any(ts.get("preDatesViolation") for ts in (tap_samples or []))
    has_exceeding_tap = any(ts.get("exceedsActionLevel") for ts in (tap_samples or []))

    # 1. Active/Unmitigated violation tiers: DIRECT_VIOLATION, UPSTREAM_UNTREATED, UNKNOWN
    if tier in ("DIRECT_VIOLATION", "UPSTREAM_UNTREATED", "UNKNOWN") and top_v:
        resolved_ref = f"on {rtc}" + (" (EPA SOX compliance achieved)" if has_sox else "") if rtc else "by regulators"
        steps: List[str] = []

        if tier == "UNKNOWN":
            urgency = "advisory"
            status_tag = "VERIFY METADATA"
            headline = f"Confirm Downstream Treatment for {contam} ({'Open' if is_open else 'Resolved'})"
            steps.append(
                f"EPA records both treated and untreated wholesale pipes for {contam}; ask {target['name']} which line serves your neighborhood and request their latest local {contam} test."
            )
            if group == "MICROBIAL":
                steps.append(
                    "Only boil water (1-minute rolling boil) if your utility or state health agency has issued an active boil-water advisory."
                )
            elif group in ("LEAD_COPPER", "NITRATE", "ARSENIC", "RADIONUCLIDE", "FLUORIDE", "ASBESTOS", "INORGANIC"):
                steps.append(f"Do NOT boil water to remove {contam} — boiling concentrates non-volatile contaminants.")
            if has_pfas_alert:
                steps.append(
                    "Separate EPA UCMR 5 PFAS notice: choose a filter certified to NSF/ANSI 53 (PFOA/PFOS) or NSF/ANSI 58 RO if you also want PFAS reduction."
                )
            return {
                "urgency": urgency,
                "statusTag": status_tag,
                "contaminantGroup": group,
                "headline": headline,
                "steps": steps,
                "showViolationFilters": True,
                "showPfasFilters": has_pfas_alert,
            }

        if group == "MICROBIAL":
            if is_open:
                urgency = "urgent"
                status_tag = "ACTIVE NOTICE · CHECK ADVISORY"
                headline = f"Open {contam} Notice — Verify Active Boil-Water Advisory Now"
                steps = [
                    f"Call {target['name']} or check your state drinking-water portal immediately to verify whether a Boil-Water Advisory is currently in effect.",
                    "If an advisory is active, use bottled water or bring tap water to a 1-minute rolling boil (3 minutes above 6,500 ft), or use NSF/ANSI 55 Class A UV.",
                    "Do NOT rely on a basic carbon pitcher (NSF-42) — pitchers do not kill bacteria, viruses, or E. coli.",
                ]
            else:
                urgency = "advisory"
                status_tag = f"RESOLVED {rtc}" if rtc else "RESOLVED"
                headline = f"Past {contam} Notice Resolved — Boiling Not Needed Unless Advisory Active"
                steps = [
                    f"Regulators marked this {contam} violation resolved {resolved_ref}. Boiling is only needed during an active boil-water notice — not for a past resolved violation.",
                    f"Request {target['name']}'s latest distribution-system coliform / disinfection residual confirmation to verify current clearance.",
                ]
        elif group == "LEAD_COPPER":
            if is_open:
                urgency = "urgent"
                status_tag = "OPEN LEAD/COPPER NOTICE"
                headline = "Open Lead & Copper Notice — Flush Cold Tap & Use NSF-53 Lead Filter"
                steps = [
                    "Run cold tap water for 1–2 minutes before drinking or cooking, and always use cold water for infant formula and cooking.",
                    "Use a point-of-use filter explicitly certified to NSF/ANSI 53 for Lead (or NSF/ANSI 58 RO); basic NSF-42 pitchers do NOT reliably remove lead.",
                    "NEVER boil water to remove lead or copper — boiling concentrates heavy metals.",
                ]
            else:
                urgency = "advisory"
                status_tag = f"RESOLVED {rtc}" if rtc else "RESOLVED"
                headline = f"Past Lead & Copper Notice Resolved ({rtc or 'on file'}) — Check Local Tap Lab & Plumbing"
                steps = [
                    f"Regulators marked this Lead & Copper Rule notice resolved {resolved_ref}. Lead enters mainly from local service lines and home plumbing.",
                    "Check the local PB90 tap-sample date below (and ask your utility for a free home tap test if your home was built before 1986).",
                    "If you want extra home protection, use NSF/ANSI 53 (Lead) or NSF/ANSI 58 RO — NEVER boil water to remove lead.",
                ]
            if has_exceeding_tap:
                steps.insert(0, "Local EPA tap-sample alert: latest local PB90/CU90 sample exceeded EPA's Action Level — prioritize certified NSF-53 Lead / NSF-58 RO filtration.")
            elif has_predating_tap:
                steps.append("Note: the latest local tap sample on file pre-dates this violation, so it does not prove post-violation clearance yet.")
        elif group == "NITRATE":
            if is_open:
                urgency = "urgent"
                status_tag = "OPEN NITRATE · INFANT PRECAUTION"
                headline = f"Open {contam} Notice — Infant Formula Warning (Do NOT Boil)"
                steps = [
                    "Infants under 6 months and pregnant individuals should use bottled water or water treated by NSF/ANSI 58 RO / anion exchange — excess nitrate poses acute risk (methemoglobinemia).",
                    "NEVER boil water for nitrate or nitrite — boiling evaporates water and raises nitrate concentration.",
                    f"Contact {target['name']} immediately for the latest verified nitrate concentration at your tap.",
                ]
            else:
                urgency = "advisory"
                status_tag = f"RESOLVED {rtc}" if rtc else "RESOLVED"
                headline = f"Past {contam} Notice Resolved — Confirm Latest Reading for Infant Formula"
                steps = [
                    f"Regulators marked this {contam} notice resolved {resolved_ref}.",
                    "Households preparing infant formula should confirm the most recent nitrate test result with the utility; if filtering, use NSF/ANSI 58 RO (NEVER boil).",
                ]
        elif group in ("ARSENIC", "RADIONUCLIDE", "FLUORIDE", "INORGANIC"):
            if is_open:
                urgency = "urgent"
                status_tag = f"OPEN {group} NOTICE"
                headline = f"Open {contam} Notice — Use NSF/ANSI 58 Reverse Osmosis (Do NOT Boil)"
                steps = [
                    f"Use NSF/ANSI 58 Reverse Osmosis (or media explicitly certified for {contam}) for drinking and cooking water while the violation remains open.",
                    f"Basic NSF-42 carbon pitchers do NOT remove {contam}, and boiling concentrates dissolved minerals/metals.",
                    f"Ask {target['name']} for the current treatment schedule and most recent {contam} sampling report.",
                ]
            else:
                urgency = "advisory"
                status_tag = f"RESOLVED {rtc}" if rtc else "RESOLVED"
                headline = f"Past {contam} Notice Resolved — Request Latest Post-Cleanup Lab Test"
                steps = [
                    f"Regulators marked this {contam} violation resolved {resolved_ref}.",
                    f"Ask {target['name']} for the latest local {contam} result; if you choose extra filtration, use NSF/ANSI 58 RO (basic pitchers and boiling do NOT remove {contam}).",
                ]
        elif group == "ASBESTOS":
            if is_open:
                urgency = "urgent"
                status_tag = "OPEN ASBESTOS NOTICE"
                headline = "Open Asbestos Notice — Use NSF-53 Asbestos or NSF-58 RO Filter"
                steps = [
                    "Use a sub-micron filter explicitly certified under NSF/ANSI 53 for Asbestos (or NSF/ANSI 58 RO) for drinking and cooking.",
                    "Do NOT boil water (boiling concentrates mineral fibers) and do NOT rely on basic NSF-42 taste pitchers.",
                ]
            else:
                urgency = "advisory"
                status_tag = f"RESOLVED {rtc}" if rtc else "RESOLVED"
                headline = "Past Asbestos Notice Resolved — Verify Latest Fiber Sampling"
                steps = [
                    f"Regulators marked this Asbestos violation resolved {resolved_ref}. Request the latest distribution sampling report from {target['name']}.",
                    "If you want extra protection (especially with older asbestos-cement mains), use NSF/ANSI 53 certified for Asbestos or NSF/ANSI 58 RO (never boil).",
                ]
        elif group == "DISINFECTANT":
            if is_open:
                urgency = "urgent"
                status_tag = "OPEN DISINFECTANT RESIDUAL NOTICE"
                headline = f"Open {contam} Residual Notice — Use Catalytic Carbon (NSF-53)"
                steps = [
                    f"This is an EPA Maximum Residual Disinfectant Level (MRDL) notice for excess {contam}.",
                    "Use catalytic activated carbon (NSF/ANSI 53) or NSF/ANSI 58 RO with carbon pre-stage; kidney dialysis patients and aquarium owners should take extra chloramine precautions.",
                ]
            else:
                urgency = "advisory"
                status_tag = f"RESOLVED {rtc}" if rtc else "RESOLVED"
                headline = f"Past {contam} Residual Notice Resolved — Routine Monitoring"
                steps = [
                    f"Regulators marked this {contam} residual notice resolved {resolved_ref}. Request the latest distribution residual readings from {target['name']}.",
                ]
        elif group == "VOC_SOC":
            if is_open:
                urgency = "urgent"
                status_tag = "OPEN VOC/ORGANIC NOTICE"
                headline = f"Open {contam} Notice — Use NSF-53 VOC Carbon or NSF-58 RO"
                steps = [
                    f"Use NSF/ANSI 53 activated carbon certified for VOCs (or NSF/ANSI 58 RO with carbon stages) for drinking and cooking while {contam} remains open.",
                    "Ventilate bathrooms during hot showers for volatile organic solvents, and contact your utility for updated lab results.",
                ]
            else:
                urgency = "advisory"
                status_tag = f"RESOLVED {rtc}" if rtc else "RESOLVED"
                headline = f"Past {contam} Notice Resolved — Confirm Latest Organic Sampling"
                steps = [
                    f"Regulators marked this {contam} violation resolved {resolved_ref}. Request the latest post-cleanup VOC/SOC test from {target['name']}.",
                ]
        else:  # DBP (TTHM / HAA5 / DBPR / Total Carbon / Chlorite / Bromate) & GENERAL
            if is_open:
                urgency = "urgent"
                status_tag = "OPEN DBP NOTICE"
                headline = f"Open {contam} Notice — Use NSF-53 Activated Carbon or NSF-58 RO"
                steps = [
                    f"Disinfection byproducts ({contam}) are regulated for long-term chronic exposure (not an overnight acute emergency).",
                    "Use an NSF/ANSI 53 Activated Carbon filter or NSF/ANSI 58 RO system for drinking/cooking water while the violation remains open; basic NSF-42 pitchers are NOT certified for TTHM/HAA5.",
                    f"Ask {target['name']} for the current quarterly Locational Running Annual Average (LRAA) for {contam}.",
                ]
            else:
                urgency = "advisory"
                status_tag = f"RESOLVED {rtc}" if rtc else "RESOLVED"
                headline = f"Past {contam} Notice Resolved ({rtc or 'on file'}) — Verify Latest Quarterly Test"
                steps = [
                    f"Regulators marked this {contam} violation resolved {resolved_ref} — no active violation is open today.",
                    f"Ask {target['name']} for their latest local quarterly {contam} test; if you prefer added protection, use NSF/ANSI 53 Activated Carbon or NSF/ANSI 58 RO (basic NSF-42 pitchers are not certified).",
                ]

        if has_pfas_alert:
            pfas_src = (
                f"local EPA UCMR 5 testing ({target['pfasSummary']})"
                if local_pfas
                else f"upstream supplier {up_pfas_node['name']} ({up_pfas_node['pfasSummary']})"
            )
            steps.append(
                f"Additional EPA UCMR 5 PFAS note: {pfas_src} exceeded EPA's 2024 PFAS limit — verify your filter also carries NSF/ANSI 53 (PFOA/PFOS) or NSF/ANSI 58 RO certification."
            )

        return {
            "urgency": urgency,
            "statusTag": status_tag,
            "contaminantGroup": group,
            "headline": headline,
            "steps": steps,
            "showViolationFilters": not (group == "MICROBIAL" and not is_open),
            "showPfasFilters": has_pfas_alert,
        }

    # 2. Mitigated / Supplemental / Clean SDWA tiers — STILL check EPA UCMR 5 PFAS!
    if has_pfas_alert:
        pfas_desc = (
            target["pfasSummary"]
            if local_pfas
            else f"{up_pfas_node['pfasSummary']} at upstream supplier {up_pfas_node['name']} (while {target['name']} was untested in UCMR 5)"
        )
        return {
            "urgency": "advisory",
            "statusTag": "EPA UCMR 5 PFAS > 2024 MCL",
            "contaminantGroup": "PFAS",
            "headline": "No Unmitigated SDWA Violation — But PFAS Exceeds EPA's 2024 Limit",
            "steps": [
                f"Official EPA UCMR 5 lab data recorded {pfas_desc}. EPA's April 2024 final PFAS limits take legal effect in 2029, so PFAS does not yet trigger an SDWA violation.",
                "If you want to reduce PFAS at the tap now, use activated carbon explicitly certified to NSF/ANSI 53 for PFOA/PFOS or NSF/ANSI 58 Reverse Osmosis.",
                "Basic NSF-42 taste pitchers do NOT guarantee PFAS removal, and NEVER boil water for PFAS (boiling concentrates them).",
            ],
            "showViolationFilters": False,
            "showPfasFilters": True,
        }

    if tier == "UPSTREAM_RETREATED_OR_SUPPLEMENTAL":
        if sub == "TARGETED_TREATMENT":
            headline = "Targeted Downstream Treatment Verified — Routine Monitoring Only"
            steps = [
                f"No extra home filter is triggered: EPA's treatment registry confirms downstream processes targeting {contam or 'the upstream contaminant'}.",
                f"Request {target['name']}'s latest annual Consumer Confidence Report (CCR) below if you want current tap-level verification.",
            ]
        else:
            headline = "Own-Source Utility (Secondary Intertie Only) — Routine Monitoring"
            steps = [
                f"{target['name']} produces its own primary water and only uses this wholesale tie as a secondary link; no extra home filter is triggered.",
                "Request the annual Consumer Confidence Report below for routine tap-quality transparency.",
            ]
        return {
            "urgency": "routine",
            "statusTag": "NO EXTRA FILTER TRIGGERED",
            "contaminantGroup": group,
            "headline": headline,
            "steps": steps,
            "showViolationFilters": False,
            "showPfasFilters": False,
        }

    return {
        "urgency": "routine",
        "statusTag": "CLEAN 2022–2026 WINDOW",
        "contaminantGroup": "NONE",
        "headline": "No Urgent Filter Needed — Clean 2022–2026 EPA Record",
        "steps": [
            f"No 2022–2026 health-based EPA violations were recorded for {target['name']} or its permanent upstream wholesalers, and no UCMR 5 PFAS exceedance is on file.",
            "Request the annual Consumer Confidence Report (CCR) below for routine monitoring transparency.",
        ],
        "showViolationFilters": False,
        "showPfasFilters": False,
    }
