/**
 * Universal plain-English translation helpers for US EPA SDWA codes across all 18,593 systems.
 * Keeps official EPA codes & raw facility records available in collapsed drawers while ensuring
 * regular residents never have to decode acronyms like SWP, GWP, WL, or IN in the main view.
 */

import type { TraceResult, WaterSourceRecord } from "../types";

export function formatPrimarySource(code: string | null | undefined): string {
  switch ((code || "").trim().toUpperCase()) {
    case "SWP":
      return "Purchased Surface Water";
    case "GWP":
      return "Purchased Groundwater";
    case "GUP":
      return "Purchased Groundwater (Surface-Influenced)";
    case "SW":
      return "Local Surface Water (River/Lake)";
    case "GW":
      return "Local Groundwater (Wells)";
    case "GU":
      return "Local Groundwater (Surface-Influenced)";
    default:
      return code ? `Public Water (${code})` : "Public Water Source";
  }
}

export function formatFacilityType(code: string | null | undefined): string {
  switch ((code || "").trim().toUpperCase()) {
    case "IN":
      return "River / Lake Intake";
    case "WL":
      return "Groundwater Well";
    case "SP":
      return "Natural Spring";
    case "IG":
      return "Infiltration Gallery";
    case "TP":
      return "Treatment Plant";
    case "CC":
      return "Wholesale Pipe Connection";
    default:
      return code || "Water Facility";
  }
}

export function formatWaterTypeShort(code: string | null | undefined): string {
  switch ((code || "").trim().toUpperCase()) {
    case "SW":
      return "Surface Water";
    case "GW":
      return "Groundwater";
    case "GU":
      return "Surface-Influenced Groundwater";
    default:
      return code || "Water";
  }
}

function cleanUtilityLabel(name: string): string {
  return name
    .replace(/^(CITY OF |TOWN OF |VILLAGE OF |BOROUGH OF |TOWNSHIP OF )/i, "")
    .replace(/,?\s*(CITY OF|TOWN OF|VILLAGE OF)$/i, "")
    .replace(/\bWATER AUTHORITY\b/gi, "Water Authority")
    .replace(/\bWATER SYSTEM\b/gi, "Water System")
    .replace(/\bWATER DISTRICT\b/gi, "Water District")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .map((w) => (w.length <= 2 && /^[A-Z]+$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join(" ");
}

function countNonWellIntakes(sources: WaterSourceRecord[]): { surface: number; springs: number; galleries: number } {
  let surface = 0;
  let springs = 0;
  let galleries = 0;
  for (const s of sources) {
    const ft = (s.facilityType || "").toUpperCase();
    if (ft === "IN") surface += 1;
    else if (ft === "SP") springs += 1;
    else if (ft === "IG") galleries += 1;
  }
  return { surface, springs, galleries };
}

/**
 * Generates a natural, 100% real-data plain-English summary of where ANY of the 18,593
 * US utilities gets its water and how many local wells / treatment plants EPA lists.
 */
export function summarizeWaterSourcesPlainEnglish(
  trace: TraceResult,
  watershedLabel?: string | null
): string {
  const { target, upstreamChains, waterSources, originWaterSources } = trace;
  const srcCode = (target.primarySource || "").toUpperCase();
  const isPurchased = srcCode === "SWP" || srcCode === "GWP" || srcCode === "GUP";

  const pureViol = upstreamChains.filter((c) => c.isPurePurchasedChain && c.violations.length > 0);
  const primaryChain =
    [...pureViol].sort((a, b) => b.hops - a.hops)[0] ||
    upstreamChains.find((c) => c.violations.length > 0) ||
    upstreamChains[0] ||
    null;

  const localCounts = countNonWellIntakes(waterSources);
  const wellCount = target.localWellCount || 0;
  const tpCount = target.tpCount || 0;
  const tpPhrase =
    tpCount > 0 ? `${tpCount} active local treatment ${tpCount === 1 ? "plant" : "plants"}` : "";

  // Clean watershed phrase (strip technical well-ID tails)
  const cleanWatershed =
    watershedLabel && !/^Groundwater Wells\b/i.test(watershedLabel)
      ? watershedLabel.replace(/\s*\(EPA Intake:.*?\)\s*$/i, "").trim()
      : null;

  if (isPurchased && primaryChain) {
    const originName = cleanUtilityLabel(primaryChain.upstreamName);
    const kindWord =
      srcCode === "SWP"
        ? "surface water"
        : srcCode === "GWP"
          ? "groundwater"
          : "surface-influenced groundwater";
    const originPart = cleanWatershed
      ? `Buys ${kindWord} upstream (${cleanWatershed} via ${originName})`
      : `Buys ${kindWord} upstream via ${originName}`;

    const localParts: string[] = [];
    if (wellCount > 0) {
      localParts.push(`${wellCount} local groundwater ${wellCount === 1 ? "well" : "wells"}`);
    }
    if (localCounts.surface > 0) {
      localParts.push(`${localCounts.surface} local river/lake ${localCounts.surface === 1 ? "intake" : "intakes"}`);
    }
    if (localCounts.springs > 0) {
      localParts.push(`${localCounts.springs} natural ${localCounts.springs === 1 ? "spring" : "springs"}`);
    }

    let sentence = originPart;
    if (localParts.length > 0) {
      sentence += ` and blends it with ${localParts.join(" and ")}`;
    }
    if (tpPhrase) {
      sentence += ` (${tpPhrase}).`;
    } else {
      sentence += ".";
    }
    return sentence;
  }

  // Self-supplied or own-source system (0 wholesale supply hops, or own-source with supplemental tie)
  const localParts: string[] = [];
  if (localCounts.surface > 0) {
    localParts.push(`${localCounts.surface} river/lake ${localCounts.surface === 1 ? "intake" : "intakes"}`);
  }
  if (localCounts.springs > 0) {
    localParts.push(`${localCounts.springs} natural ${localCounts.springs === 1 ? "spring" : "springs"}`);
  }
  if (localCounts.galleries > 0) {
    localParts.push(`${localCounts.galleries} infiltration ${localCounts.galleries === 1 ? "gallery" : "galleries"}`);
  }
  if (wellCount > 0) {
    localParts.push(`${wellCount} local groundwater ${wellCount === 1 ? "well" : "wells"}`);
  }

  const baseDesc = cleanWatershed
    ? `Draws water locally from ${cleanWatershed}`
    : `Draws water locally (${formatPrimarySource(target.primarySource)})`;

  const detailBits = [...localParts];
  if (tpPhrase) detailBits.push(tpPhrase);

  let sentence = detailBits.length > 0 ? `${baseDesc} using ${detailBits.join(" and ")}` : baseDesc;

  if (primaryChain && !isPurchased) {
    const supName = cleanUtilityLabel(primaryChain.upstreamName);
    sentence += `, with a secondary wholesale link to ${supName}.`;
  } else if (originWaterSources.length === 0 && upstreamChains.length === 0) {
    sentence += " — self-supplied with no upstream wholesale pipes.";
  } else {
    sentence += ".";
  }
  return sentence;
}
