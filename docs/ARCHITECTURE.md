# WaterChain Architecture & Scientific Honesty Specification

## 1. Graph Data Model (`data/waterchain_us.rl`)

```mermaid
graph LR
  WSrc["(:WaterSource)<br/>IN / SP / IG / WL<br/>10,978 nodes"] -->|FEEDS_INTAKE| Orig["(:WaterSystem)<br/>Origin / Self-Supplied<br/>loc: Point"]
  Orig -->|OPERATES| TP["(:TreatmentPlant)<br/>20,577 nodes"]
  Tap -->|HAS_TREATMENT_PROCESS| TProc["(:TreatmentProcess)<br/>EPA sdwis.treatment<br/>276 nodes · 11,812 edges"]
  Orig -->|"SUPPLIES<br/>buyerTreated, sellerTreatment,<br/>isMutualAid, isMultiHopCycle"| Relay["(:WaterSystem)<br/>Middleman Relay (pop=0)"]
  Relay -->|"SUPPLIES (1..5 hops)"| Tap["(:WaterSystem)<br/>Local Tap Utility<br/>18,593 nodes total<br/>(17,196 wholesale + 1,397 self-supplied)"]
  Orig -->|HAS_VIOLATION| Viol["(:Violation)<br/>2022–2026 Health-Based<br/>11,934 nodes"]
  Viol -->|FOR_CONTAMINANT| Cont["(:Contaminant)<br/>36 nodes"]
  Cont -->|"REDUCED_BY<br/>works: true / false"| Filt["(:FilterStandard)<br/>NSF 53 / 58 / 55A / 42<br/>6 nodes"]
  Tap -->|HAS_TAP_SAMPLE| Lab["(:TapSample)<br/>PB90 / CU90<br/>15,478 nodes"]
  Tile["(:SpatialTile)<br/>0.25° Grid · RANGE INDEX<br/>7,136 nodes"] -->|COVERS| SA["(:ServiceArea)<br/>EPA City/ZIP/County + Census Radius<br/>10,451 nodes"]
  Tap -->|SERVES_AREA| SA
  Tap -.->|"HAS_CLEANUP_UPDATE<br/>(waterchain sync)"| CU["(:CleanupUpdate)<br/>Bitemporal live feed"]
```

### Relate v1.5.0 Indexes & 100% Offline Spatial-Tile Architecture
- **100% Offline Graph-Native Spatial-Tile Index (`queries/09_offline_spatial_tile_lookup.cypher`):**
  - Instead of calling an external ArcGIS API on map click, WaterChain pre-indexes every EPA `SDWA_GEOGRAPHIC_AREAS.csv` served city, ZIP, and consolidated county (`10,451` `(:ServiceArea)` nodes — including NYC's 5 boroughs `NY7003493` and San Francisco's mainland `941xx` ZCTA centroid `CA3810011`) with realistic US Census `ALAND_SQMI` land-area radii (`clamp(sqrt(ALAND_SQMI / pi) * 1.60934, 2.0, 28.0)` km) and maps each served zone onto a `0.25° × 0.25°` graph grid (`7,136` `(:SpatialTile)` nodes connected via `20,692` `[:COVERS]` and `19,762` `[:SERVES_AREA]` edges), alongside **1,397 major self-supplied US cities (`CWS`, `pop >= 10,000`)**.
  - Physical state validation (`PRIMACY_AGENCY_CODE` / `PWSID[:2]` + per-state Census bounding boxes) eliminates all out-of-state corporate-mailing teleports (`0` state mismatches across all 18,593 utilities), and per-`WaterSystem` deduplication before `LIMIT 8` guarantees 8 distinct utility candidates on dense metro clicks (e.g., Boston, NYC, San Francisco).
  - **Relate v1.5.0 Planner Finding:** Auto-generated `import_*` RANGE indexes from `relate import` are not selected by the v1.5.0 Cypher planner (`EXPLAIN` emits `MissingIndex` and falls back to `NodeByLabelScan`). Explicitly dropping `import_WaterSystem_id`, `import_SpatialTile_key`, and `import_ServiceArea_id` and recreating `ws_id`, `tile_key`, and `sa_id` unlocks true **`NodeIndexSeek`** (`Estimated Rows: 1`) on `WaterSystem(id)` and **`NodeByLabelSeek (RANGE INDEX t:SpatialTile(key))`** on `UNWIND $tileKeys AS tk MATCH (t:SpatialTile {key: tk})` — delivering **2–8 ms** offline click-anywhere lookups with zero external network calls!
