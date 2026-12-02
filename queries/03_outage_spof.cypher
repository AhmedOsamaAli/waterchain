// 03_outage_spof.cypher
// True post-outage surviving-reachability cascade for a wholesale hub ($wholesalerId).
// After removing `hub`, any downstream system that STILL has a non-mutual-aid path
// (1..5 hops) from an outside/surviving upstream supplier (e.g., Karegnondi -> Genesee
// -> Flint -> Hurley Medical Center & McLaren Flint Hospital) remains REACHABLE/SURVIVING.
// Only systems with ZERO surviving permanent supply path are marked cut off (SPOF).
// Note: models graph supply connectivity (not physical pipe pressure or flow capacity).
// Parameters: $wholesalerId (string, e.g. 'MI0002838')
MATCH (hub:WaterSystem {id: $wholesalerId})
MATCH p = (hub)-[rels:SUPPLIES*1..5]->(d:WaterSystem)
WHERE all(r IN rels WHERE r.isMutualAid = false)
  AND d.id <> hub.id
  AND all(i IN range(0, size(nodes(p)) - 2) WHERE none(j IN range(i + 1, size(nodes(p)) - 1) WHERE nodes(p)[i].id = nodes(p)[j].id))
  AND all(n IN tail(nodes(p)) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP'])
WITH hub, collect(DISTINCT d) AS impacted
WITH hub, impacted, [x IN impacted | x.id] + [hub.id] AS cutSubtreeIds
UNWIND impacted AS d
OPTIONAL MATCH sp = (d)<-[sr:SUPPLIES*1..5]-(alt:WaterSystem)
WHERE all(r IN sr WHERE r.isMutualAid = false)
  AND NOT alt.id IN cutSubtreeIds
  AND none(n IN nodes(sp) WHERE n.id = hub.id)
  AND all(i IN range(0, size(nodes(sp)) - 2) WHERE none(j IN range(i + 1, size(nodes(sp)) - 1) WHERE nodes(sp)[i].id = nodes(sp)[j].id))
  AND all(n IN tail(reverse(nodes(sp))) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP'])
WITH hub, d,
     count(DISTINCT alt) AS survivingAlternateSources,
     [x IN collect(DISTINCT CASE WHEN alt IS NULL THEN NULL ELSE {
       id: alt.id,
       name: alt.name,
       lat: alt.lat,
       lon: alt.lon
     } END) WHERE x IS NOT NULL] AS backupSuppliers,
     cutSubtreeIds
OPTIONAL MATCH (em:WaterSystem)-[eb:EMERGENCY_BACKUP]->(d)
WHERE NOT em.id IN cutSubtreeIds
WITH hub, d, survivingAlternateSources, backupSuppliers,
     [x IN collect(DISTINCT CASE WHEN em IS NULL THEN NULL ELSE {
       id: em.id,
       name: em.name,
       avail: eb.avail,
       lat: em.lat,
       lon: em.lon
     } END) WHERE x IS NOT NULL] AS emergencyBackupSuppliers
RETURN d.id AS id,
       d.name AS name,
       d.state AS state,
       d.city AS city,
       d.pop AS pop,
       d.isSchoolOrDaycare AS isSchoolOrDaycare,
       d.hasLocalWells AS hasLocalWells,
       d.lat AS lat,
       d.lon AS lon,
       survivingAlternateSources AS independentBackupSuppliers,
       (survivingAlternateSources = 0) AS isSinglePointOfFailure,
       backupSuppliers,
       emergencyBackupSuppliers
ORDER BY isSinglePointOfFailure DESC, d.pop DESC, d.id ASC;
