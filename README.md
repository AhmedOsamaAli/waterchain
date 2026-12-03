# WaterChain — US Drinking-Water Wholesale Supply-Chain Graph

**Built for the Relate by Neo4j Hackathon 2026** · 100% Public-Domain US EPA SDWA (`2026Q3`) + EPA `sdwis.treatment` + EPA UCMR 5 PFAS (July 2026) + 2024 US Census Gazetteer · **$0 budget · Zero API keys required · Zero synthetic data**

> **At a Glance (30-Second Judge Summary)**
> - **Problem:** Flat EPA tables hide multi-hop upstream violations (Kyle TX shows `0` local & `0` seller violations, hiding a 2-hop TTHM exceedance), mark wholesalers as `pop = 0` (hiding 3.51M Michigan residents fed by GLWA), falsely reassure towns via unverified `IS_SOURCE_TREATED_IND = 'Y'` flags, and leave **1,191 untested downstream towns (1.17M residents)** blind to upstream **UCMR 5 PFAS ("forever chemicals")** above EPA's 2024 4.0 ppt limit.
> - **Solution:** A single **15.70 MiB (`16.47 MB`) Relate v1.5.0 graph (`data/waterchain_us.rl`, `95,531` nodes, `163,415` edges)** running identically in **Zero-Install Browser WASM (with OPFS Read-Only `ADR-0145/0136` caching & instant ~220 ms phone boot)**, **Python CLI**, and **Read-Only MCP (`--mode toon`)** — with **100% offline click-anywhere lookup (2–8 ms)**, **33,746 EPA chemical processes (`UNKNOWN` cut 98.1%: `535 → 10`, `0` `UPSTREAM_TREATMENT_UNKNOWN`)**, **multi-contaminant chain verification across every upstream violation class**, **3,070 EPA Emergency/Seasonal backup interties**, **4,262 Sanitary Survey Significant Deficiencies**, and **7,289 UCMR 5 PFAS utilities**.
> - **Proof:** **41/41** pytest (incl. nationwide BFS parity, 50-city raw-EPA audit, multi-contaminant chemistry, Cypher read-only sanitizer & manifest-vs-doc drift gate) · **111/111** Native ↔ Browser WASM ↔ Python parity (`0` diffs, incl. all 342 `(:TreatmentProcess)` nodes & 33,746 `[:HAS_TREATMENT_PROCESS]` edges) · **900-call Leak-Free 3-Arm Scientific Benchmark across 5 frontier/fast LLMs** (**30.7%** Flat EPA → **95.0%** Raw Relate Graph, `p ≤ 2.1×10⁻⁹` → **98.3%** Domain MCP TOON, **78.6% smaller than JSON**).
> - **Live Demo (Zero-Install Browser WASM):** **https://ahmedosamaali.github.io/waterchain/** (supports shareable deep links like [`?pwsid=TX1050002`](https://ahmedosamaali.github.io/waterchain/?pwsid=TX1050002) and [`?mode=outage&hub=MI0002838`](https://ahmedosamaali.github.io/waterchain/?mode=outage&hub=MI0002838))
> - **60fps Walkthrough Video (YouTube):** **[Watch WaterChain Demo on YouTube (3m 30s)](https://youtu.be/zx0UJzO7Rn4)**
> - **Quickstart (Local Browser):** `cd web && npm install && npm run dev` · **CLI:** `pip install -e ".[dev,mcp,fast]" && waterchain trace 78640` · **Deep Docs:** [Architecture & Chemistry Rules](docs/ARCHITECTURE.md) · [Data Provenance & Privacy](docs/SOURCES.md)

### Watch the 60fps Walkthrough Demo

[![Watch WaterChain 60fps Demo on YouTube](docs/screenshots/00_demo_video_cover.png)](https://youtu.be/zx0UJzO7Rn4)

### Live Browser App Preview (100% Client-Side `@relate/relate-wasm` + MapLibre GL)

| 1. 50-State Verdict Constellation (`18,593` Utilities) | 2. Multi-Hop Tap Trace (`Kyle, TX` · 2-Hop TTHM) |
|---|---|
| ![50-state US utility constellation](docs/screenshots/00_us_overview_dots.png) | ![Kyle TX 2-hop trace](docs/screenshots/01_trace_kyle_tx.png) |

| 3. Plant Shutdown Cascade (`GLWA Detroit` · 115 Towns) | 4. National `pop=0` Audit & 900-Call Benchmark |
|---|---|
| ![GLWA Detroit outage cascade](docs/screenshots/02_outage_glwa.png) | ![National pop=0 audit](docs/screenshots/03_audit_benchmark.png) |

---

## Mode

**Single file (`data/waterchain_us.rl`, Relate v1.5.0)** — one portable **15.70 MiB** single-file Relate graph powering four synchronized, zero-key surfaces (opened strictly `--read-only` for reads):
1. **Zero-Install Browser App (`web/`):** `@relate/relate-wasm` inside a Dedicated Web Worker + MapLibre GL with selective real source-river highlighting, steel-cased hydraulic pipe animation, geospatial `point.withinBBox` hazard-box simulation, downloadable verified evidence dossiers, and an editable live Cypher 25 inspector.
2. **Embedded CLI (`waterchain`):** Cross-platform Python CLI querying committed `data/waterchain_us.rl` strictly with `--read-only` (`trace`, `blindspots`, `outage`, `hazard-box`, `witness`, `report`, `sync`, `serve-mcp`).
3. **Read-Only MCP Server + Agent Skill (`mcp_server/` + `skills/waterchain/SKILL.md`):** Native `relate serve --database data/waterchain_us.rl --read-only --mcp stdio` AND domain MCP wrapper emitting compact TOON (`--mode toon`) evidence with official EPA verification links.
4. **Zero-Clone Judge Query (`relate --load`):** Inspect the committed `.rl` graph directly from GitHub in one command without cloning.

---

## Why

Check **City of Kyle, Texas (`TX1050002`, 52,000 residents)** in flat US EPA tables and it shows **`0` direct health violations**. Check its direct wholesale seller (**GBRA IH-35 Transmission Main, `TX1050149`, EPA listed `pop = 0`**) and it ALSO shows **`0` violations**. Only by traversing **2 hops upstream** to **City of San Marcos (`TX1050001`)** do you uncover a **2025 TTHM Maximum Contaminant Level exceedance (`0.081 mg/L` vs `0.080 mg/L`)** with no downstream re-treatment recorded along the purchased-water chain.

Worse, regional wholesale authorities like **Great Lakes Water Authority (`MI0002838`)** report **`POPULATION_SERVED_COUNT = 0`** in EPA's flat table because they sell wholesale to towns rather than directly to households — hiding **115 dependent Michigan towns serving 3,512,219 real residents** (**111** single-point-of-failure systems serving **3,420,687** people with zero permanent backup wholesaler, while **4** systems — **Flint, MI**, **Hurley Medical Center**, **McLaren Flint Hospital**, and **Superior Township** — stay covered via independent real backup ties to Genesee County/Karegnondi and Ann Arbor).

WaterChain turns EPA's flat 4.1 GB SDWA archive + EPA's **`sdwis.treatment` chemical process registry (`33,746` real process links across `342` unique EPA treatment processes & `6,789` buyer utilities)** + **July 2026 EPA UCMR 5 PFAS monitoring (`7,289` utilities, `1,431` exceeding EPA's 2024 MCLs)** + **`SDWA_SITE_VISITS.csv` physical inspections (`4,262` utilities with Significant Deficiencies)** into a single **15.70 MiB (`16.47 MB`) Relate v1.5.0 graph (`data/waterchain_us.rl`)** with a **100% offline graph-native `SpatialTile` index** (zero external runtime geocoding or ArcGIS calls!) and a **4-tier zero-assumption verdict engine**:
- Separates **271 bidirectional mutual-aid cycles (`isMutualAid: true`)**, **2 strict EPA 3-cycles (`isMultiHopCycle: true`)**, and **3,070 official EPA Emergency/Seasonal backup interties (`[:EMERGENCY_BACKUP]`)** from normal permanent supply chains.
- Distinguishes **pure purchased-primary chains (`SWP`/`GWP`/`GUP`)** from **own-source supplemental interties** (e.g., City of Houston `TX1010013`).
- Verifies **actual EPA chemical treatment processes (`sdwis.treatment`)** across **every upstream contaminant class on each chain** (including `tpCount = 0` checks!) — cutting nationwide `UNKNOWN` verdicts by **98.1% (`535 → 10`, `0` `UPSTREAM_TREATMENT_UNKNOWN` left nationwide!)**, catching `54` false-`'Y'` zero-plant utilities (Howard County MD, 286k; Randolph County AL) and `274` non-targeted-treatment utilities (Fort Drum NY running UV/Chlorination/Fluoridation against upstream HAA5; Dishchii Bikoh Community School `090400049` with OPEN Lead/Copper alongside Microbial), while certifying **648 `TARGETED_TREATMENT`** utilities (e.g., Galveston TX Polyphosphate Inhibitor for Lead/Copper).
- Uncovers **1,191 untested downstream purchased-water towns (1,169,333 residents)** fed by wholesalers exceeding EPA's April 2024 final **PFAS ("forever chemicals") MCLs** (e.g., College Park GA, Fort Campbell KY, plus local detections in Miami-Dade `33.0 ppt` & Sacramento `13.4 ppt`), alongside **4,262 Sanitary Survey Significant Deficiencies**, **`SOX`/`CALCULATED_RTC_DATE`**, **`max()` temporal tap-sample badges**, and a graph-native **EPA/NSF-ANSI filter matrix**.

---

## What the graph models

- **95,531 nodes & 163,415 relationships** across all **50 US states & territories** (100% geocoded via 2024 US Census ZCTA/Place/County Gazetteers with physical-state bounding-box validation, `0` rejected rows on `relate import`, **zero personal employee PII**):
  - `(:WaterSystem)` — **18,593** utilities: **17,196** connected wholesale/buyer utilities + **1,397** major self-supplied US cities (`CWS`, `pop >= 10,000`, e.g., NYC, San Francisco, Buffalo NY, Chandler AZ) carrying `treatmentObjectives`, `treatmentProcesses`, `pfasTested`/`pfasAbove2024Mcl`/`pfasSummary`, `sigDeficiencyCount`/`sigDeficiencyAreas`, `loc: Point`, and more.
  - `[:SUPPLIES]` — **15,129** active permanent wholesale pipes (`buyerTreated`, `sellerTreatment`, `facilityName`, `connCount`, `isMutualAid`, `isMultiHopCycle`) + **`[:EMERGENCY_BACKUP]`** — **3,070** official EPA Emergency (`E`), Seasonal (`S`), and Interim (`I`) backup interties surfaced honestly in Tab 2 outage simulations without polluting normal flow traces.
  - `(:SpatialTile)-[:COVERS]->(:ServiceArea)<-[:SERVES_AREA]-(:WaterSystem)` — **7,136** indexed `0.25° × 0.25°` spatial tiles + **10,451** EPA served-city/ZIP/county service zones sized by real 2024 US Census `ALAND_SQMI` land-area radii (`20,692` `COVERS`, `19,762` `SERVES_AREA`), powering **100% offline click-anywhere lookup in 2–8 ms** via Relate `NodeByLabelSeek (RANGE INDEX t:SpatialTile(key))` with zero external APIs.
  - `(:WaterSource)-[:FEEDS_INTAKE]->(:WaterSystem)` — **10,978** real EPA river/lake/spring intakes (`IN`/`SP`/`IG`, e.g., `INTAKE 1 - LK DUNLAP`, `BLACK RIVER`, `LAKE HURON WTP INTAKE`, `FREEPORT INTAKE - RAW`) plus consolidated local well groups (`WL`).
  - `(:WaterSystem)-[:OPERATES]->(:TreatmentPlant)` — **20,577** active EPA treatment plant records (`TP`), enriched by **342 `(:TreatmentProcess)`** nodes and **33,746 `[:HAS_TREATMENT_PROCESS]`** edges from US EPA `sdwis.treatment` (**6,789** buyer utilities including `tpCount = 0` checks), hydrated identically in both native `.rl` and browser WASM.
  - `(:WaterSystem)-[:HAS_VIOLATION]->(:Violation)` — **11,934** deduplicated 2022–2026 health-based violations (`violationId`, `contaminantCode`, `measure`, `mcl`, `status`, `rtcDate`, `enfCode`, `hasSox`, `hasPublicNotice`, `isOpen`).
  - `(:WaterSystem)-[:HAS_TAP_SAMPLE]->(:TapSample)` — **15,478** latest 2020–2026 Lead (`PB90`) and Copper (`CU90`) tap lab samples.
  - `(:Violation)-[:FOR_CONTAMINANT]->(:Contaminant)-[:REDUCED_BY {works, note}]->(:FilterStandard)` — **36** observed contaminants linked to **6** official NSF/ANSI filter standards (`115` effectiveness edges).
  - `(:WaterSystem)-[:HAS_CLEANUP_UPDATE]->(:CleanupUpdate)` — bitemporal audit log appended transactionally by `waterchain sync --pwsid <ID>` from EPA's live keyless Envirofacts API.
- **Relate v1.5.0 Indexes:** Explicit `RANGE` indexes `ws_id` (`NodeIndexSeek`, `Estimated Rows: 1`), `tile_key` (`NodeByLabelSeek` on `UNWIND $tileKeys`), `sa_id`, `ws_state`, `ws_primary_source`, `viol_status`, `contam_code`, plus `CREATE POINT INDEX ws_loc` and `CREATE FULLTEXT INDEX ws_search` & `contam_search`.

---

## Setup and run

### 0. Zero-Clone 1-Command Judge Check (`relate --load`)
Query the committed 50-state graph straight into `:memory:` with zero clone or setup:
```bash
relate query --load https://raw.githubusercontent.com/AhmedOsamaAli/waterchain/main/data/waterchain_us.rl --mode table \
  "MATCH (w:WaterSystem)-[:HAS_VIOLATION]->(v:Violation) WHERE w.pop = 0
   WITH w, count(DISTINCT v) AS viols
   MATCH p = (w)-[r:SUPPLIES*1..5]->(d:WaterSystem)
   WHERE all(x IN r WHERE x.isMutualAid = false) AND all(n IN tail(nodes(p)) WHERE n.primarySource IN ['SWP','GWP','GUP'])
   WITH w, viols, collect(DISTINCT d) AS downs
   RETURN w.id, w.name, w.state, viols, size(downs) AS towns, reduce(s=0, x IN downs | s + x.pop) AS realResidents
   ORDER BY realResidents DESC LIMIT 10"
```

### 1. Zero-Install Browser App (`@relate/relate-wasm` + MapLibre GL)
```bash
cd web
npm install
npm run dev
# Opens local browser app running real Relate WASM in a Dedicated Web Worker (zero backend, zero API keys)
```

### 2. Python CLI (`waterchain`), Witness Proof Export, Evidence Reports & Live EPA Sync
```bash
# Installs WaterChain CLI + fast in-process Relate v1.5.0 Python engine (`relate-db`) + MCP & pytest
pip install -e ".[dev,mcp,fast]"
# (Optional: install the standalone Relate v1.5.0 CLI binary on PATH for native `relate serve --mcp stdio` & WASM parity tests)

# Trace any US ZIP, town, state, school, or PWSID (read-only)
waterchain trace 78640
waterchain trace "North Carolina"
waterchain trace CA3410010 --mode toon

# Nationwide EPA pop=0 blind-spot audit
waterchain blindspots --limit 10

# Single-point-of-failure outage cascade & geospatial POINT INDEX hazard box
waterchain outage MI0002838
waterchain hazard-box 42.25 -83.15 42.42 -82.90

# Export standalone minimal proof-subgraph .rl file (~30 KB) & verifiable evidence report
waterchain witness TX1050002 --out kyle_proof.rl
waterchain report TX1050002 --out kyle_evidence.html

# Live keyless EPA Envirofacts check (dry-run or append bitemporal :CleanupUpdate to a writable clone)
waterchain sync --pwsid TX1050001 --dry-run
```

### 3. Read-Only MCP Server (Native Relate or Domain TOON Wrapper)
```bash
# Option A: Native Relate v1.5.0 MCP stdio server (strictly read-only)
relate serve --database data/waterchain_us.rl --read-only --mcp stdio

# Option B: WaterChain domain MCP server (4-tier verdicts + NSF filters + EPA links in TOON)
waterchain serve-mcp
```

### 4. Reproducible Verification, Parity & Benchmarks
```bash
# 1. Independent plain-Python BFS parity, EPA chemistry/PFAS, status-aware guidance, security, major-city/state search, CLI, privacy, & MCP tests (41/41)
pytest -v

# 2. Automated Native .rl <-> Browser @relate/relate-wasm & 84-case Python<->JS cross-parity (111/111, diffCount: 0)
node tests/test_wasm_native_parity.mjs

# 3. Locked 40-case deterministic graph eval, indexed SQLite vs Relate benchmark, & 3-Arm Scientific LLM Benchmark
python eval/run_eval.py
python eval/benchmark_sqlite_vs_relate.py
python eval/run_scientific_benchmark.py --provider copilot-cli --model claude-sonnet-5.5
```

---

## Verified Benchmark & Evaluation Results

### Leak-Free 3-Arm Cross-Family Scientific Benchmark (`eval/scientific_cases.json` → `eval/scientific_benchmark_results.json`, 900 Real LLM Evaluations)

*(Publication-grade 3-arm controlled study on **N = 60 seeded stratified random US EPA cases** across **25 US states** (`seed=2026`, 6 balanced strata × 10 cases, strictly origin-wholesaler deduplicated, uniform neutral prompts) across **5 diverse models from 4 major labs & 2 tiers** (`temperature=0`, `seed=42`). **Arm 1** supplies a fair single-PWSID flat EPA table allowing honest abstention; **Arm 2** supplies **raw Relate Cypher graph facts ONLY** with **ZERO pre-computed verdicts, chemistry labels, or temporal tags** (forcing the LLM to perform chemistry matching, false-`'Y'` detection, and date comparison itself); **Arm 3** supplies WaterChain's compact Domain MCP (`--mode toon`, **78.6% smaller than verbose JSON**). Strict pass requires all 4 programmatic dimensions simultaneously: Core Verdict + Chemistry/Temporal Nuance + NSF-42 Filter Accuracy + Zero Hallucinated IDs. Statistics follow Anthropic Miller 2024 `arXiv:2411.00640` with 95% Wilson CIs, Paired Δ ± SE, and exact two-sided McNemar p-values. Every single miss is disclosed in full in `eval/sci_*_transcripts.json`.)*

| Model (4 Labs · 2 Tiers) | Arm 1 · Flat EPA (95% CI) | Arm 2 · Raw Relate Graph — Zero Leakage (95% CI) | Arm 3 · Domain MCP TOON (95% CI) | Raw Graph Gain Δ (A1→A2) | Domain MCP Gain Δ (A2→A3) | Zero Hallucinated IDs (A2 / A3) |
|---|---:|---:|---:|---:|---:|---:|
| **`claude-sonnet-5.5`** (Anthropic Flagship) | 19/60 (31.7% `[21.3–44.2]`) | 52/60 (86.7% `[75.8–93.1]`) | **58/60 (96.7% `[88.6–99.1]`)** | `+55.0% ± 6.9%` (`p=2.1e-9`) | **`+10.0% ± 3.9%` (`p=0.031`)** | 100% / 100% |
| **`gemini-4-neon`** (Google Flagship) | 20/60 (33.3% `[22.7–45.9]`) | 59/60 (98.3% `[91.1–99.7]`) | **60/60 (100.0% `[94.0–100.0]`)** | `+65.0% ± 6.2%` (`p=3.6e-12`) | `+1.7% ± 1.7%` (`p=1.00`) | 100% / 100% |
| **`gpt-6.1-sol`** (OpenAI Flagship) | 14/60 (23.3% `[14.4–35.4]`) | **59/60 (98.3% `[91.1–99.7]`)** | 58/60 (96.7% `[88.6–99.1]`) | `+75.0% ± 5.6%` (`p=5.7e-14`) | `-1.7% ± 1.7%` (`p=1.00`) | 100% / 100% |
| **`grok-4.7`** (xAI Flagship) | 19/60 (31.7% `[21.3–44.2]`) | 58/60 (96.7% `[88.6–99.1]`) | **59/60 (98.3% `[91.1–99.7]`)** | `+65.0% ± 6.2%` (`p=3.6e-12`) | `+1.7% ± 1.7%` (`p=1.00`) | 100% / 100% |
| **`claude-haiku-5.5`** (Anthropic Fast Tier) | 20/60 (33.3% `[22.7–45.9]`) | 57/60 (95.0% `[86.3–98.3]`) | **60/60 (100.0% `[94.0–100.0]`)** | `+61.7% ± 6.3%` (`p=1.5e-11`) | `+5.0% ± 2.8%` (`p=0.25`) | 100% / 100% |
| **5-Model Mean (900 calls)** | **30.7%** | **95.0%** | **98.3%** | **`+64.3 pts`** | **`+3.3 pts` + 78.6% smaller** | **100.0% / 100.0%** |

**Three genuine scientific findings from the 3-arm study:**
1. **Connected Relate graph context drives the overwhelming gain (`+55.0` to `+75.0` pts, `p <= 2.1e-9` across all 5 models)** even with **zero pre-computed verdicts or tags** in Arm 2 — while Arm 1 succeeds cleanly on flat-solvable direct violations (`10/10`) and major self-supplied cities, proving Arm 1 is fair (and `gpt-6.1-sol`'s lower Arm 1 score reflects honest abstention on purchased-water clean towns rather than guessing).
2. **Encoding EPA treatment chemistry & temporal logic inside WaterChain's Domain MCP (Arm 2 → Arm 3) yields a statistically significant `+10.0%` (`p = 0.031`) gain on `claude-sonnet-5.5` and lifts fast-tier `claude-haiku-5.5` to `100.0%`** (outperforming raw-graph `claude-sonnet-5.5` by `+13.3 pts` while cutting payload size **78.6% vs verbose JSON** and **30.8% vs raw graph JSON**).
3. **All remaining misses openly disclosed (`5/300` in Arm 3):** On `HID-06` (`AL0000283`, where an upstream `'P'` pipe feeds two zero-plant downstream utilities), all 5 models initially tripped on Arm 2, with `gemini-4-neon` and `claude-haiku-5.5` recovering on Arm 3; on `HID-10` (`PA5260020`, non-targeted downstream chemistry), `claude-sonnet-5.5`, `grok-4.7`, and `claude-haiku-5.5` were fooled on Arm 2 and all 3 recovered on Arm 3.

### 40-Case Deterministic Graph vs Flat-Lookup Verification (`eval/cases.json` → `eval/results.json`)

*(Strict deterministic verification checking exact `verdict.tier`, `verdict.subStatus`, `hasLocalWells`, `minHops`, surviving-reachability SPOF counts, and uncapped geospatial `outsideSpofCount`/`outsideSpofPop`, updated for EPA `sdwis.treatment` chemistry.)*

| Category | Cases | Flat 0-Hop EPA | Naive 1-Hop Seller | WaterChain Relate Cypher |
|---|---:|---:|---:|---:|
| Multi-hop hidden positives (incl. false-`'Y'` & non-targeted chemistry catches) | 19 | 0 / 19 | 4 / 19 | **19 / 19** |
| Clean / chemistry-verified `TARGETED_TREATMENT` negatives | 11 | 5 / 11 | 5 / 11 | **11 / 11** |
| `UNKNOWN` & own-source supplemental traps | 5 | 0 / 5 | 5 / 5 | **5 / 5** |
| `pop=0` SPOF outages (surviving reachability) & uncapped geo box | 5 | 0 / 5 | 0 / 5 | **5 / 5** |
| **Total** | **40** | **5 / 40 (12.5%)** | **14 / 40 (35.0%)** | **40 / 40 (100%)** |

### Fair Warm In-Process `relate-db` v1.5.0 PyO3 vs 6-Index SQLite Recursive CTE (`eval/benchmark_sqlite_vs_relate.json`)

*(Both engines run warm in-process against the exact same 18,593 systems, 15,129 pipes, and 11,934 violations with full normalized result-set parity verified on 4/4 workloads.)*

| Workload | Full Result-Set Parity | SQLite Median (6 B-tree indexes) | Relate Engine / Warm Wall | Query Lines (SQL vs Cypher) | Observed Relate `EXPLAIN` Notes |
|---|---:|---:|---:|---:|---|
| `01_trace_kyle_tx` | Exact match (3) | 0.53 ms | **2.61 ms** / 5.30 ms | 18 vs 41 | **`NodeIndexSeek` (`RANGE INDEX target:WaterSystem(id)`, est. 1)** + node-simple `Optional(Expand) Walker` |
| `02_blindspots_pop0_nationwide` | Exact match (25) | 9.18 ms | 103.55 ms / 106.25 ms | 29 vs 26 | `Expand FrontierNfa` + `EagerAggregation` |
| `03_outage_spof_glwa` (true surviving reachability + real backups) | Exact match (115) | 11.88 ms | **18.09 ms** / 28.53 ms | **48 vs 36** | **`NodeIndexSeek` (`RANGE INDEX hub:WaterSystem(id)`, est. 1)** + `Expand FrontierNfa` + `Optional(Expand) Walker` |
| `04_geospatial_hazard_box` (uncapped Detroit box) | Exact match (100 top / 116 total) | 48.77 ms | **20.01 ms** / **24.85 ms** (**2.0× faster**) | 51 vs 58 | `POINT INDEX ws_loc` is `ONLINE`; Relate v1.5.0 plans `point.withinBBox` via parallel `NodeByLabelScan (MorselPipeline)` — still 2.0× faster than 6-index SQLite |
| `09_offline_spatial_tile_lookup` (NYC / SF / Boston / Kyle / Buffalo / Chandler) | Exact match (8 unique) | — | **2–8 ms** (offline!) | — / 40 | **`NodeByLabelSeek` (`RANGE INDEX t:SpatialTile(key)`)** + per-`WaterSystem` deduplication before `LIMIT 8` — zero external APIs! |

### Parity, Correctness & Honesty Gates
- **Pytest Core-Promise & Nationwide BFS Suite (`pytest -v`):** **41 / 41 passing** — `0` mismatches nationwide vs plain-Python BFS across all dependent US systems & 4 major hubs (`MI0002838` proving **Flint**, **Hurley Medical Center**, and **McLaren Flint Hospital** stay covered by Genesee/Karegnondi & **Superior Township** by Ann Arbor; `CA1910087`, `IL0316000`, `TX1010013`), plus dedicated tests for multi-contaminant EPA `sdwis.treatment` chemistry (`MD0130002` false-`'Y'`, `NY2212214` UV/Cl vs HAA5, `090400049` multi-contaminant OPEN LCR + Microbial catch, `TX0840003` Galveston Polyphosphate, `SC0820002` zero-TP `'U'`), comment/literal-safe read-only Cypher validation, Envirofacts HTTP hardening & live sync parsing, manifest-vs-doc drift gate, 3-cycle node-simple paths (`NJ1431001`, `TX1010013`, `TX1012941`), verdict-vs-`primaryChainIndex` parity (`IL1650250`, `MO2010780`, `IA0800601`), `max()` temporal tap-sample checks, zero-downstream hazard boxes (Chandler AZ), NYC/SF/Boston offline `SpatialTile` lookup, `0` cross-state mailing teleports, zero-orphan witness pruning, and HTML XSS escaping.
- **Native `.rl` ↔ Production Browser WASM Engine & Cross-Language Parity (`tests/test_wasm_native_parity.mjs`):** **111 / 111 exact match (`diffCount: 0`)** running the actual production `web/src/workers/relateEngine.mjs` (including all **342 `(:TreatmentProcess)` nodes & 33,746 `[:HAS_TREATMENT_PROCESS]` edges**), plus a full **84 / 84 Python `trace_system()` ↔ Browser JS `runTraceQuery()` cross-parity check** across `eval/cases.json` + `eval/scientific_cases.json` (`verdict.tier`, `verdict.subStatus`, `treatmentReason`, `primaryChainIndex`, `tapSamples[].temporalStatus`, and sorted `violationId`s).
- **Transactional Deletion-Minimal Proof Subgraph (`waterchain/witness.py`):** Uses Relate `BEGIN/DELETE/ROLLBACK` transactions to prune non-essential edges and orphaned nodes, certifying `"Verified deletion-minimal: 2 of 2 supply edges are required to preserve verdict"` (with full verdict reproduction checked via plain `--read-only` CLI, and honest `verifiedDeletionMinimal: False` if `relate-db` is absent).
- **Domain MCP Stdio Protocol & TOON Token Savings (`tests/test_mcp_server.py`):** Real JSON-RPC `initialize` / `tools/list` / `tools/call` across all domain tools achieving **78.6% average TOON reduction vs JSON** + native `relate serve --read-only --mcp stdio`.
- **Read-only SHA-256 immutability & Zero personal employee PII:** Verified automatically in `tests/test_cli_and_report.py`.

### Measured Limitations & Scientific Honesty
1. **Offline Service Zones (Not Parcel GPS):** `10,451` EPA served cities/ZIPs/counties are sized via 2024 US Census `ALAND_SQMI` radii inside Relate `SpatialTile` nodes (with San Francisco's offshore Farallon centroid normalized from mainland `941xx` ZCTAs) — approximate city/ZIP zones, not parcel-level utility polygons.
2. **Historical Tap Samples:** `1,109` LCR `PB90`/`CU90` tap samples pre-date the latest relevant violation (`max()` violation start date); WaterChain explicitly badges them **`PRE-DATES VIOLATION (historical)`** rather than implying post-violation clearance.
3. **Permanent Wholesale Connectivity vs Hydraulics:** Plant shutdowns and disaster-area simulations model **EPA permanent wholesale links only** — physical pipe diameter, pumping capacity, pressure zones, and local well yield are not modeled (local groundwater wells are disclosed explicitly as partial fallback caveats).
4. **Schematic Routes:** Map pipe curves visualize verified EPA wholesale links between town centroids, not buried municipal pipe GPS.
5. **Treatment Process Presence vs Operating Dosage:** EPA's `sdwis.treatment` registry confirms *which* chemical processes are registered at each downstream treatment plant (cutting `UNKNOWN` from **535 → 10**, `98.1%`, catching `54` false-`'Y'` + `274` non-targeted systems across all upstream contaminant classes), but does not report live operating dosage or filter-media exhaustion; WaterChain states this explicitly in caveats.

---

## Where the data lives

- `data/waterchain_us.rl` — Committed single-file Relate v1.5.0 database (**15.70 MiB / `16.47 MB`**, **`95,531` nodes**, **`163,415` relationships**, SHA-256 recorded in `data/manifest.json`). Always opened `--read-only` for reads.
- `data/epa_sdwis_treatments.json` — Cached official US EPA `sdwis.treatment` chemical process registry (`6,789` buyer utilities, `342` unique EPA processes / `33,746` process links, SHA-256 recorded in `docs/SOURCES.md`).
- `data/epa_ucmr5_pfas.json` — Cached official US EPA July 2026 UCMR 5 national PFAS lab monitoring (`10,313` US utilities tested; `7,289` indexed, `1,431` exceeding EPA 2024 PFAS MCLs, SHA-256 recorded in `docs/SOURCES.md`).
- `web/public/data/catalog.json.gz` (`8.8 KiB`) + `web/public/data/states/*.json.gz` (58 per-state shards, median `60 KiB`) + `web/public/data/search-index.json.gz` (`460 KiB`) + `web/public/data/instant-snapshots.json.gz` (`41 KiB`) + `web/public/data/waterchain-wasm.json.gz` (**3.10 MiB / `3.25 MB`**) — Complete 50-state Browser WASM graph bundle (including 10,451 `ServiceArea`s, 7,136 `SpatialTile`s, 3,070 `EMERGENCY_BACKUP` interties, 342 `TreatmentProcess` nodes / 33,746 `HAS_TREATMENT_PROCESS` edges, 4,262 Sanitary Survey flags, and 7,289 UCMR 5 PFAS records), served via instant state-sharded catalog boot + on-demand Relate subgraph hydration + persistent read-only browser OPFS (`ADR-0145`/`ADR-0136`).
- `eval/scientific_cases.json` + `eval/scientific_benchmark_results.json` + `eval/sci_*_transcripts.json` + `web/public/data/scientific-benchmark.json` — Complete 5-model, 3-arm, N=60 stratified scientific benchmark (900 real LLM calls, Wilson CIs, McNemar p-values, and full verbatim transcripts).
- `importers/us_epa_sdwa.py` — End-to-end reproducible ETL streaming official public-domain EPA ECHO `SDWA_latest_downloads.zip` (`2026Q3`), `sdwis.treatment`, and 2024 US Census ZCTA/Place/County Gazetteers. See `importers/README.md` to plug in additional country adapters (`country: "US"` canonical schema).
- `docs/SOURCES.md` & `docs/ARCHITECTURE.md` — Full SHA-256 provenance, EPA table/column mappings, privacy policy, and scientific honesty rules.
- `.github/workflows/refresh-epa.yml` — Automated **daily** smart-check rebuild (skips when EPA `Last-Modified` is unchanged) + full BFS, state-shard & WASM parity gate against official EPA ECHO downloads.
