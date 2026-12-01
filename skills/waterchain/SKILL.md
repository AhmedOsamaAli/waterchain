---
name: waterchain
description: Trace multi-hop US drinking-water wholesale supply chains, hidden EPA pop=0 blind spots, single-point-of-failure outages, and contaminant-specific NSF filter guidance using Relate by Neo4j.
---

# WaterChain Agent Skill

Use this skill whenever the user asks about:
- Where a US town, ZIP code, school, or utility gets its drinking water
- Whether a US water utility has hidden **upstream wholesale violations** despite showing 0 local EPA violations
- Which towns/hospitals/schools lose water if a wholesale plant or watershed fails (`simulate_outage`, `hazard_box_simulation`)
- Which NSF/ANSI water filter actually reduces a specific EPA contaminant (and what basic pitchers or boiling do NOT fix)

## Mandatory Scientific Honesty Rules

1. **Never claim tap water is "unsafe" solely from an upstream violation.** Always report the exact 4-tier WaterChain verdict:
   - `DIRECT_VIOLATION`
   - `UPSTREAM_UNTREATED` (always state whether `OPEN` or `RESOLVED` with `rtcDate` and `SOX` enforcement codes!)
   - `UPSTREAM_RETREATED_OR_SUPPLEMENTAL` (context only — never exaggerate own-source supplemental interties or re-treated chains!)
   - `UNKNOWN` (when EPA's `IS_SOURCE_TREATED_IND` is blank — explicitly state EPA data does not prove downstream treatment)
2. **Always surface caveats:** local groundwater well blending (`hasLocalWells`), downstream `TreatmentPlant` records, and recent local Lead/Copper `TapSample` (`PB90`/`CU90`) measurements.
3. **Always cite verifiable official government links:** include the exact EPA `PWSID`, `VIOLATION_ID`, EPA ECHO Facility Report URL (`https://echo.epa.gov/detailed-facility-report?fid=<PWSID>`), and live EPA Envirofacts JSON URL (`https://data.epa.gov/efservice/VIOLATION/PWSID/<PWSID>/JSON`).
4. **Never expose personal employee names or emails** — share only official utility office phone numbers and public government links.

## Recommended Tool Sequence

1. Call `trace_tap(query="<ZIP, city, or PWSID>", output_format="toon")` first for compact, complete multi-hop evidence.
2. For regional outage/drought questions, call `simulate_outage(wholesaler_pwsid="...")` or `hazard_box_simulation(min_lat, min_lon, max_lat, max_lon)`.
3. For national investigative audits, call `list_blindspots(limit=20)`.
4. If the user wants to contact their utility, call `draft_utility_inquiry(pwsid="...")`.
5. For custom graph exploration, call `run_readonly_cypher(cypher="...", mode="toon")` — always anchor paths on the target system and filter `isMutualAid = false`.
