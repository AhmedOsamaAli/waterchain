/**
 * Selective real source-water river & lake matcher for MapLibre GL.
 *
 * Matches ONLY the specific real river(s), lake(s), or reservoir(s) feeding the
 * currently inspected origin water plant (derived from official EPA SDWA
 * `WaterSource` intake records), so MapLibre highlights the true source watershed
 * in luminous sapphire hydro-blue while all unrelated background waterways stay
 * calm cartographic pale blue (#CFE2EE).
 */

export interface SourceWaterHighlight {
  displayLabel: string;
  sourceKind: "surface" | "groundwater";
  waterwayNames: string[];
  waterBodyNames: string[];
  epaIntakeNames: string[];
  originCoord?: [number, number] | null;
  genericIntakeOnly?: boolean;
  corridorBounds?: [number, number, number, number];
}

// Verified mappings where EPA intake names use plant/island nicknames
const KNOWN_SYSTEM_WATERSHEDS: Record<string, SourceWaterHighlight> = {
  TX1050001: {
    displayLabel: "Guadalupe River & San Marcos River (Lake Dunlap / Spring Lake)",
    sourceKind: "surface",
    waterwayNames: ["Guadalupe River", "San Marcos River", "Blanco River"],
    waterBodyNames: ["Lake Dunlap", "Spring Lake", "Canyon Lake"],
    epaIntakeNames: ["INTAKE 1 - LK DUNLAP", "1 - SPRING LAKE PS (GUI)", "2 - SPRING LAKE PS (GUI)"],
  },
  MI0002838: {
    displayLabel: "Detroit River, Lake St. Clair & Lake Huron",
    sourceKind: "surface",
    waterwayNames: ["Detroit River", "St. Clair River", "Clinton River"],
    waterBodyNames: ["Lake St. Clair", "Lake Huron", "Detroit River"],
    epaIntakeNames: [
      "WATERWORKS PARKS INTAKE",
      "SOUTWEST FIGHTING ISLAND INTAKE",
      "LAKE HURON WTP INTAKE",
      "SPRINGWELLS/NORTHEAST WTPS INTAKE",
    ],
  },
  CA3410029: {
    displayLabel: "Sacramento River (Freeport Regional Water Intake)",
    sourceKind: "surface",
    waterwayNames: ["Sacramento River", "American River"],
    waterBodyNames: ["Sacramento River", "Folsom Lake"],
    epaIntakeNames: ["FREEPORT INTAKE - RAW"],
  },
  NY2202346: {
    displayLabel: "Black River (Watertown Municipal Intake)",
    sourceKind: "surface",
    waterwayNames: ["Black River"],
    waterBodyNames: ["Black River"],
    epaIntakeNames: ["BLACK RIVER"],
  },
  TX1010013: {
    displayLabel: "Lake Houston & Trinity River",
    sourceKind: "surface",
    waterwayNames: ["Trinity River", "San Jacinto River", "Buffalo Bayou"],
    waterBodyNames: ["Lake Houston", "Lynchburg Reservoir"],
    epaIntakeNames: [
      "INTAKE 1 - TRINITY RIVER CIWA CANAL",
      "INTAKE 3 - LAKE HOUSTON",
      "INTAKE 2 - LYNCHBURG RESERVOIR",
    ],
  },
  IL0316000: {
    displayLabel: "Lake Michigan (Chicago Municipal Cribs)",
    sourceKind: "surface",
    waterwayNames: ["Chicago River"],
    waterBodyNames: ["Lake Michigan"],
    epaIntakeNames: ["LAKE MICHIGAN"],
  },
  CA1910087: {
    displayLabel: "Colorado River & California Aqueduct",
    sourceKind: "surface",
    waterwayNames: ["Colorado River", "California Aqueduct"],
    waterBodyNames: ["Lake Havasu", "Lake Mathews", "Diamond Valley Lake"],
    epaIntakeNames: ["COLORADO RIVER AQUEDUCT"],
  },
  NY1400422: {
    displayLabel: "Lake Erie & Niagara River (Buffalo Municipal Intake)",
    sourceKind: "surface",
    waterwayNames: ["Niagara River", "Buffalo River"],
    waterBodyNames: ["Lake Erie", "Niagara River"],
    epaIntakeNames: ["LAKE ERIE INTAKE"],
  },
  NY1400443: {
    displayLabel: "Lake Erie & Niagara River (Erie County WA Intakes)",
    sourceKind: "surface",
    waterwayNames: ["Niagara River", "Buffalo River"],
    waterBodyNames: ["Lake Erie", "Niagara River"],
    epaIntakeNames: ["STURGEON POINT WTP", "VAN DE WATER WTP"],
  },
  WA5377050: {
    displayLabel: "Cedar River & South Fork Tolt River (Seattle Public Utilities)",
    sourceKind: "surface",
    waterwayNames: ["Cedar River", "Tolt River", "South Fork Tolt River"],
    waterBodyNames: ["Chester Morse Lake", "South Fork Tolt Reservoir", "Lake Youngs"],
    epaIntakeNames: ["CEDAR RIVER", "TOLT RIVER"],
  },
  WA5386800: {
    displayLabel: "Green River Watershed (Tacoma Water)",
    sourceKind: "surface",
    waterwayNames: ["Green River"],
    waterBodyNames: ["Howard A. Hanson Reservoir", "Eagle Gorge Reservoir"],
    epaIntakeNames: ["GREEN RIVER", "PRAIRIE SPRINGS"],
  },
  OR4100657: {
    displayLabel: "Bull Run River Watershed (Portland Water Bureau)",
    sourceKind: "surface",
    waterwayNames: ["Bull Run River", "Sandy River"],
    waterBodyNames: ["Bull Run Lake", "Bull Run Reservoir"],
    epaIntakeNames: ["BULL RUN RIVER"],
  },
  NY7003493: {
    displayLabel: "Catskill, Delaware & Croton Reservoir System (Kensico Reservoir)",
    sourceKind: "surface",
    waterwayNames: ["Croton River", "Esopus Creek", "Delaware River"],
    waterBodyNames: ["Kensico Reservoir", "West Branch Reservoir", "New Croton Reservoir", "Ashokan Reservoir"],
    epaIntakeNames: ["KENSICO RESERVOIR DEL18", "WEST BRANCH RESERVOIR"],
  },
  MA6000000: {
    displayLabel: "Quabbin & Wachusett Reservoirs (MWRA)",
    sourceKind: "surface",
    waterwayNames: ["Swift River", "Nashua River"],
    waterBodyNames: ["Quabbin Reservoir", "Wachusett Reservoir"],
    epaIntakeNames: ["QUABBIN RESERVOIR", "RESERVOIR NO. 3"],
  },
  NV0000289: {
    displayLabel: "Lake Mead / Colorado River (Southern Nevada Water Authority)",
    sourceKind: "surface",
    waterwayNames: ["Colorado River"],
    waterBodyNames: ["Lake Mead"],
    epaIntakeNames: ["SNWS INTAKE 3"],
  },
  WI2410100: {
    displayLabel: "Lake Michigan (Milwaukee Water Works)",
    sourceKind: "surface",
    waterwayNames: ["Milwaukee River"],
    waterBodyNames: ["Lake Michigan"],
    epaIntakeNames: ["LAKE MICHIGAN INTAKE 1", "LAKE MICHIGAN INTAKE 2"],
  },
  OH1801212: {
    displayLabel: "Lake Erie (Cleveland Public Water System)",
    sourceKind: "surface",
    waterwayNames: ["Cuyahoga River"],
    waterBodyNames: ["Lake Erie"],
    epaIntakeNames: ["BALDWIN", "CROWN", "GARRETT MORGAN", "NOTTINGHAM"],
  },
  CA3810701: {
    displayLabel: "Hetch Hetchy, Calaveras & Crystal Springs Reservoirs (SF Regional)",
    sourceKind: "surface",
    waterwayNames: ["Tuolumne River", "Alameda Creek"],
    waterBodyNames: ["Hetch Hetchy Reservoir", "Calaveras Reservoir", "Crystal Springs Reservoir", "San Antonio Reservoir"],
    epaIntakeNames: ["CALAVERAS RESERVOIR", "HETCH HETCHY"],
  },
};

