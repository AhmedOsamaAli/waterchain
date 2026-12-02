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

1. **Never claim tap water is "unsafe" solely from an upstream violation — and never blindly trust `IS_SOURCE_TREATED_IND = 'Y'` without checking real downstream EPA treatment chemistry (`sdwis.treatment`).** Always report the exact 4-tier WaterChain verdict:
   - `DIRECT_VIOLATION` (`OPEN` vs `RESOLVED`)
   - `UPSTREAM_UNTREATED` (always state whether `OPEN` or `RESOLVED` with `rtcDate` and `SOX` enforcement codes, plus the exact `treatmentReason` — e.g., `SELLER_TREATED_FLAG_NO_LOCAL_TP`, `NON_TARGETED_TREATMENT_ONLY` across every upstream contaminant class, or `EXPLICIT_UNTREATED`!)
   - `UPSTREAM_RETREATED_OR_SUPPLEMENTAL` (`TARGETED_TREATMENT` when EPA `sdwis.treatment` confirms downstream processes target **every** upstream contaminant class, or `SUPPLEMENTAL` for own-source interties — never exaggerate!)
   - `UNKNOWN` (`PARTIAL_PIPE_TREATMENT`, only 10 US systems nationwide — explicitly state EPA records mixed parallel pipes)
2. **Always surface all federal evidence layers & caveats:**
   - **EPA July 2026 UCMR 5 PFAS ("forever chemicals"):** check `EPA_UCMR5_PFAS` and upstream PFAS blind-spot caveats (EPA's April 2024 final 4.0 ppt PFOA/PFOS MCL compliance begins in 2029, so PFAS does not yet appear in SDWA violations; recommend NSF/ANSI 53 Activated Carbon or NSF/ANSI 58 RO when PFAS exceeds 2024 MCLs!).
   - **EPA Sanitary Survey Significant Deficiencies (`SDWA_SITE_VISITS.csv`):** report `EPA_SANITARY_SURVEY` physical inspection findings when present.
   - **Temporal Tap-Sample Discipline:** never treat a `PRE_DATES_VIOLATION` Lead/Copper tap sample (`PB90`/`CU90`) as post-violation clearance!
   - **Local Blending & Multi-Source:** always disclose local groundwater well blending (`hasLocalWells`), `BLENDED_MULTI_SOURCE` clean+violated direct parent branches, and official EPA Emergency/Seasonal interties (`[:EMERGENCY_BACKUP]`) separately from permanent supply pipes.
   - **Status-Aware Guidance:** never recommend boiling water for a RESOLVED past microbial notice or for chemical/metal contaminants (TTHM/HAA5/Lead/Arsenic/PFAS — boiling concentrates them!).
3. **Always cite verifiable official government links:** include the exact EPA `PWSID`, `VIOLATION_ID`, EPA ECHO Facility Report URL (`https://echo.epa.gov/detailed-facility-report?fid=<PWSID>`), and live EPA Envirofacts JSON URL (`https://data.epa.gov/efservice/VIOLATION/PWSID/<PWSID>/JSON`).
4. **Never expose personal employee names or emails** — share only official utility office phone numbers and public government links.

## Recommended Tool Sequence

1. Call `trace_tap(query="<ZIP, city, or PWSID>", output_format="toon")` first for compact, complete multi-hop evidence.
2. For regional outage/drought questions, call `simulate_outage(wholesaler_pwsid="...")` or `hazard_box_simulation(min_lat, min_lon, max_lat, max_lon)`.
3. For national investigative audits, call `list_blindspots(limit=20)`.
4. If the user wants to contact their utility, call `draft_utility_inquiry(pwsid="...")`.
5. For custom graph exploration, call `run_readonly_cypher(cypher="...", mode="toon")` — always anchor paths on the target system and filter `isMutualAid = false`.
