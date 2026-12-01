# WaterChain Country Adapters

WaterChain ships with **100% real, complete 50-state US federal EPA SDWA data** (`us_epa_sdwa.py`), while keeping the graph schema **country-agnostic** (`country: "US"` on nodes) so additional national or regional drinking-water wholesale networks can plug in without modifying any Cypher 25 query, CLI command, MCP tool, or browser UI code.

## Why US EPA First (and Not Fake International Links)

Major international drinking-water portals (such as France's Hub'Eau and UK DWI) publish local tap-water compliance samples per distribution zone, **not** machine-readable multi-hop wholesale pipe topology (`seller_utility_id -> buyer_utility_id`). WaterChain refuses to fabricate synthetic international pipes. Instead, any country or water regulator that publishes wholesale transfer topology can implement `CountryAdapter`.

## Implementing a New Country Adapter

1. Subclass `importers.base.CountryAdapter` in `importers/<iso2>_<agency>.py`.
2. Emit the canonical CSV files for `relate import` with explicit column types:
   - `water_systems.csv`: `id:ID(WS),name:string,state:string,city:string,zip:string,pop:int,pwsType:string,primarySource:string,isWholesaler:boolean,isSchoolOrDaycare:boolean,hasLocalWells:boolean,localWellCount:int,tpCount:int,serviceAreas:string,officePhone:string,country:string,lat:float,lon:float,geoSource:string,servedCities:string,servedZips:string,intakeNames:string`
   - `supplies.csv`: `:START_ID(WS),:END_ID(WS),avail:string,buyerTreated:string,sellerTreatment:string,facilityName:string,connCount:int,isMutualAid:boolean,isMultiHopCycle:boolean`
   - `water_sources.csv` + `feeds_intake.csv`
   - `treatment_plants.csv` + `operates.csv`
   - `violations.csv` + `has_violation.csv` + `for_contaminant.csv`
   - `tap_samples.csv` + `has_tap_sample.csv`
   - `contaminants.csv` + `filter_standards.csv` + `reduced_by.csv`
3. **Privacy rule (mandatory):** Never import personal employee names or personal emails (`ADMIN_NAME`, `EMAIL_ADDR`, etc.). Import only official public utility telephone numbers and official agency links.
4. Run `relate import`, materialize `w.loc = point({latitude: w.lat, longitude: w.lon})`, and create `POINT` and `FULLTEXT` indexes.
5. Verify against `tests/test_bfs_parity.py` (`0` mismatches between independent Python BFS and Relate Cypher).