// Nationwide major US rivers matched ONLY against verified surface-water intakes
// (state/city names require explicit RIVER/R. so street/well names like "COLORADO WELL" NEVER match!)
const MAJOR_US_RIVERS: [RegExp, string][] = [
  [/\bNIAGARA\s*(RIVER|R\.?)?\b/i, "Niagara River"],
  [/\bBUFFALO\s+RIVER\b/i, "Buffalo River"],
  [/\bMISSISSIPPI\s+(RIVER|R\.?)\b/i, "Mississippi River"],
  [/\bOHIO\s+(RIVER|R\.?)\b/i, "Ohio River"],
  [/\bMISSOURI\s+(RIVER|R\.?)\b/i, "Missouri River"],
  [/\bCOLORADO\s+(RIVER|R\.?)\b/i, "Colorado River"],
  [/\bPOTOMAC\b/i, "Potomac River"],
  [/\bDELAWARE\s+(RIVER|R\.?)\b/i, "Delaware River"],
  [/\bHUDSON\s+(RIVER|R\.?)\b/i, "Hudson River"],
  [/\bCOLUMBIA\s+(RIVER|R\.?)\b/i, "Columbia River"],
  [/\bSACRAMENTO\s+(RIVER|R\.?)\b/i, "Sacramento River"],
  [/\bAMERICAN\s+RIVER\b/i, "American River"],
  [/\bSAN\s+MARCOS\s+(RIVER|R\.?)\b/i, "San Marcos River"],
  [/\bGUADALUPE\b/i, "Guadalupe River"],
  [/\bDETROIT\s+RIVER\b/i, "Detroit River"],
  [/\bBLACK\s+RIVER\b/i, "Black River"],
  [/\bRIO\s+GRANDE\b/i, "Rio Grande"],
  [/\bCHATTAHOOCHEE\b/i, "Chattahoochee River"],
  [/\bBRAZOS\b/i, "Brazos River"],
  [/\bTRINITY\s+(RIVER|R\.?)\b/i, "Trinity River"],
  [/\bARKANSAS\s+RIVER\b/i, "Arkansas River"],
  [/\bTENNESSEE\s+RIVER\b/i, "Tennessee River"],
  [/\bCUMBERLAND\s+(RIVER|R\.?)\b/i, "Cumberland River"],
  [/\bSAVANNAH\s+RIVER\b/i, "Savannah River"],
  [/\bSUSQUEHANNA\b/i, "Susquehanna River"],
  [/\bSCHUYLKILL\b/i, "Schuylkill River"],
  [/\bALLEGHENY\b/i, "Allegheny River"],
  [/\bMONONGAHELA\b/i, "Monongahela River"],
  [/\bSCIOTO\b/i, "Scioto River"],
  [/\bWABASH\b/i, "Wabash River"],
  [/\bJAMES\s+RIVER\b/i, "James River"],
  [/\bROANOKE\s+(RIVER|R\.?)\b/i, "Roanoke River"],
  [/\bSABINE\s+(RIVER|R\.?)\b/i, "Sabine River"],
  [/\bNECHES\b/i, "Neches River"],
  [/\bRED\s+RIVER\b/i, "Red River"],
  [/\bPLATTE\s+(RIVER|R\.?)\b/i, "Platte River"],
  [/\bSNAKE\s+RIVER\b/i, "Snake River"],
  [/\bWILLAMETTE\b/i, "Willamette River"],
  [/\bSAN\s+JOAQUIN\s+(RIVER|R\.?)\b/i, "San Joaquin River"],
  [/\bMERRIMACK\b/i, "Merrimack River"],
  [/\bCONNECTICUT\s+RIVER\b/i, "Connecticut River"],
  [/\bKENTUCKY\s+RIVER\b/i, "Kentucky River"],
  [/\bCATAWBA\b/i, "Catawba River"],
  [/\bCAPE\s+FEAR\b/i, "Cape Fear River"],
  [/\bPASSAIC\b/i, "Passaic River"],
  [/\bMAUMEE\b/i, "Maumee River"],
  [/\bCUYAHOGA\b/i, "Cuyahoga River"],
  [/\bILLINOIS\s+RIVER\b/i, "Illinois River"],
  [/\bCEDAR\s+RIVER\b/i, "Cedar River"],
  [/\bTOLT\s+RIVER\b/i, "Tolt River"],
  [/\bGREEN\s+RIVER\b/i, "Green River"],
  [/\bBULL\s+RUN\s+RIVER\b/i, "Bull Run River"],
  [/\bHURON\s+RIVER\b/i, "Huron River"],
  [/\bTUOLUMNE\b/i, "Tuolumne River"],
];

