# WaterChain — US Drinking-Water Wholesale Supply-Chain Graph

**Built for the Relate by Neo4j Hackathon 2026** · 100% Public-Domain US EPA SDWA (`2026Q3`) + 2024 US Census Gazetteer · **$0 budget · Zero API keys required · Zero synthetic data**

---

## Mode

**Hybrid Embedded Graph Application & AI Agent Context Store** — running the **exact same 50-state US drinking-water graph** across four synchronized, zero-key surfaces:
1. **Zero-Install Browser App (`web/`):** `@relate/relate-wasm` inside a Dedicated Web Worker + MapLibre GL with selective real source-river highlighting, steel-cased hydraulic pipe animation, geospatial `point.withinBBox` hazard-box simulation, downloadable verified evidence dossiers, and an editable live Cypher 25 inspector.
2. **Embedded CLI (`waterchain`):** Cross-platform Python CLI querying committed `data/waterchain_us.rl` strictly with `--read-only` (`trace`, `blindspots`, `outage`, `hazard-box`, `witness`, `report`, `sync`, `serve-mcp`).
3. **Read-Only MCP Server + Agent Skill (`mcp_server/` + `skills/waterchain/SKILL.md`):** Native `relate serve --database data/waterchain_us.rl --read-only --mcp stdio` AND domain MCP wrapper emitting compact TOON (`--mode toon`) evidence with official EPA verification links.
4. **Zero-Clone Judge Query (`relate --load`):** Inspect the committed `.rl` graph directly from GitHub in one command without cloning.

---

## Why

Check **City of Kyle, Texas (`TX1050002`, 52,000 residents)** in flat US EPA tables and it shows **`0` direct health violations**. Check its direct wholesale seller (**GBRA IH-35 Transmission Main, `TX1050149`, EPA listed `pop = 0`**) and it ALSO shows **`0` violations**. Only by traversing **2 hops upstream** to **City of San Marcos (`TX1050001`)** do you uncover a **2025 TTHM Maximum Contaminant Level exceedance (`0.081 mg/L` vs `0.080 mg/L`)** with no downstream re-treatment recorded along the purchased-water chain.

Worse, regional wholesale authorities like **Great Lakes Water Authority (`MI0002838`)** report **`POPULATION_SERVED_COUNT = 0`** in EPA's flat table because they sell wholesale to towns rather than directly to households — hiding **115 dependent Michigan towns serving 3,512,219 real residents** (**111** single-point-of-failure systems serving **3,420,687** people with zero permanent backup wholesaler, while **4** systems — **Flint, MI**, **Hurley Medical Center**, **McLaren Flint Hospital**, and **Superior Township** — stay covered via independent real backup ties to Genesee County/Karegnondi and Ann Arbor).

WaterChain turns EPA's flat 4.1 GB CSV archive into a single **14.02 MB Relate v1.5.0 graph (`data/waterchain_us.rl`)** with a **100% offline graph-native `SpatialTile` index** (zero external runtime geocoding or ArcGIS calls!) and a **4-tier scientifically honest verdict engine** that **never cries wolf**:
- Separates **271 bidirectional mutual-aid cycles (`isMutualAid: true`)** and **2 strict EPA 3-cycles (`isMultiHopCycle: true`)** from true supply chains.
- Distinguishes **pure purchased-primary chains (`SWP`/`GWP`/`GUP`)** from **own-source supplemental interties** (e.g., City of Houston `TX1010013`).
- Surfaces **downstream re-treatment (`IS_SOURCE_TREATED_IND = 'Y'`, e.g., Fort Drum NY)**, **return-to-compliance enforcement (`SOX`, `CALCULATED_RTC_DATE`)**, **local groundwater well blends**, **latest downstream Lead/Copper tap samples (`PB90`/`CU90`)**, and **first-class `UNKNOWN`** when EPA's treatment flag is blank.
- Traverses a graph-native **EPA/NSF-ANSI filter matrix** telling residents both what works (`NSF-53`, `NSF-58 RO`, `NSF-55 Class A`) and what does **NOT** fix a contaminant (e.g., basic `NSF-42` taste pitchers or boiling lead/nitrate).

