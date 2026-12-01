// 08_planner_intertie_candidates.cypher
// Real graph-computed hypothetical backup intertie candidate finder.
// Given a failed wholesale hub ($wholesalerId) and a cut-off intermediate relay ($relayId),
// finds real nearby surviving US water utilities within 35 km (point.distance) that are
// NOT in the failed hub's cut-off set, ranked by proximity and serving population.
// Honesty note: evaluates hypothetical graph connectivity only (not pipe capacity/elevation).
// Parameters: $wholesalerId (string), $relayId (string)
MATCH (hub:WaterSystem {id: $wholesalerId})
MATCH (relay:WaterSystem {id: $relayId})
MATCH p = (hub)-[rels:SUPPLIES*1..5]->(d:WaterSystem)
WHERE all(r IN rels WHERE r.isMutualAid = false)
  AND all(n IN tail(nodes(p)) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP'])
WITH hub, relay, [hub.id] + collect(DISTINCT d.id) AS cutIds
MATCH (cand:WaterSystem)
WHERE NOT cand.id IN cutIds
  AND cand.pop > 0
  AND cand.loc IS NOT NULL
  AND relay.loc IS NOT NULL
  AND point.distance(cand.loc, relay.loc) <= 35000
WITH relay, cand,
     round(point.distance(cand.loc, relay.loc) / 100.0) / 10.0 AS distanceKm,
     NOT (cand.primarySource IN ['SWP', 'GWP', 'GUP']) AS isIndependentOrigin
RETURN cand.id AS id,
       cand.name AS name,
       cand.state AS state,
       cand.city AS city,
       cand.pop AS pop,
       cand.primarySource AS primarySource,
       isIndependentOrigin,
       cand.lat AS lat,
       cand.lon AS lon,
       distanceKm
ORDER BY isIndependentOrigin DESC, distanceKm ASC, cand.pop DESC
LIMIT 5;
