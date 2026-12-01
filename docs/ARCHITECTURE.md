# WaterChain Architecture & Scientific Honesty Specification

## 1. Graph Data Model (`data/waterchain_us.rl`)

```mermaid
graph LR
  WSrc["(:WaterSource)<br/>IN / SP / IG / WL<br/>10,978 nodes"] -->|FEEDS_INTAKE| Orig["(:WaterSystem)<br/>Origin / Self-Supplied<br/>loc: Point"]
  Orig -->|OPERATES| TP["(:TreatmentPlant)<br/>20,577 nodes"]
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

## 2. Scientific Honesty Rules (Zero Fear-Mongering)

WaterChain NEVER claims tap water is "unsafe" solely because an upstream wholesaler had a violation. Every trace computes a deterministic **4-Tier Verdict**:

| Tier | Trigger Condition | Why It Matters |
|---|---|---|
| `DIRECT_VIOLATION` (`OPEN` / `RESOLVED`) | Local utility itself has >=1 2022–2026 health-based EPA violation | Local compliance record directly reflects the serving utility. |
| `UPSTREAM_UNTREATED` (`OPEN` / `RESOLVED`) | 0 direct violations + pure purchased-primary chain (`all(n IN tail(nodes(p)) WHERE n.primarySource IN ['SWP','GWP','GUP'])`) + upstream violation + explicit untreated pipe (`buyerTreated IN ['N','P']`) | Surfaces real multi-hop blind spots while explicitly splitting **still-open** vs **resolved (`SOX` / `CALCULATED_RTC_DATE`)** violations. |
| `UPSTREAM_RETREATED_OR_SUPPLEMENTAL` (`RETREATED` / `SUPPLEMENTAL`) | Upstream violation exists, **but** EPA records downstream re-treatment (`buyerTreated = 'Y'`) **or** target produces its own primary water (`SW`/`GW`/`GU`) and only uses a supplemental intertie | Prevents false alarms on Fort Drum NY (re-treated) and Houston TX (own-source city with supplemental intertie). |
| `UNKNOWN` (`MISSING_TREATMENT_RECORD`) | Upstream violation exists on a pure purchased chain, no downstream `'Y'` treatment is recorded, and EPA's `IS_SOURCE_TREATED_IND` is blank (`'U'`) | First-class epistemic honesty: explicitly tells residents EPA data does not prove downstream treatment either way. |
| `NO_RECORDED_VIOLATION` | No direct or permanent upstream 2022–2026 health-based violation | Clean 2022–2026 compliance window across the entire traced chain. |

### Cycle & Blending Discipline
- **271 Bidirectional Mutual-Aid Pairs (542 edges):** Tagged `isMutualAid = true` and excluded from normal forward/upstream flow traces so emergency two-way interconnects never create false loops.
- **2 Multi-Hop Cycle Anomalies (6 edges):** Detected automatically via iterative Tarjan SCC (`TX1010013` Houston regional 3-cycle and `NJ1431001` Morris County NJ 3-cycle) and flagged `isMultiHopCycle = true`.
- **Local Groundwater Blending:** Purchased-water utilities that also operate active local wells (e.g., City of Kyle, TX with 5 local wells) display `hasLocalWells: true` and exact `localWellCount` prominently as a caveat.

## 3. Dual-Surface Parity Architecture (Native `.rl` ↔ Browser WASM)

- **Native CLI & Read-Only MCP (`data/waterchain_us.rl`):** Single 14.02 MB Relate v1.5.0 file (`95,189` nodes, `126,598` relationships), always opened with `--read-only` for reads (SHA-256 immutability verified by automated pytest).
- **Zero-Install Browser App (`web/`):** Runs `@relate/relate-wasm` inside a **Dedicated Web Worker**:
  - **Stage 1 (<300 ms):** Instant hydration of `/data/waterchain-fast.json` (1.05 MB real EPA seed subgraph covering 814 systems, all featured cases, NYC, SFPUC, Detroit/GLWA's 115-town cascade, Buffalo NY, Chandler AZ, top `pop=0` hubs, 463 `ServiceArea`s, and 289 `SpatialTile`s).
  - **Stage 2 (background):** Non-blocking chunked hydration of `/data/waterchain-wasm.json.gz` (2.66 MB gzipped, all 18,593 US systems, 15,129 pipes, 11,934 violations, 10,978 intakes, 15,478 tap samples, 10,451 `ServiceArea`s, 7,136 `SpatialTile`s), atomically swapping the active `RelateDb` handle on completion.
- **Automated Parity Gate (`tests/test_wasm_native_parity.mjs`):** Runs **60** canonical Cypher, production `relateEngine.mjs`, AND full **35-case Python `trace_system()` ↔ Browser JS `runTraceQuery()` cross-parity** checks across both native `.rl` and full 50-state `@relate/relate-wasm`, enforcing **`diffCount === 0`**.
