"""Official EPA / NSF-ANSI contaminant-to-filter guidance matrix.

Grounded in US EPA Drinking Water Contaminant guidance and NSF/ANSI certification
standards (NSF/ANSI 42, 53, 55 Class A, 58). Explicitly includes `works: False`
edges so residents know what a basic taste pitcher (NSF-42) or boiling does NOT fix.
"""

from __future__ import annotations

from typing import Dict, List, Tuple

# Canonical FilterStandard nodes: (id, name, standardCode, category, summary)
FILTER_STANDARDS: List[Tuple[str, str, str, str, str]] = [
    (
        "NSF-53-CARBON",
        "NSF/ANSI 53 Certified Activated Carbon",
        "NSF/ANSI 53",
        "Point-of-Use Carbon",
        "Certified for specific health-based contaminants (TTHM, HAA5, VOCs, chloramines, asbestos, or PFOA/PFOS — check exact product claim).",
    ),
    (
        "NSF-53-LEAD",
        "NSF/ANSI 53 Certified for Lead",
        "NSF/ANSI 53 (Lead)",
        "Point-of-Use Lead Carbon",
        "Specifically tested and certified to reduce dissolved and particulate lead and copper at the tap.",
    ),
    (
        "NSF-58-RO",
        "NSF/ANSI 58 Reverse Osmosis (RO)",
        "NSF/ANSI 58",
        "Reverse Osmosis",
        "Membrane filtration certified for arsenic (pentavalent), nitrate/nitrite, lead, radium, fluoride, PFAS, and disinfection byproducts (with carbon pre/post stage).",
    ),
    (
        "NSF-55A-UV-BOIL",
        "Boil Water (1 min rolling boil) or NSF/ANSI 55 Class A UV",
        "NSF/ANSI 55 Class A / EPA Boil",
        "Microbial Disinfection",
        "Inactivates bacteria, viruses, E. coli, Cryptosporidium, and Giardia during microbial or treatment-technique advisories.",
    ),
    (
        "NSF-42-PITCHER",
        "Basic Taste/Odor Pitcher (NSF/ANSI 42 Only)",
        "NSF/ANSI 42",
        "Aesthetic Only",
        "Improves chlorine taste and odor ONLY. Not certified for health-based contaminants such as lead, arsenic, nitrate, PFAS, bacteria, or regulated TTHM unless separately NSF-53 certified.",
    ),
    (
        "BOIL-WARNING",
        "Boiling Water Alone (Not for Chemicals/Metals)",
        "Thermal Boil",
        "Microbial Only",
        "Kills pathogens, but NEVER removes lead, arsenic, nitrate, copper, or metals — boiling evaporates water and concentrates non-volatile metals and nitrates.",
    ),
]


def classify_contaminant_group(code: str, name: str) -> str:
    """Map an EPA SDWA CONTAMINANT_CODE / name into a treatment family."""
    u = (name or "").upper()
    c = (code or "").strip().upper()

    if c in ("0999", "1006", "1008") or any(
        k in u for k in ("CHLORAMINE", "CHLORINE DIOXIDE")
    ) or u.strip() == "CHLORINE":
        return "DISINFECTANT"

    if c in ("2950", "2456", "1009", "1011", "2920", "0400") or any(
        k in u
        for k in (
            "TTHM",
            "TRIHALOMETHANE",
            "HALOACETIC",
            "HAA5",
            "CHLORITE",
            "BROMATE",
            "DISINFECTION",
            "CARBON, TOTAL",
        )
    ):
        return "DBP"

    if c == "1094" or "ASBESTOS" in u:
        return "ASBESTOS"

    if c in ("5000", "5200", "PB90", "CU90", "1030", "1022") or any(
        k in u for k in ("LEAD", "COPPER", "LCR")
    ):
        return "LEAD_COPPER"

    if c in (
        "0100",
        "0200",
        "0300",
        "0700",
        "0800",
        "3000",
        "3013",
        "3014",
        "3100",
        "8000",
    ) or any(
        k in u
        for k in (
            "COLIFORM",
            "E. COLI",
            "TURBIDITY",
            "SURFACE WATER",
            "SWTR",
            "GROUNDWATER",
            "GROUND WATER",
            "CRYPTOSPORIDIUM",
            "GIARDIA",
            "RTCR",
            "FILTER BACKWASH",
            "MICROBIAL",
            "VIRUS",
        )
    ):
        return "MICROBIAL"

    if c == "1005" or "ARSENIC" in u:
        return "ARSENIC"

    if c in ("1040", "1041", "1038") or "NITRATE" in u or "NITRITE" in u:
        return "NITRATE"

    if c.startswith("4") or any(
        k in u for k in ("RADIUM", "URANIUM", "ALPHA", "BETA", "RADIONUCLIDE")
    ):
        return "RADIONUCLIDE"

    if c == "1025" or "FLUORIDE" in u:
        return "FLUORIDE"

    if any(k in u for k in ("PFAS", "PFOA", "PFOS", "PERFLUORO")):
        return "PFAS"

    if c.startswith("2") or any(
        k in u
        for k in (
            "BENZENE",
            "VINYL",
            "ATRAZINE",
            "TRICHLORO",
            "TETRACHLORO",
            "DICHLORO",
            "VOC",
            "SOC",
        )
    ):
        return "VOC_SOC"

    if c.startswith("1"):
        return "INORGANIC"

    return "GENERAL"


