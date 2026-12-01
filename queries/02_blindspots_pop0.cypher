// 02_blindspots_pop0.cypher
// Nationwide EPA pop=0 hidden-population wholesale blind-spot audit
// Finds wholesalers listed as pop=0 in EPA SDWA that had 2022-2026 health violations
// and computes true downstream dependent towns and residents up to 5 hops away.
MATCH (w:WaterSystem)-[:HAS_VIOLATION]->(v:Violation)
WHERE w.pop = 0
WITH w, count(DISTINCT v) AS violationCount,
     count(DISTINCT CASE WHEN v.isOpen THEN v END) AS openViolationCount
MATCH p = (w)-[rels:SUPPLIES*1..5]->(d:WaterSystem)
WHERE all(r IN rels WHERE r.isMutualAid = false)
  AND all(n IN tail(nodes(p)) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP'])
WITH w, violationCount, openViolationCount,
     collect(DISTINCT d) AS downstreamSystems
WITH w, violationCount, openViolationCount, downstreamSystems,
     size(downstreamSystems) AS townsFed,
     reduce(s = 0, x IN downstreamSystems | s + x.pop) AS realResidents,
     size([x IN downstreamSystems WHERE x.isSchoolOrDaycare = true]) AS schoolsFed
WHERE realResidents > 0
RETURN w.id AS wholesalerId,
       w.name AS wholesalerName,
       w.state AS state,
       w.pop AS epaListedPop,
       violationCount,
       openViolationCount,
       townsFed,
       schoolsFed,
       realResidents,
       w.intakeNames AS waterSources
ORDER BY realResidents DESC
LIMIT 25;