const MAJOR_US_LAKES: [RegExp, string][] = [
  [/\bLAKE\s+MICHIGAN\b|\bLK\.?\s+MICHIGAN\b/i, "Lake Michigan"],
  [/\bLAKE\s+HURON\b|\bLK\.?\s+HURON\b/i, "Lake Huron"],
  [/\bLAKE\s+ERIE\b|\bLK\.?\s+ERIE\b/i, "Lake Erie"],
  [/\bLAKE\s+ONTARIO\b|\bLK\.?\s+ONTARIO\b/i, "Lake Ontario"],
  [/\bLAKE\s+SUPERIOR\b|\bLK\.?\s+SUPERIOR\b/i, "Lake Superior"],
  [/\bLAKE\s+ST\.?\s*CLAIR\b/i, "Lake St. Clair"],
  [/\bLAKE\s+TRAVIS\b|\bLK\.?\s+TRAVIS\b/i, "Lake Travis"],
  [/\bLAKE\s+AUSTIN\b/i, "Lake Austin"],
  [/\bLAKE\s+HOUSTON\b/i, "Lake Houston"],
  [/\bLAKE\s+MEAD\b/i, "Lake Mead"],
  [/\bLAKE\s+LANIER\b/i, "Lake Sidney Lanier"],
  [/\bLAKE\s+NORMAN\b/i, "Lake Norman"],
  [/\bLAKE\s+CHAMPLAIN\b/i, "Lake Champlain"],
  [/\bLAKE\s+TAHOE\b/i, "Lake Tahoe"],
  [/\bFOLSOM\s+LAKE\b/i, "Folsom Lake"],
  [/\bCANYON\s+LAKE\b/i, "Canyon Lake"],
  [/\bLAKE\s+DUNLAP\b|\bLK\.?\s+DUNLAP\b/i, "Lake Dunlap"],
  [/\bLAVON\b/i, "Lavon Lake"],
  [/\bLEWISVILLE\b/i, "Lewisville Lake"],
  [/\bRAY\s+HUBBARD\b/i, "Lake Ray Hubbard"],
  [/\bLAKE\s+PLEASANT\b/i, "Lake Pleasant"],
  [/\bLAKE\s+TEXOMA\b/i, "Lake Texoma"],
  [/\bQUABBIN\b/i, "Quabbin Reservoir"],
  [/\bKENSICO\b/i, "Kensico Reservoir"],
  [/\bCALAVERAS\b/i, "Calaveras Reservoir"],
  [/\bPARDEE\b/i, "Pardee Reservoir"],
  [/\bLAKE\s+SKINNER\b/i, "Lake Skinner"],
  [/\bLAKE\s+HODGES\b/i, "Lake Hodges"],
];