- **Geospatial Point Index:** `CREATE POINT INDEX ws_loc FOR (w:WaterSystem) ON (w.loc)` — backs `point.withinBBox(...)` regional drought/spill hazard cascades.
- **Full-Text Search Indexes:** `CREATE FULLTEXT INDEX ws_search FOR (w:WaterSystem) ON EACH [w.name, w.city, w.zip, w.servedCities, w.servedZips, w.id]` and `contam_search`.
- **Range Indexes:** `ws_id`, `tile_key`, `sa_id`, `ws_state`, `ws_primary_source`, `viol_status`, `contam_code`.

## 2. Scientific Honesty & EPA Treatment-Chemistry Rules (Zero Fear-Mongering, Zero False Reassurance)

WaterChain NEVER claims tap water is "unsafe" solely because an upstream wholesaler had a violation — AND NEVER blindly trusts EPA's `IS_SOURCE_TREATED_IND = 'Y'` flag without checking real downstream EPA treatment plants and chemical processes (`sdwis.treatment`). Every trace computes a deterministic **4-Tier Chemistry-Verified Verdict**:

| Tier | Trigger Condition | Why It Matters |
|---|---|---|
| `DIRECT_VIOLATION` (`OPEN` / `RESOLVED`) | Local utility itself has >=1 2022–2026 health-based EPA violation | Local compliance record directly reflects the serving utility. |
| `UPSTREAM_UNTREATED` (`OPEN` / `RESOLVED`) | 0 direct violations + pure purchased-primary chain (`all(n IN tail(nodes(p)) WHERE n.primarySource IN ['SWP','GWP','GUP'])`) + upstream violation + **either** (a) explicit untreated pipe (`N`), (b) **false `'Y'` (`SELLER_TREATED_FLAG_NO_LOCAL_TP`, 64 US systems)** where downstream `tpCount = 0`, (c) **non-targeted downstream chemistry (`NON_TARGETED_TREATMENT_ONLY` / `BLANK_FLAG_NON_TARGETED_TP`, 224 US systems)** such as Fort Drum NY running UV/Fluoride/Chlorination against upstream HAA5, or (d) blank `'U'` flag with `tpCount = 0` (`BLANK_FLAG_ZERO_LOCAL_TP`, 258 US systems) | Catches real multi-hop blind spots **and** eliminates 64 false-`'Y'` and 153 non-targeted-treatment false reassurances while splitting **still-open** vs **resolved (`SOX` / `CALCULATED_RTC_DATE`)** violations. |
| `UPSTREAM_RETREATED_OR_SUPPLEMENTAL` (`TARGETED_TREATMENT` / `SUPPLEMENTAL`) | Upstream violation exists, **and either** (a) downstream EPA `sdwis.treatment` processes chemically target that contaminant class (623 US systems — e.g., Galveston TX Polyphosphate Inhibitor for LCR, Carbon/RO/DBP Control for HAA5/TTHM, Disinfection/UV for Microbial) **or** (b) target produces its own primary water (`SW`/`GW`/`GU`) and only uses a supplemental intertie (e.g., Houston TX) | Eliminates false alarms on genuinely re-treated utilities and own-source supplemental interties without ever overstating what a non-targeted process can remove. |
| `UNKNOWN` (`PARTIAL_PIPE_TREATMENT` / `UPSTREAM_TREATMENT_UNKNOWN`) | Only **23 US utilities nationwide** (down **95.7%** from 535!): either mixed treated + untreated parallel pipes between the same seller & buyer (`P`, 19 utilities) or a blank `'U'` flag with `tpCount > 0` whose EPA process registry returned 0 records (4 utilities) | Genuine epistemic honesty reserved strictly for true EPA reporting ambiguity — never laziness. |
| `NO_RECORDED_VIOLATION` (`CLEAN_WINDOW`) | No direct or permanent upstream 2022–2026 health-based violation | Clean 2022–2026 compliance window across the entire traced chain. |