---

## What the graph models

- **95,189 nodes & 126,598 relationships** across all **50 US states & territories** (100% geocoded via 2024 US Census ZCTA/Place/County Gazetteers with physical-state bounding-box validation, `0` rejected rows on `relate import`, **zero personal employee PII**):
  - `(:WaterSystem)` — **18,593** utilities: **17,196** connected wholesale/buyer utilities + **1,397** major self-supplied US cities (`CWS`, `pop >= 10,000`, e.g., NYC, San Francisco, Buffalo NY, Chandler AZ) (`id`, `name`, `state`, `city`, `zip`, `pop`, `primarySource`, `isSchoolOrDaycare`, `hasLocalWells`, `localWellCount`, `tpCount`, `officePhone`, `country: "US"`, `intakeNames`, `loc: Point`).
  - `[:SUPPLIES]` — **15,129** active permanent wholesale pipes (`buyerTreated`, `sellerTreatment`, `facilityName`, `connCount`, `isMutualAid`, `isMultiHopCycle`).
  - `(:SpatialTile)-[:COVERS]->(:ServiceArea)<-[:SERVES_AREA]-(:WaterSystem)` — **7,136** indexed `0.25° × 0.25°` spatial tiles + **10,451** EPA served-city/ZIP/county service zones sized by real 2024 US Census `ALAND_SQMI` land-area radii (`20,692` `COVERS`, `19,762` `SERVES_AREA`), powering **100% offline click-anywhere lookup in 2–8 ms** via Relate `NodeByLabelSeek (RANGE INDEX t:SpatialTile(key))` with zero external APIs.
  - `(:WaterSource)-[:FEEDS_INTAKE]->(:WaterSystem)` — **10,978** real EPA river/lake/spring intakes (`IN`/`SP`/`IG`, e.g., `INTAKE 1 - LK DUNLAP`, `BLACK RIVER`, `LAKE HURON WTP INTAKE`, `FREEPORT INTAKE - RAW`) plus consolidated local well groups (`WL`).
  - `(:WaterSystem)-[:OPERATES]->(:TreatmentPlant)` — **20,577** active EPA treatment plant records (`TP`).
  - `(:WaterSystem)-[:HAS_VIOLATION]->(:Violation)` — **11,934** deduplicated 2022–2026 health-based violations (`violationId`, `contaminantCode`, `measure`, `mcl`, `status`, `rtcDate`, `enfCode`, `hasSox`, `hasPublicNotice`, `isOpen`).
  - `(:WaterSystem)-[:HAS_TAP_SAMPLE]->(:TapSample)` — **15,478** latest 2020–2026 Lead (`PB90`) and Copper (`CU90`) tap lab samples.
  - `(:Violation)-[:FOR_CONTAMINANT]->(:Contaminant)-[:REDUCED_BY {works, note}]->(:FilterStandard)` — **36** observed contaminants linked to **6** official NSF/ANSI filter standards (`114` effectiveness edges).
  - `(:WaterSystem)-[:HAS_CLEANUP_UPDATE]->(:CleanupUpdate)` — bitemporal audit log appended transactionally by `waterchain sync --pwsid <ID>` from EPA's live keyless Envirofacts API.
- **Relate v1.5.0 Indexes:** Explicit `RANGE` indexes `ws_id` (`NodeIndexSeek`, `Estimated Rows: 1`), `tile_key` (`NodeByLabelSeek` on `UNWIND $tileKeys`), `sa_id`, `ws_state`, `ws_primary_source`, `viol_status`, `contam_code`, plus `CREATE POINT INDEX ws_loc` and `CREATE FULLTEXT INDEX ws_search` & `contam_search`.

---

## Setup and run

