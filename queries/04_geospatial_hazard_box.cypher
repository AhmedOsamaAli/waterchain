// 04_geospatial_hazard_box.cypher
// Uncapped geospatial drought / chemical spill / wildfire hazard box cascade.
// Computes EXACT uncapped totals across ALL impacted downstream systems BEFORE
// returning the top 100 sorted impacted towns (preventing LIMIT truncation undercounts),
// and applies true post-outage surviving reachability (excluding all hubs inside the box).
// Parameters: $minLat, $minLon, $maxLat, $maxLon (floats)
MATCH (origin:WaterSystem)
WHERE point.withinBBox(
        origin.loc,
        point({latitude: $minLat, longitude: $minLon}),
        point({latitude: $maxLat, longitude: $maxLon})
      )
WITH collect(DISTINCT origin) AS insideSystems,
     collect(DISTINCT origin.id) AS insideIds
UNWIND insideSystems AS src
OPTIONAL MATCH p = (src)-[rels:SUPPLIES*1..5]->(d:WaterSystem)
WHERE all(r IN rels WHERE r.isMutualAid = false)
  AND d.id <> src.id
  AND all(i IN range(0, size(nodes(p)) - 2) WHERE none(j IN range(i + 1, size(nodes(p)) - 1) WHERE nodes(p)[i].id = nodes(p)[j].id))
  AND all(n IN tail(nodes(p)) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP'])
WITH insideIds, [x IN collect(DISTINCT d) WHERE x IS NOT NULL] AS downstreamAll
WITH insideIds, downstreamAll,
     [x IN downstreamAll | x.id] + insideIds AS impactedIds
UNWIND (CASE WHEN size(downstreamAll) = 0 THEN [NULL] ELSE downstreamAll END) AS d
OPTIONAL MATCH sp = (d)<-[sr:SUPPLIES*1..5]-(alt:WaterSystem)
WHERE d IS NOT NULL
  AND all(r IN sr WHERE r.isMutualAid = false)
  AND NOT alt.id IN impactedIds
  AND none(n IN nodes(sp) WHERE n.id IN insideIds)
  AND all(i IN range(0, size(nodes(sp)) - 2) WHERE none(j IN range(i + 1, size(nodes(sp)) - 1) WHERE nodes(sp)[i].id = nodes(sp)[j].id))
  AND all(n IN tail(reverse(nodes(sp))) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP'])
WITH insideIds, d, count(DISTINCT alt) AS backupCount
WITH insideIds,
     [x IN collect(CASE WHEN d IS NULL THEN NULL ELSE {
       id: d.id, name: d.name, state: d.state, pop: d.pop, lat: d.lat, lon: d.lon,
       outsideHazardBox: NOT (d.id IN insideIds),
       backupCount: backupCount,
       losesOnlyPermanentSource: (backupCount = 0)
     } END) WHERE x IS NOT NULL] AS allImpacted
WITH size(insideIds) AS totalSystemsInBox,
     size(allImpacted) AS totalDownstreamSystems,
     size([x IN allImpacted WHERE x.outsideHazardBox]) AS totalOutsideDownstreamSystems,
     reduce(s = 0, x IN allImpacted | s + CASE WHEN x.outsideHazardBox THEN x.pop ELSE 0 END) AS totalOutsideDownstreamPop,
     size([x IN allImpacted WHERE x.outsideHazardBox AND x.losesOnlyPermanentSource]) AS totalOutsideSpofSystems,
     reduce(s = 0, x IN allImpacted | s + CASE WHEN x.outsideHazardBox AND x.losesOnlyPermanentSource THEN x.pop ELSE 0 END) AS totalOutsideSpofPop,
     allImpacted
UNWIND (CASE WHEN size(allImpacted) = 0 THEN [NULL] ELSE allImpacted END) AS item
RETURN totalSystemsInBox,
       totalDownstreamSystems,
       totalOutsideDownstreamSystems,
       totalOutsideDownstreamPop,
       totalOutsideSpofSystems,
       totalOutsideSpofPop,
       CASE WHEN item IS NULL THEN NULL ELSE item.id END AS id,
       CASE WHEN item IS NULL THEN NULL ELSE item.name END AS name,
       CASE WHEN item IS NULL THEN NULL ELSE item.state END AS state,
       CASE WHEN item IS NULL THEN 0 ELSE item.pop END AS pop,
       CASE WHEN item IS NULL THEN NULL ELSE item.lat END AS lat,
       CASE WHEN item IS NULL THEN NULL ELSE item.lon END AS lon,
       CASE WHEN item IS NULL THEN false ELSE item.outsideHazardBox END AS outsideHazardBox,
       CASE WHEN item IS NULL THEN 0 ELSE item.backupCount END AS backupCount,
       CASE WHEN item IS NULL THEN false ELSE item.losesOnlyPermanentSource END AS losesOnlyPermanentSource
ORDER BY outsideHazardBox DESC, losesOnlyPermanentSource DESC, pop DESC, id ASC
LIMIT 100;