GROUP_RULES: Dict[str, List[Tuple[str, bool, str]]] = {
    "DISINFECTANT": [
        (
            "NSF-53-CARBON",
            True,
            "Catalytic activated carbon certified to NSF/ANSI 53 reduces excess chlorine, chloramines, and chlorine dioxide residual.",
        ),
        (
            "NSF-58-RO",
            True,
            "NSF/ANSI 58 Reverse Osmosis with a catalytic carbon pre-stage reduces excess disinfectant residual.",
        ),
        (
            "NSF-42-PITCHER",
            False,
            "Basic NSF-42 pitchers reduce chlorine taste, but do NOT reliably remove chloramines unless explicitly certified.",
        ),
        (
            "BOIL-WARNING",
            False,
            "Boiling does not reliably remove chloramines (unlike free chlorine) and is not a certified MRDL remedy.",
        ),
    ],
    "ASBESTOS": [
        (
            "NSF-53-CARBON",
            True,
            "Use a sub-micron particulate/carbon block filter explicitly certified under NSF/ANSI 53 for Asbestos fiber reduction.",
        ),
        (
            "NSF-58-RO",
            True,
            "NSF/ANSI 58 Reverse Osmosis removes microscopic asbestos fibers.",
        ),
        (
            "NSF-42-PITCHER",
            False,
            "Basic NSF-42 taste pitchers do NOT capture microscopic asbestos fibers.",
        ),
        (
            "BOIL-WARNING",
            False,
            "NEVER boil water to remove asbestos — boiling evaporates water and concentrates mineral fibers.",
        ),
    ],
    "DBP": [
        (
            "NSF-53-CARBON",
            True,
            "Activated carbon certified to NSF/ANSI 53 reduces TTHM and HAA5 disinfection byproducts.",
        ),
        (
            "NSF-58-RO",
            True,
            "Reverse osmosis with carbon stages reduces TTHM, HAA5, and organic precursors.",
        ),
        (
            "NSF-42-PITCHER",
            False,
            "Basic NSF-42 taste pitchers are NOT certified to reduce TTHM/HAA5 below EPA health limits.",
        ),
        (
            "BOIL-WARNING",
            False,
            "Boiling is not a substitute for certified carbon/RO treatment for disinfection byproducts.",
        ),
    ],
    "LEAD_COPPER": [
        (
            "NSF-53-LEAD",
            True,
            "Use a filter explicitly certified under NSF/ANSI 53 for Lead reduction; run cold tap 1-2 min before drinking.",
        ),
        (
            "NSF-58-RO",
            True,
            "NSF/ANSI 58 Reverse Osmosis systems remove dissolved lead and copper.",
        ),
        (
            "NSF-42-PITCHER",
            False,
            "Standard NSF-42 taste pitchers do NOT reliably remove lead unless explicitly NSF-53 Lead certified.",
        ),
        (
            "BOIL-WARNING",
            False,
            "NEVER boil water to remove lead or copper — boiling concentrates heavy metals.",
        ),
    ],
    "MICROBIAL": [
        (
            "NSF-55A-UV-BOIL",
            True,
            "Follow official boil-water notices (1-minute rolling boil) or use NSF/ANSI 55 Class A UV / NSF-53 Cyst certification.",
        ),
        (
            "NSF-42-PITCHER",
            False,
            "Basic carbon pitchers do NOT kill bacteria, viruses, or E. coli.",
        ),
    ],
    "ARSENIC": [
        (
            "NSF-58-RO",
            True,
            "NSF/ANSI 58 Reverse Osmosis (or adsorptive media certified for Arsenic V) reduces arsenic.",
        ),
        ("NSF-42-PITCHER", False, "Standard carbon pitchers do NOT remove arsenic."),
        (
            "BOIL-WARNING",
            False,
            "NEVER boil water to remove arsenic — boiling concentrates arsenic.",
        ),
    ],
    "NITRATE": [
        (
            "NSF-58-RO",
            True,
            "NSF/ANSI 58 Reverse Osmosis (or anion exchange) reduces nitrate/nitrite; critical for infant formula.",
        ),
        (
            "NSF-42-PITCHER",
            False,
            "Standard carbon pitchers do NOT remove nitrate or nitrite.",
        ),
        (
            "BOIL-WARNING",
            False,
            "NEVER boil water for nitrate — boiling concentrates nitrate and increases risk to infants.",
        ),
    ],
    "RADIONUCLIDE": [
        (
            "NSF-58-RO",
            True,
            "NSF/ANSI 58 Reverse Osmosis or certified ion exchange reduces radium and uranium.",
        ),
        (
            "NSF-42-PITCHER",
            False,
            "Basic carbon pitchers do NOT remove radium or uranium.",
        ),
        (
            "BOIL-WARNING",
            False,
            "Boiling does NOT remove radionuclides; it concentrates dissolved minerals.",
        ),
    ],
    "FLUORIDE": [
        (
            "NSF-58-RO",
            True,
            "NSF/ANSI 58 Reverse Osmosis or activated alumina reduces fluoride.",
        ),
        ("NSF-42-PITCHER", False, "Standard carbon pitchers do NOT remove fluoride."),
        (
            "BOIL-WARNING",
            False,
            "Boiling concentrates fluoride rather than removing it.",
        ),
    ],
    "PFAS": [
        (
            "NSF-53-CARBON",
            True,
            "Choose activated carbon specifically certified to NSF/ANSI 53 for PFOA/PFOS reduction.",
        ),
        (
            "NSF-58-RO",
            True,
            "NSF/ANSI 58 Reverse Osmosis certified for PFOA/PFOS strongly reduces PFAS.",
        ),
        (
            "NSF-42-PITCHER",
            False,
            "Basic NSF-42 pitchers without PFAS certification do NOT guarantee PFAS removal.",
        ),
        ("BOIL-WARNING", False, "Boiling does NOT remove PFAS — it concentrates them."),
    ],
    "VOC_SOC": [
        (
            "NSF-53-CARBON",
            True,
            "NSF/ANSI 53 granular/block activated carbon certified for VOCs reduces synthetic organics.",
        ),
        (
            "NSF-58-RO",
            True,
            "NSF/ANSI 58 Reverse Osmosis with carbon pre/post filtration reduces VOCs/SOCs.",
        ),
        (
            "NSF-42-PITCHER",
            False,
            "Basic NSF-42 taste pitchers are not certified for VOC health limits.",
        ),
    ],
    "INORGANIC": [
        (
            "NSF-58-RO",
            True,
            "NSF/ANSI 58 Reverse Osmosis reduces most dissolved inorganic metals and salts.",
        ),
        (
            "NSF-42-PITCHER",
            False,
            "Basic taste pitchers do not remove dissolved metals/inorganics.",
        ),
        (
            "BOIL-WARNING",
            False,
            "Boiling concentrates dissolved metals and inorganics.",
        ),
    ],
    "GENERAL": [
        (
            "NSF-53-CARBON",
            True,
            "Check the exact EPA contaminant code and match an NSF/ANSI 53 or 58 certified system before buying a filter.",
        ),
        (
            "NSF-58-RO",
            True,
            "NSF/ANSI 58 RO covers the broadest range of dissolved chemical contaminants.",
        ),
        (
            "NSF-42-PITCHER",
            False,
            "Basic NSF-42 taste pitchers are certified for aesthetics only — verify the exact contaminant claim.",
        ),
    ],
}


def get_filter_edges_for_contaminant(code: str, name: str) -> List[Tuple[str, bool, str]]:
    """Return [(filter_standard_id, works, note), ...] for a contaminant."""
    group = classify_contaminant_group(code, name)
    return GROUP_RULES[group]
