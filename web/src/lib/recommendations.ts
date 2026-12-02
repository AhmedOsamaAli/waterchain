/**
 * Status-aware, contaminant-specific resident guidance engine (1:1 TypeScript mirror of waterchain/recommendations.py).
 *
 * Guarantees WaterChain NEVER prints generic boilerplate or misleading advice:
 *  - Distinguishes OPEN/UNADDRESSED vs RESOLVED (RTC date + SOX) across all 11 EPA contaminant families.
 *  - Never tells residents to boil water for a past RESOLVED microbial violation!
 *  - Never says "no extra filter triggered" when EPA UCMR 5 PFAS exceeds EPA's 2024 MCL (local or untested upstream)!
 */

import type { TraceResult } from "../types";

export interface ActionPlan {
  urgency: "urgent" | "advisory" | "routine";
  statusTag: string;
  contaminantGroup: string;
  headline: string;
  steps: string[];
  showViolationFilters: boolean;
  showPfasFilters: boolean;
}

export const PFAS_FILTER_ROWS = [
  {
    filterId: "NSF-53-PFAS",
    filterName: "NSF/ANSI 53 Certified Activated Carbon (PFOA/PFOS)",
    works: true,
    note: "Choose a carbon filter explicitly certified under NSF/ANSI 53 for PFOA/PFOS reduction.",
  },
  {
    filterId: "NSF-58-PFAS",
    filterName: "NSF/ANSI 58 Reverse Osmosis (RO)",
    works: true,
    note: "NSF/ANSI 58 Reverse Osmosis strongly reduces PFOA, PFOS, PFHxS, PFNA, and GenX.",
  },
  {
    filterId: "NSF-42-PFAS",
    filterName: "Basic Taste/Odor Pitcher (NSF/ANSI 42 Only)",
    works: false,
    note: "Basic NSF-42 pitchers without explicit PFOA/PFOS certification do NOT guarantee PFAS removal.",
  },
  {
    filterId: "BOIL-PFAS",
    filterName: "Boiling Water Alone",
    works: false,
    note: "NEVER boil water for PFAS — boiling evaporates water and concentrates forever chemicals.",
  },
];

export function classifyContaminantGroupJs(code: string, name: string): string {
  const u = (name || "").toUpperCase();
  const c = (code || "").trim().toUpperCase();
  if (["0999", "1006", "1008"].includes(c) || u.includes("CHLORAMINE") || u.includes("CHLORINE DIOXIDE") || u.trim() === "CHLORINE") {
    return "DISINFECTANT";
  }
  if (
    ["2950", "2456", "1009", "1011", "2920", "0400"].includes(c) ||
    ["TTHM", "TRIHALOMETHANE", "HALOACETIC", "HAA5", "CHLORITE", "BROMATE", "DISINFECTION", "CARBON, TOTAL"].some((k) => u.includes(k))
  ) {
    return "DBP";
  }
  if (c === "1094" || u.includes("ASBESTOS")) return "ASBESTOS";
  if (["5000", "5200", "PB90", "CU90", "1030", "1022"].includes(c) || ["LEAD", "COPPER", "LCR"].some((k) => u.includes(k))) {
    return "LEAD_COPPER";
  }
  if (
    ["0100", "0200", "0300", "0700", "0800", "3000", "3013", "3014", "3100", "8000"].includes(c) ||
    ["COLIFORM", "E. COLI", "TURBIDITY", "SURFACE WATER", "SWTR", "GROUNDWATER", "GROUND WATER", "CRYPTOSPORIDIUM", "GIARDIA", "RTCR", "FILTER BACKWASH", "MICROBIAL", "VIRUS"].some((k) => u.includes(k))
  ) {
    return "MICROBIAL";
  }
  if (c === "1005" || u.includes("ARSENIC")) return "ARSENIC";
  if (["1040", "1041", "1038"].includes(c) || u.includes("NITRATE") || u.includes("NITRITE")) return "NITRATE";
  if (c.startsWith("4") || ["RADIUM", "URANIUM", "ALPHA", "BETA", "RADIONUCLIDE"].some((k) => u.includes(k))) {
    return "RADIONUCLIDE";
  }
  if (c === "1025" || u.includes("FLUORIDE")) return "FLUORIDE";
  if (["PFAS", "PFOA", "PFOS", "PERFLUORO"].some((k) => u.includes(k))) return "PFAS";
  if (
    c.startsWith("2") ||
    ["BENZENE", "VINYL", "ATRAZINE", "TRICHLORO", "TETRACHLORO", "DICHLORO", "VOC", "SOC"].some((k) => u.includes(k))
  ) {
    return "VOC_SOC";
  }
  if (c.startsWith("1")) return "INORGANIC";
  return "GENERAL";
}

