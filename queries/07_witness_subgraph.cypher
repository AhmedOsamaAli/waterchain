// 07_witness_subgraph.cypher
// Minimal verifiable proof-subgraph extractor for `waterchain witness <pwsid>`
// Returns every ancestor system, permanent pipe, water source, treatment plant,
// violation, tap sample, and NSF filter standard needed to reproduce a verdict offline.
// Parameters: $pwsid (string)
MATCH (target:WaterSystem {id: $pwsid})
OPTIONAL MATCH p = (target)<-[rels:SUPPLIES*1..5]-(src:WaterSystem)
WHERE all(r IN rels WHERE r.isMutualAid = false)
WITH target,
     collect(DISTINCT src) AS ancestors,
     [x IN collect(p) WHERE x IS NOT NULL] AS paths
WITH [target] + [a IN ancestors WHERE a IS NOT NULL] AS subNodes, paths
UNWIND subNodes AS n
WITH collect(DISTINCT n) AS allSystems, paths
RETURN [s IN allSystems | {
         id: s.id, name: s.name, state: s.state, city: s.city, zip: s.zip,
         pop: s.pop, primarySource: s.primarySource, hasLocalWells: s.hasLocalWells,
         tpCount: s.tpCount, officePhone: s.officePhone, lat: s.lat, lon: s.lon,
         intakeNames: s.intakeNames
       }] AS systems,
       [p IN paths | {
         chainIds: [x IN reverse(nodes(p)) | x.id],
         buyerTreated: [r IN reverse(relationships(p)) | r.buyerTreated],
         sellerTreatment: [r IN reverse(relationships(p)) | r.sellerTreatment]
       }] AS paths;