### Cycle & Blending Discipline
- **271 Bidirectional Mutual-Aid Pairs (542 edges):** Tagged `isMutualAid = true` and excluded from normal forward/upstream flow traces so emergency two-way interconnects never create false loops.
- **2 Multi-Hop Cycle Anomalies (6 edges):** Detected automatically via iterative Tarjan SCC (`TX1010013` Houston regional 3-cycle and `NJ1431001` Morris County NJ 3-cycle) and flagged `isMultiHopCycle = true`.
- **Local Groundwater Blending:** Purchased-water utilities that also operate active local wells (e.g., City of Kyle, TX with 5 local wells) display `hasLocalWells: true` and exact `localWellCount` prominently as a caveat.

## 3. Dual-Surface Parity Architecture (Native `.rl` ↔ Browser WASM)

- **Native CLI & Read-Only MCP (`data/waterchain_us.rl`):** Single 15.57 MB Relate v1.5.0 file (`95,520` nodes, `158,617` relationships including `331` `(:TreatmentProcess)` nodes, `28,949` `[:HAS_TREATMENT_PROCESS]` edges across `6,789` buyer utilities, `3,070` `[:EMERGENCY_BACKUP]` official EPA emergency/seasonal interties, `4,262` Sanitary Survey Significant Deficiency flags, and `7,289` EPA July 2026 UCMR 5 PFAS records), always opened with `--read-only` for reads (SHA-256 immutability verified by automated pytest).
- **Zero-Install Browser App (`web/`):** Runs `@relate/relate-wasm` inside a **Dedicated Web Worker**:
  - **Stage 1 (<300 ms):** Instant hydration of `waterchain-fast.json` (1.35 MB real EPA seed subgraph covering 828 systems, all featured cases, NYC, SFPUC, Miami-Dade PFAS, College Park & Fort Campbell PFAS blindspots, Detroit/GLWA's 115-town cascade, Galveston TX, Fort Drum NY, Howard County MD, Buffalo NY, Chandler AZ, top `pop=0` hubs, `ServiceArea`s, `SpatialTile`s, `EMERGENCY_BACKUP` interties, and `sdwis.treatment` chemical processes).
  - **Stage 2 (background):** Non-blocking chunked hydration of `waterchain-wasm.json.gz` (2.97 MB gzipped, all 18,593 US systems, 15,129 permanent + 3,070 emergency pipes, 11,934 violations, 10,978 intakes, 15,478 tap samples, 10,451 `ServiceArea`s, 7,136 `SpatialTile`s, 28,949 EPA treatment processes, 4,262 inspection findings, and 7,289 UCMR 5 PFAS records), atomically swapping the active `RelateDb` handle on completion.
- **Automated Parity Gate (`tests/test_wasm_native_parity.mjs`):** Runs **111** canonical Cypher, production `relateEngine.mjs`, AND full **84-case Python `trace_system()` ↔ Browser JS `runTraceQuery()` cross-parity** checks (covering both `eval/cases.json` and `eval/scientific_cases.json`, including `treatmentReason`) across both native `.rl` and full 50-state `@relate/relate-wasm`, enforcing **`diffCount === 0`**.