const RIVER_EXTRACT_RE =
  /\b([A-Z][A-Z0-9\s.'-]{1,28}?)\s+(RIVER|CREEK|BAYOU|CANAL|STREAM|BROOK|BRANCH)\b/gi;
const LAKE_EXTRACT_RE =
  /\b(?:(LAKE|LK\.?)\s+([A-Z][A-Z0-9\s.'-]{1,24})|([A-Z][A-Z0-9\s.'-]{1,24})\s+(LAKE|RESERVOIR|POND|RES\.?))\b/gi;

function toTitleCase(s: string): string {
  return s
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w === "st." ? "St." : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

export function resolveSourceWaterHighlight(
  originIds: string[],
  intakeStrings: string[],
  fallbackPrimarySource?: string,
  originCoord?: [number, number] | null,
  hasSurfaceIntake?: boolean
): SourceWaterHighlight | null {
  for (const id of originIds) {
    if (KNOWN_SYSTEM_WATERSHEDS[id]) {
      return { ...KNOWN_SYSTEM_WATERSHEDS[id], originCoord: originCoord ?? null };
    }
  }

  const cleanIntakes = intakeStrings.filter(Boolean);
  const srcUpper = (fallbackPrimarySource || "").toUpperCase();
  const isPureGroundwater = (srcUpper === "GW" || srcUpper === "GWP") && !hasSurfaceIntake;

  // NEVER match street/well names (e.g. "COLORADO WELL", "#3 MISSOURI ST") as surface rivers for GW systems!
  if (isPureGroundwater) {
    const label = cleanIntakes.find((s) => /WELL/i.test(s)) || "Local Groundwater Aquifer Wells (EPA SDWA)";
    return {
      displayLabel: `Groundwater Wells · ${label.slice(0, 72)}`,
      sourceKind: "groundwater",
      waterwayNames: [],
      waterBodyNames: [],
      epaIntakeNames: cleanIntakes.slice(0, 3),
      originCoord: originCoord ?? null,
    };
  }

  const waterwayNames = new Set<string>();
  const waterBodyNames = new Set<string>();

  for (const raw of cleanIntakes) {
    // Skip consolidated well-group strings when scanning for surface rivers
    if (/^\d+\s+Local\s+Well/i.test(raw)) continue;
    for (const [rx, canonical] of MAJOR_US_RIVERS) {
      if (rx.test(raw)) waterwayNames.add(canonical);
    }
    for (const [rx, canonical] of MAJOR_US_LAKES) {
      if (rx.test(raw)) waterBodyNames.add(canonical);
    }

    const cleaned = raw
      .replace(/^INTAKE\s*#?\d*\s*[-:]?\s*/i, "")
      .replace(/\b(RAW|WTP|PS|SWTP|INTAKE|PLANT|WELL\s*#?\d*)\b/gi, " ")
      .trim();

    for (const m of cleaned.matchAll(RIVER_EXTRACT_RE)) {
      const candidate = toTitleCase(`${m[1].trim()} ${m[2].trim()}`);
      if (candidate.length >= 6 && !/^Raw\b/i.test(candidate)) waterwayNames.add(candidate);
    }
    for (const m of cleaned.matchAll(LAKE_EXTRACT_RE)) {
      if (m[2]) {
        const nm = toTitleCase(m[2].trim());
        if (nm.length >= 3) waterBodyNames.add(`Lake ${nm}`);
      } else if (m[3] && m[4]) {
        const base = toTitleCase(m[3].trim());
        const suffix = m[4].toUpperCase().startsWith("RES") ? "Reservoir" : toTitleCase(m[4]);
        if (base.length >= 3) waterBodyNames.add(`${base} ${suffix}`);
      }
    }
  }

  if (waterwayNames.size > 0 || waterBodyNames.size > 0) {
    const allLabels = [...waterwayNames, ...waterBodyNames];
    return {
      displayLabel: allLabels.slice(0, 3).join(" & "),
      sourceKind: "surface",
      waterwayNames: [...waterwayNames],
      waterBodyNames: [...waterBodyNames],
      epaIntakeNames: cleanIntakes.slice(0, 4),
      originCoord: originCoord ?? null,
    };
  }

  const hasWellText = cleanIntakes.some((s) => /WELL/i.test(s));
  const isGw = fallbackPrimarySource === "GW" || fallbackPrimarySource === "GWP" || hasWellText;
  if (isGw) {
    const label = cleanIntakes.find((s) => /WELL/i.test(s)) || "Local Groundwater Aquifer Wells (EPA SDWA)";
    return {
      displayLabel: `Groundwater Wells · ${label.slice(0, 72)}`,
      sourceKind: "groundwater",
      waterwayNames: [],
      waterBodyNames: [],
      epaIntakeNames: cleanIntakes.slice(0, 3),
      originCoord: originCoord ?? null,
    };
  }

  const isSurfaceCode = fallbackPrimarySource === "SW" || fallbackPrimarySource === "SWP";
  if (cleanIntakes.length > 0 || isSurfaceCode) {
    return {
      displayLabel: "EPA Surface Water Intake — river name not listed in EPA record",
      sourceKind: "surface",
      waterwayNames: [],
      waterBodyNames: [],
      epaIntakeNames: cleanIntakes.slice(0, 3),
      originCoord: originCoord ?? null,
      genericIntakeOnly: true,
    };
  }

  return null;
}