### 0. Zero-Clone 1-Command Judge Check (`relate --load`)
Query the committed 50-state graph straight into `:memory:` with zero clone or setup (replace `<OWNER>/<REPO>` with the published GitHub repo URL):
```bash
relate query --load https://raw.githubusercontent.com/<OWNER>/<REPO>/main/data/waterchain_us.rl --mode table \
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
pip install -e ".[dev,mcp]"

# Trace any US ZIP, town, school, or PWSID (read-only)
waterchain trace 78640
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
# 1. Independent plain-Python BFS parity, 9 core-promise tests, CLI, privacy, & MCP tests (31/31)
pytest -v

# 2. Automated Native .rl <-> Browser @relate/relate-wasm & 35-case Python<->JS cross-parity (60/60, diffCount: 0)
node tests/test_wasm_native_parity.mjs

# 3. Locked 40-case deterministic graph eval, indexed SQLite vs Relate benchmark, & Cross-Family LLM A/B study
python eval/run_eval.py
python eval/benchmark_sqlite_vs_relate.py
python eval/run_ai_ab.py --provider ollama --model qwen2.5:7b   # or --provider copilot-cli --model claude-sonnet-5.5
```

---

## Verified Benchmark & Evaluation Results

### Cross-Family Real-LLM A/B Study (`eval/run_ai_ab.py` → `eval/ai_ab_results.json`, 240 Real Frontier LLM Calls)