export function buildActionPlan(trace: TraceResult): ActionPlan {
  const { target, verdict, directViolations, upstreamChains, tapSamples } = trace;
  const tier = verdict.tier;
  const sub = verdict.subStatus;
  const isOpen = sub === "OPEN";

  const pIdx = verdict.primaryChainIndex;
  const primaryChain =
    (pIdx != null && upstreamChains[pIdx]) ||
    upstreamChains.find((c) => c.violations.length > 0) ||
    null;
  const topV =
    tier === "DIRECT_VIOLATION"
      ? directViolations[0] || null
      : primaryChain?.violations[0] || directViolations[0] || null;

  const contam = topV?.contaminant || "regulated contaminant";
  const code = topV?.contaminantCode || "";
  const rtc = topV?.rtcDate || "";
  const hasSox = Boolean(topV?.hasSox);
  const group = topV ? classifyContaminantGroupJs(code, contam) : "NONE";

  const localPfas = Boolean(target.pfasAbove2024Mcl && target.pfasSummary);
  const upPfasNode =
    !localPfas && !target.pfasTested
      ? upstreamChains
          .filter((ch) => ch.isPurePurchasedChain)
          .flatMap((ch) => ch.chainNodes.slice(0, -1))
          .find((n) => n.pfasAbove2024Mcl && n.pfasSummary) || null
      : null;
  const hasPfasAlert = localPfas || Boolean(upPfasNode);

  const hasPredatingTap = tapSamples.some((ts) => ts.preDatesViolation);
  const hasExceedingTap = tapSamples.some((ts) => ts.exceedsActionLevel);

  if ((tier === "DIRECT_VIOLATION" || tier === "UPSTREAM_UNTREATED" || tier === "UNKNOWN") && topV) {
    const resolvedRef = rtc ? `on ${rtc}${hasSox ? " (EPA SOX compliance achieved)" : ""}` : "by regulators";
    let urgency: ActionPlan["urgency"] = isOpen ? "urgent" : "advisory";
    let statusTag = isOpen ? "OPEN / UNADDRESSED" : rtc ? `RESOLVED ${rtc}` : "RESOLVED";
    let headline = "";
    let steps: string[] = [];

    if (tier === "UNKNOWN") {
      urgency = "advisory";
      statusTag = "VERIFY METADATA";
      headline = `Confirm Downstream Treatment for ${contam} (${isOpen ? "Open" : "Resolved"})`;
      steps.push(
        `EPA records both treated and untreated wholesale pipes for ${contam}; ask ${target.name} which line serves your neighborhood and request their latest local ${contam} test.`
      );
      if (group === "MICROBIAL") {
        steps.push("Only boil water (1-minute rolling boil) if your utility or state health agency has issued an active boil-water advisory.");
      } else if (["LEAD_COPPER", "NITRATE", "ARSENIC", "RADIONUCLIDE", "FLUORIDE", "ASBESTOS", "INORGANIC"].includes(group)) {
        steps.push(`Do NOT boil water to remove ${contam} — boiling concentrates non-volatile contaminants.`);
      }
      if (hasPfasAlert) {
        steps.push("Separate EPA UCMR 5 PFAS notice: choose a filter certified to NSF/ANSI 53 (PFOA/PFOS) or NSF/ANSI 58 RO if you also want PFAS reduction.");
      }
      return {
        urgency,
        statusTag,
        contaminantGroup: group,
        headline,
        steps,
        showViolationFilters: true,
        showPfasFilters: hasPfasAlert,
      };
    }

    if (group === "MICROBIAL") {
      if (isOpen) {
        statusTag = "ACTIVE NOTICE · CHECK ADVISORY";
        headline = `Open ${contam} Notice — Verify Active Boil-Water Advisory Now`;
        steps = [
          `Call ${target.name} or check your state drinking-water portal immediately to verify whether a Boil-Water Advisory is currently in effect.`,
          "If an advisory is active, use bottled water or bring tap water to a 1-minute rolling boil (3 minutes above 6,500 ft), or use NSF/ANSI 55 Class A UV.",
          "Do NOT rely on a basic carbon pitcher (NSF-42) — pitchers do not kill bacteria, viruses, or E. coli.",
        ];
      } else {
        headline = `Past ${contam} Notice Resolved — Boiling Not Needed Unless Advisory Active`;
        steps = [
          `Regulators marked this ${contam} violation resolved ${resolvedRef}. Boiling is only needed during an active boil-water notice — not for a past resolved violation.`,
          `Request ${target.name}'s latest distribution-system coliform / disinfection residual confirmation to verify current clearance.`,
        ];
      }
    } else if (group === "LEAD_COPPER") {
      if (isOpen) {
        statusTag = "OPEN LEAD/COPPER NOTICE";
        headline = "Open Lead & Copper Notice — Flush Cold Tap & Use NSF-53 Lead Filter";
        steps = [
          "Run cold tap water for 1–2 minutes before drinking or cooking, and always use cold water for infant formula and cooking.",
          "Use a point-of-use filter explicitly certified to NSF/ANSI 53 for Lead (or NSF/ANSI 58 RO); basic NSF-42 pitchers do NOT reliably remove lead.",
          "NEVER boil water to remove lead or copper — boiling concentrates heavy metals.",
        ];
      } else {
        headline = `Past Lead & Copper Notice Resolved (${rtc || "on file"}) — Check Local Tap Lab & Plumbing`;
        steps = [
          `Regulators marked this Lead & Copper Rule notice resolved ${resolvedRef}. Lead enters mainly from local service lines and home plumbing.`,
          "Check the local PB90 tap-sample date below (and ask your utility for a free home tap test if your home was built before 1986).",
          "If you want extra home protection, use NSF/ANSI 53 (Lead) or NSF/ANSI 58 RO — NEVER boil water to remove lead.",
        ];
      }
      if (hasExceedingTap) {
        steps.unshift("Local EPA tap-sample alert: latest local PB90/CU90 sample exceeded EPA's Action Level — prioritize certified NSF-53 Lead / NSF-58 RO filtration.");
      } else if (hasPredatingTap) {
        steps.push("Note: the latest local tap sample on file pre-dates this violation, so it does not prove post-violation clearance yet.");
      }
    } else if (group === "NITRATE") {
      if (isOpen) {
        statusTag = "OPEN NITRATE · INFANT PRECAUTION";
        headline = `Open ${contam} Notice — Infant Formula Warning (Do NOT Boil)`;
        steps = [
          "Infants under 6 months and pregnant individuals should use bottled water or water treated by NSF/ANSI 58 RO / anion exchange — excess nitrate poses acute risk (methemoglobinemia).",
          "NEVER boil water for nitrate or nitrite — boiling evaporates water and raises nitrate concentration.",
          `Contact ${target.name} immediately for the latest verified nitrate concentration at your tap.`,
        ];
      } else {
        headline = `Past ${contam} Notice Resolved — Confirm Latest Reading for Infant Formula`;
        steps = [
          `Regulators marked this ${contam} notice resolved ${resolvedRef}.`,
          "Households preparing infant formula should confirm the most recent nitrate test result with the utility; if filtering, use NSF/ANSI 58 RO (NEVER boil).",
        ];
      }
    } else if (["ARSENIC", "RADIONUCLIDE", "FLUORIDE", "INORGANIC"].includes(group)) {
      if (isOpen) {
        statusTag = `OPEN ${group} NOTICE`;
        headline = `Open ${contam} Notice — Use NSF/ANSI 58 Reverse Osmosis (Do NOT Boil)`;
        steps = [
          `Use NSF/ANSI 58 Reverse Osmosis (or media explicitly certified for ${contam}) for drinking and cooking water while the violation remains open.`,
          `Basic NSF-42 carbon pitchers do NOT remove ${contam}, and boiling concentrates dissolved minerals/metals.`,
          `Ask ${target.name} for the current treatment schedule and most recent ${contam} sampling report.`,
        ];
      } else {
        headline = `Past ${contam} Notice Resolved — Request Latest Post-Cleanup Lab Test`;
        steps = [
          `Regulators marked this ${contam} violation resolved ${resolvedRef}.`,
          `Ask ${target.name} for the latest local ${contam} result; if you choose extra filtration, use NSF/ANSI 58 RO (basic pitchers and boiling do NOT remove ${contam}).`,
        ];
      }
    } else if (group === "ASBESTOS") {
      if (isOpen) {
        statusTag = "OPEN ASBESTOS NOTICE";
        headline = "Open Asbestos Notice — Use NSF-53 Asbestos or NSF-58 RO Filter";
        steps = [
          "Use a sub-micron filter explicitly certified under NSF/ANSI 53 for Asbestos (or NSF/ANSI 58 RO) for drinking and cooking.",
          "Do NOT boil water (boiling concentrates mineral fibers) and do NOT rely on basic NSF-42 taste pitchers.",
        ];
      } else {
        headline = "Past Asbestos Notice Resolved — Verify Latest Fiber Sampling";
        steps = [
          `Regulators marked this Asbestos violation resolved ${resolvedRef}. Request the latest distribution sampling report from ${target.name}.`,
          "If you want extra protection (especially with older asbestos-cement mains), use NSF/ANSI 53 certified for Asbestos or NSF/ANSI 58 RO (never boil).",
        ];
      }
    } else if (group === "DISINFECTANT") {
      if (isOpen) {
        statusTag = "OPEN DISINFECTANT RESIDUAL NOTICE";
        headline = `Open ${contam} Residual Notice — Use Catalytic Carbon (NSF-53)`;
        steps = [
          `This is an EPA Maximum Residual Disinfectant Level (MRDL) notice for excess ${contam}.`,
          "Use catalytic activated carbon (NSF/ANSI 53) or NSF/ANSI 58 RO with carbon pre-stage; kidney dialysis patients and aquarium owners should take extra chloramine precautions.",
        ];
      } else {
        headline = `Past ${contam} Residual Notice Resolved — Routine Monitoring`;
        steps = [
          `Regulators marked this ${contam} residual notice resolved ${resolvedRef}. Request the latest distribution residual readings from ${target.name}.`,
        ];
      }
    } else if (group === "VOC_SOC") {
      if (isOpen) {
        statusTag = "OPEN VOC/ORGANIC NOTICE";
        headline = `Open ${contam} Notice — Use NSF-53 VOC Carbon or NSF-58 RO`;
        steps = [
          `Use NSF/ANSI 53 activated carbon certified for VOCs (or NSF/ANSI 58 RO with carbon stages) for drinking and cooking while ${contam} remains open.`,
          "Ventilate bathrooms during hot showers for volatile organic solvents, and contact your utility for updated lab results.",
        ];
      } else {
        headline = `Past ${contam} Notice Resolved — Confirm Latest Organic Sampling`;
        steps = [
          `Regulators marked this ${contam} violation resolved ${resolvedRef}. Request the latest post-cleanup VOC/SOC test from ${target.name}.`,
        ];
      }
    } else {
      if (isOpen) {
        statusTag = "OPEN DBP NOTICE";
        headline = `Open ${contam} Notice — Use NSF-53 Activated Carbon or NSF-58 RO`;
        steps = [
          `Disinfection byproducts (${contam}) are regulated for long-term chronic exposure (not an overnight acute emergency).`,
          "Use an NSF/ANSI 53 Activated Carbon filter or NSF/ANSI 58 RO system for drinking/cooking water while the violation remains open; basic NSF-42 pitchers are NOT certified for TTHM/HAA5.",
          `Ask ${target.name} for the current quarterly Locational Running Annual Average (LRAA) for ${contam}.`,
        ];
      } else {
        headline = `Past ${contam} Notice Resolved (${rtc || "on file"}) — Verify Latest Quarterly Test`;
        steps = [
          `Regulators marked this ${contam} violation resolved ${resolvedRef} — no active violation is open today.`,
          `Ask ${target.name} for their latest local quarterly ${contam} test; if you prefer added protection, use NSF/ANSI 53 Activated Carbon or NSF/ANSI 58 RO (basic NSF-42 pitchers are not certified).`,
        ];
      }
    }

    if (hasPfasAlert) {
      const pfasSrc = localPfas
        ? `local EPA UCMR 5 testing (${target.pfasSummary})`
        : `upstream supplier ${upPfasNode?.name} (${upPfasNode?.pfasSummary})`;
      steps.push(
        `Additional EPA UCMR 5 PFAS note: ${pfasSrc} exceeded EPA's 2024 PFAS limit — verify your filter also carries NSF/ANSI 53 (PFOA/PFOS) or NSF/ANSI 58 RO certification.`
      );
    }

    return {
      urgency,
      statusTag,
      contaminantGroup: group,
      headline,
      steps,
      showViolationFilters: !(group === "MICROBIAL" && !isOpen),
      showPfasFilters: hasPfasAlert,
    };
  }

  if (hasPfasAlert) {
    const pfasDesc = localPfas
      ? target.pfasSummary
      : `${upPfasNode?.pfasSummary} at upstream supplier ${upPfasNode?.name} (while ${target.name} was untested in UCMR 5)`;
    return {
      urgency: "advisory",
      statusTag: "EPA UCMR 5 PFAS > 2024 MCL",
      contaminantGroup: "PFAS",
      headline: "No Unmitigated SDWA Violation — But PFAS Exceeds EPA's 2024 Limit",
      steps: [
        `Official EPA UCMR 5 lab data recorded ${pfasDesc}. EPA's April 2024 final PFAS limits take legal effect in 2029, so PFAS does not yet trigger an SDWA violation.`,
        "If you want to reduce PFAS at the tap now, use activated carbon explicitly certified to NSF/ANSI 53 for PFOA/PFOS or NSF/ANSI 58 Reverse Osmosis.",
        "Basic NSF-42 taste pitchers do NOT guarantee PFAS removal, and NEVER boil water for PFAS (boiling concentrates them).",
      ],
      showViolationFilters: false,
      showPfasFilters: true,
    };
  }

  if (tier === "UPSTREAM_RETREATED_OR_SUPPLEMENTAL") {
    if (sub === "TARGETED_TREATMENT") {
      return {
        urgency: "routine",
        statusTag: "NO EXTRA FILTER TRIGGERED",
        contaminantGroup: group,
        headline: "Targeted Downstream Treatment Verified — Routine Monitoring Only",
        steps: [
          `No extra home filter is triggered: EPA's treatment registry confirms downstream processes targeting ${contam || "the upstream contaminant"}.`,
          `Request ${target.name}'s latest annual Consumer Confidence Report (CCR) below if you want current tap-level verification.`,
        ],
        showViolationFilters: false,
        showPfasFilters: false,
      };
    }
    return {
      urgency: "routine",
      statusTag: "NO EXTRA FILTER TRIGGERED",
      contaminantGroup: group,
      headline: "Own-Source Utility (Secondary Intertie Only) — Routine Monitoring",
      steps: [
        `${target.name} produces its own primary water and only uses this wholesale tie as a secondary link; no extra home filter is triggered.`,
        "Request the annual Consumer Confidence Report below for routine tap-quality transparency.",
      ],
      showViolationFilters: false,
      showPfasFilters: false,
    };
  }

  return {
    urgency: "routine",
    statusTag: "CLEAN 2022–2026 WINDOW",
    contaminantGroup: "NONE",
    headline: "No Urgent Filter Needed — Clean 2022–2026 EPA Record",
    steps: [
      `No 2022–2026 health-based EPA violations were recorded for ${target.name} or its permanent upstream wholesalers, and no UCMR 5 PFAS exceedance is on file.`,
      "Request the annual Consumer Confidence Report (CCR) below for routine monitoring transparency.",
    ],
    showViolationFilters: false,
    showPfasFilters: false,
  };
}
