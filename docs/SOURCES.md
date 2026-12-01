# WaterChain Data Sources, Provenance & Privacy Policy

Every single node, pipe, intake, treatment plant, violation, enforcement record, tap sample, and coordinate in `WaterChain` comes **100% from official public-domain US federal datasets** — zero synthetic data, zero paid APIs, zero API keys required.

## 1. Authoritative Public-Domain Archives (SHA-256 Verified)

| Dataset | Publisher | License | Official URL | Snapshot / Modified | SHA-256 |
|---|---|---|---|---|---|
| **SDWA Bulk Download** (`SDWA_latest_downloads.zip`) | US Environmental Protection Agency (EPA ECHO / SDWIS) | Public Domain (US Federal Work) | `https://echo.epa.gov/files/echodownloads/SDWA_latest_downloads.zip` | Quarter `2026Q3` (Last-Modified Oct 14, 2026) | `4d92d5f46b423742d5fd608257dc63ef666a832d9211199c28434cd8f41dccb0` |
| **2024 National ZCTA Gazetteer** (`2024_Gaz_zcta_national.zip`) | US Census Bureau | Public Domain (US Federal Work) | `https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_zcta_national.zip` | 2024 Gazetteer (33,791 ZCTAs) | `7b85c04a131672f58b38a950eb82855d5fd4054f0bd9bc3f69aa28897a714e3d` |
| **2024 National Places Gazetteer** (`2024_Gaz_place_national.zip`) | US Census Bureau | Public Domain (US Federal Work) | `https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_place_national.zip` | 2024 Gazetteer (64,052 places) | `cf262fc92b2326f7a8c62a89d156a60eb17d64d6d35f7a62310c43bb08972c06` |
| **2024 National Counties Gazetteer** (`2024_Gaz_counties_national.zip`) | US Census Bureau | Public Domain (US Federal Work) | `https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_counties_national.zip` | 2024 Gazetteer (3,222 counties) | `3c337402b5c6e8d5aa26b4278ccf4edc8989f2683765b3ffbf22296cdb2df3a0` |
| **Live EPA Envirofacts REST API** | US EPA Envirofacts | Public Domain (Keyless REST) | `https://data.epa.gov/efservice/VIOLATION/PWSID/{PWSID}/JSON` | Live on-demand (`waterchain sync`) | Dynamic live feed |
| **EPA / NSF-ANSI Point-of-Use Filter Standards** | US EPA Drinking Water Guidance & NSF/ANSI 42, 53, 55 Class A, 58 | Public Regulatory Guidance | `https://www.epa.gov/ground-water-and-drinking-water` | Embedded in `importers/nsf_filters.py` | Verified in source |

## 2. Exact EPA SDWA Tables & Columns Used

| CSV inside `SDWA_latest_downloads.zip` | Graph Entities Built | Key Columns & Filters |
|---|---|---|
| `SDWA_PUB_WATER_SYSTEMS.csv` | `(:WaterSystem)` | `PWS_ACTIVITY_CODE='A'` (143,024 active US systems; 18,593 indexed = 17,196 connected in the permanent wholesale graph + 1,397 major self-supplied CWS cities `pop >= 10,000`). Uses physical 2-letter `PRIMACY_AGENCY_CODE` / `PWSID[:2]` (never out-of-state corporate mailing `STATE_CODE`). Columns: `PWSID`, `PWS_NAME`, `PRIMACY_AGENCY_CODE`, `CITY_NAME`, `ZIP_CODE`, `POPULATION_SERVED_COUNT`, `PWS_TYPE_CODE`, `PRIMARY_SOURCE_CODE`, `IS_WHOLESALER_IND`, `IS_SCHOOL_OR_DAYCARE_IND`, `PHONE_NUMBER`. |
| `SDWA_FACILITIES.csv` | `[:SUPPLIES]`, `(:WaterSource)`, `(:TreatmentPlant)` | `FACILITY_ACTIVITY_CODE='A'`. Permanent consecutive connections (`FACILITY_TYPE_CODE='CC'`, `AVAILABILITY_CODE='P'`, active seller & buyer, deduplicated to 15,129 directed edges; 271 bidirectional pairs flagged `isMutualAid=true`; 2 strict 3-cycles flagged `isMultiHopCycle=true` strictly per-SCC). Surface/spring/gallery intakes (`IN`/`SP`/`IG`) + consolidated local wells (`WL`) linked via `[:FEEDS_INTAKE]` (10,978 nodes). Treatment plants (`TP`) linked via `[:OPERATES]` (20,577 nodes). |
| `SDWA_VIOLATIONS_ENFORCEMENT.csv` | `(:Violation)`, `[:HAS_VIOLATION]`, `[:FOR_CONTAMINANT]` | `IS_HEALTH_BASED_IND='Y'`, begin year `2022–2026`, deduplicated by `(PWSID, VIOLATION_ID)` (11,934 unique violations). Aggregated enforcement milestones (`ENFORCEMENT_ACTION_TYPE_CODE` including `SOX` compliance achieved, `SIE`/`SIF` public notice), `VIOLATION_STATUS`, and `CALCULATED_RTC_DATE`. |
| `SDWA_LCR_SAMPLES.csv` | `(:TapSample)`, `[:HAS_TAP_SAMPLE]` | Latest 2020–2026 90th-percentile Lead (`PB90`, action level `0.015 mg/L`) and Copper (`CU90`, action level `1.3 mg/L`) tap lab samples (15,478 records). |
| `SDWA_GEOGRAPHIC_AREAS.csv` & `SDWA_SERVICE_AREAS.csv` | `(:ServiceArea)`, `(:SpatialTile)`, `servedCities`, `servedZips`, `serviceAreas` | Powers 10,451 offline served-city/ZIP/county `(:ServiceArea)` nodes sized via US Census `ALAND_SQMI` radii, indexed across 7,136 `0.25° × 0.25°` `(:SpatialTile)` nodes (including NYC 5 boroughs and San Francisco mainland ZCTA centroid), plus school/daycare/medical classification. |
| `SDWA_REF_CODE_VALUES.csv` | `(:Contaminant)` & human-readable labels | Official EPA descriptions for 36 observed contaminant codes, enforcement codes, and service area codes. |

## 3. Strict Privacy Policy (Zero Personal Employee PII)

`SDWA_PUB_WATER_SYSTEMS.csv` includes individual utility staff contact columns (`ADMIN_NAME`, `ORG_NAME`, `EMAIL_ADDR`, `ADDRESS_LINE1`, `ALT_PHONE_NUMBER`, `FAX_NUMBER`). **WaterChain strictly excludes all personal employee PII at ingestion time** — verified automatically by `tests/test_cli_and_report.py::test_readonly_immutability_and_no_pii`. Only official public utility office telephone numbers (`officePhone`) and official US EPA web/API URLs are stored.

## 4. Coordinate & Map Honesty Note

- All 18,593 `(:WaterSystem)` nodes carry WGS-84 `point({latitude, longitude})` coordinates derived from official public-domain **2024 US Census ZCTA, Place, and County Gazetteers**, strictly validated against physical state bounding boxes so corporate out-of-state mailing addresses never teleport a utility across state lines. San Francisco's Census centroid (which includes offshore Farallon Islands) is normalized from its mainland `941xx` ZCTAs.
- **Pipeline geometry disclaimer:** EPA SDWA publishes utility-to-utility wholesale topology (`SELLER_PWSID -> PWSID`), not buried municipal water-main GIS polylines (which are rightly security-sensitive infrastructure). Map lines represent **verified EPA supply links rendered as schematic arcs between real town centroids**, never buried pipe GPS.