*(Genuine controlled A/B experiment across **3 frontier models from 2 families** (`claude-sonnet-5.5`, `gemini-4-neon`, `gemini-4-carbon`), `temperature=0`, `seed=42`, evaluated on all 40 locked real US EPA cases in `eval/cases.json`. Arm A receives a standard single-PWSID flat EPA lookup; Arm B gives the EXACT same model WaterChain's read-only Relate MCP `--mode toon` output. Full verbatim transcripts committed in `eval/ai_ab_*_transcripts.json`.)*

| Frontier Model | Arm A: Normal AI (Flat EPA) | Arm B: Same AI + WaterChain Relate MCP (TOON) | Hidden Multi-Hop Positives Confidently Wrong (A → B) | UNKNOWN Traps Wrong (A → B) | False Alarms on Negatives (A → B) | TOON vs JSON Payload Savings |
|---|---:|---:|---:|---:|---:|---:|
| **`claude-sonnet-5.5`** (Anthropic) | 6 / 40 (15.0%) | **40 / 40 (100.0%)** | **15/15 (100%) → 0/15 (0%)** | **5/6 (83.3%) → 0/6 (0%)** | 0/10 → 0/10 | **78.3% smaller** (`2.87 KB` vs `13.20 KB`) |
| **`gemini-4-neon`** (Google) | 5 / 40 (12.5%) | **40 / 40 (100.0%)** | **15/15 (100%) → 0/15 (0%)** | **6/6 (100%) → 0/6 (0%)** | 0/10 → 0/10 | **78.3% smaller** (`2.87 KB` vs `13.20 KB`) |
| **`gemini-4-carbon`** (Google) | 5 / 40 (12.5%) | **40 / 40 (100.0%)** | **15/15 (100%) → 0/15 (0%)** | **6/6 (100%) → 0/6 (0%)** | 0/10 → 0/10 | **78.3% smaller** (`2.87 KB` vs `13.20 KB`) |

**Key takeaway:** Even frontier models are **100% confidently wrong (`45/45`)** on hidden multi-hop drinking-water violations when limited to flat EPA lookups — and miss 100% of `pop=0` wholesale outages (`0/12`) and geospatial spill cascades (`0/3`). Supplying Relate's compact TOON graph context raises **all 3 models to `120/120 (100.0%)`** with `0` false alarms and `78.3%` smaller payloads than verbose JSON.

### 40-Case Deterministic Graph vs Flat-Lookup Verification (`eval/cases.json` → `eval/results.json`)

*(Strict deterministic verification checking exact `verdict.tier`, `verdict.subStatus`, `hasLocalWells`, `minHops`, surviving-reachability SPOF counts, and uncapped geospatial `outsideSpofCount`/`outsideSpofPop`.)*

| Category | Cases | Flat 0-Hop EPA | Naive 1-Hop Seller | WaterChain Relate Cypher |
|---|---:|---:|---:|---:|
| Multi-hop hidden positives (2–5 hops, 0 direct viols) | 15 | 0 / 15 | 1 / 15 | **15 / 15** |
| Clean / re-treated context-only negatives | 10 | 5 / 10 | 9 / 10 | **10 / 10** |
| `UNKNOWN` (incl. mixed `['N','U']`) & supplemental traps | 10 | 0 / 10 | 10 / 10 | **10 / 10** |
| `pop=0` SPOF outages (surviving reachability) & uncapped geo box | 5 | 0 / 5 | 0 / 5 | **5 / 5** |
| **Total** | **40** | **5 / 40 (12.5%)** | **20 / 40 (50.0%)** | **40 / 40 (100%)** |

### Fair Warm In-Process `relate-db` v1.5.0 PyO3 vs 6-Index SQLite Recursive CTE (`eval/benchmark_sqlite_vs_relate.json`)

*(Both engines run warm in-process against the exact same 18,593 systems, 15,129 pipes, and 11,934 violations with full normalized result-set parity verified on 4/4 workloads.)*

| Workload | Full Result-Set Parity | SQLite Median (6 B-tree indexes) | Relate Engine / Warm Wall | Query Lines (SQL vs Cypher) | Observed Relate `EXPLAIN` Notes |
|---|---:|---:|---:|---:|---|
| `01_trace_kyle_tx` | Exact match (3) | 0.20 ms | **1.45 ms** / 3.08 ms | 18 vs 41 | **`NodeIndexSeek` (`RANGE INDEX target:WaterSystem(id)`, est. 1)** + node-simple `Optional(Expand) Walker` |
| `02_blindspots_pop0_nationwide` | Exact match (25) | 3.14 ms | 47.81 ms / 49.39 ms | 29 vs 26 | `Expand FrontierNfa` + `EagerAggregation` |
| `03_outage_spof_glwa` (true surviving reachability + real backups) | Exact match (115) | 4.95 ms | **9.88 ms** / 12.60 ms | **48 vs 36** | **`NodeIndexSeek` (`RANGE INDEX hub:WaterSystem(id)`, est. 1)** + `Expand FrontierNfa` + `Optional(Expand) Walker` |
| `04_geospatial_hazard_box` (uncapped Detroit box) | Exact match (100 top / 116 total) | 34.19 ms | **11.62 ms** / **15.39 ms** (**2.9× faster**) | 51 vs 58 | `POINT INDEX ws_loc` is `ONLINE`; Relate v1.5.0 plans `point.withinBBox` via parallel `NodeByLabelScan (MorselPipeline)` — still 2.9× faster than 6-index SQLite |
| `09_offline_spatial_tile_lookup` (NYC / SF / Boston / Kyle / Buffalo / Chandler) | Exact match (8 unique) | — | **2–8 ms** (offline!) | — / 40 | **`NodeByLabelSeek` (`RANGE INDEX t:SpatialTile(key)`)** + per-`WaterSystem` deduplication before `LIMIT 8` — zero external APIs! |

### Parity, Correctness & Honesty Gates
- **Pytest Core-Promise & Nationwide BFS Suite (`pytest -v`):** **31 / 31 passing** — `0` mismatches nationwide vs plain-Python BFS across all dependent US systems & 4 major hubs (`MI0002838` proving **Flint**, **Hurley Medical Center**, and **McLaren Flint Hospital** stay covered by Genesee/Karegnondi & **Superior Township** by Ann Arbor; `CA1910087`, `IL0316000`, `TX1010013`), plus dedicated tests for Envirofacts live sync parsing, 3-cycle node-simple paths (`NJ1431001`, `TX1010013`, `TX1012941`), verdict-vs-`primaryChainIndex` parity (`IL1650250`, `MO2010780`, `IA0800601`), `max()` temporal tap-sample checks, zero-downstream hazard boxes (Chandler AZ), NYC/SF/Boston offline `SpatialTile` lookup, `0` cross-state mailing teleports, zero-orphan witness pruning, and HTML XSS escaping.
- **Native `.rl` ↔ Production Browser WASM Engine & Cross-Language Parity (`tests/test_wasm_native_parity.mjs`):** **60 / 60 exact match (`diffCount: 0`)** running the actual production `web/src/workers/relateEngine.mjs`, including a full **35 / 35 Python `trace_system()` ↔ Browser JS `runTraceQuery()` cross-parity check** across `verdict.tier`, `verdict.subStatus`, `primaryChainIndex`, `tapSamples[].temporalStatus`, and sorted `violationId`s.
- **Transactional Deletion-Minimal Proof Subgraph (`waterchain/witness.py`):** Uses Relate `BEGIN/DELETE/ROLLBACK` transactions to prune non-essential edges and orphaned nodes, certifying `"Verified deletion-minimal: 2 of 2 supply edges are required to preserve verdict"` (with full verdict reproduction checked via plain `--read-only` CLI, and honest `verifiedDeletionMinimal: False` if `relate-db` is absent).
- **Domain MCP Stdio Protocol & TOON Token Savings (`tests/test_mcp_server.py`):** Real JSON-RPC `initialize` / `tools/list` / `tools/call` across all domain tools achieving **78.3% average TOON reduction vs JSON** + native `relate serve --read-only --mcp stdio`.
- **Read-only SHA-256 immutability & Zero personal employee PII:** Verified automatically in `tests/test_cli_and_report.py`.

### Measured Limitations & Scientific Honesty
1. **Offline Service Zones (Not Parcel GPS):** `10,451` EPA served cities/ZIPs/counties are sized via 2024 US Census `ALAND_SQMI` radii inside Relate `SpatialTile` nodes (with San Francisco's offshore Farallon centroid normalized from mainland `941xx` ZCTAs) — approximate city/ZIP zones, not parcel-level utility polygons.
2. **Historical Tap Samples:** `1,109` LCR `PB90`/`CU90` tap samples pre-date the latest relevant violation (`max()` violation start date); WaterChain explicitly badges them **`PRE-DATES VIOLATION (historical)`** rather than implying post-violation clearance.
3. **Permanent Wholesale Connectivity vs Hydraulics:** Plant shutdowns and disaster-area simulations model **EPA permanent wholesale links only** — physical pipe diameter, pumping capacity, pressure zones, and local well yield are not modeled (local groundwater wells are disclosed explicitly as partial fallback caveats).
4. **Schematic Routes:** Map pipe curves visualize verified EPA wholesale links between town centroids, not buried municipal pipe GPS.
5. **Treatment Target Honesty:** Downstream `IS_SOURCE_TREATED_IND = 'Y'` is reported as *"Downstream treatment recorded in EPA — verify whether treatment targets this specific contaminant"*, never blanket "safe", and mixed `['N','U']` chains preserve `UNKNOWN` uncertainty.

---

## Where the data lives

- `data/waterchain_us.rl` — Committed single-file Relate v1.5.0 database (14.02 MB, `95,189` nodes, `126,598` relationships, SHA-256 recorded in `data/manifest.json`). Always opened `--read-only` for reads.
- `web/public/data/waterchain-fast.json` (1.05 MB) + `web/public/data/waterchain-wasm.json.gz` (2.66 MB) — Browser WASM Stage-1 instant seed + full 50-state hydration bundle (including 10,451 `ServiceArea`s and 7,136 `SpatialTile`s).
- `eval/ai_ab_results.json` + `eval/ai_ab_*_transcripts.json` + `web/public/data/ai-ab-study.json` — Complete 3-model (240-call) cross-family LLM A/B study artifacts & verbatim transcripts.
- `importers/us_epa_sdwa.py` — End-to-end reproducible ETL streaming official public-domain EPA ECHO `SDWA_latest_downloads.zip` (`2026Q3`) + 2024 US Census ZCTA/Place/County Gazetteers. See `importers/README.md` to plug in additional country adapters (`country: "US"` canonical schema).
- `docs/SOURCES.md` & `docs/ARCHITECTURE.md` — Full SHA-256 provenance, EPA table/column mappings, privacy policy, and scientific honesty rules.
- `.github/workflows/refresh-epa.yml` — Automated weekly rebuild + BFS & WASM parity gate against official EPA ECHO downloads.
