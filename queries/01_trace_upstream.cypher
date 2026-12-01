// 01_trace_upstream.cypher
// Multi-hop upstream drinking-water supply trace (1..5 permanent non-mutual-aid hops)
// Anchored on target first for ~10x faster traversal.
// Parameters: $pwsid (string, e.g. 'TX1050002')
MATCH (target:WaterSystem {id: $pwsid})
OPTIONAL MATCH p = (target)<-[rels:SUPPLIES*1..5]-(src:WaterSystem)
WHERE all(r IN rels WHERE r.isMutualAid = false)
  AND src.id <> target.id
  AND all(i IN range(0, size(nodes(p)) - 2) WHERE none(j IN range(i + 1, size(nodes(p)) - 1) WHERE nodes(p)[i].id = nodes(p)[j].id))
WITH target, p, src,
     CASE WHEN p IS NULL THEN [] ELSE reverse(nodes(p)) END AS orderedNodes,
     CASE WHEN p IS NULL THEN [] ELSE reverse(rels) END AS orderedRels
WITH target, p, src, orderedNodes, orderedRels,
     CASE WHEN p IS NULL THEN false
          ELSE all(n IN tail(orderedNodes) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP'])
     END AS isPurePurchasedChain
OPTIONAL MATCH (src)-[:HAS_VIOLATION]->(v:Violation)
RETURN target.id AS targetId,
       target.name AS targetName,
       target.state AS targetState,
       target.pop AS targetPop,
       target.primarySource AS targetPrimarySource,
       target.hasLocalWells AS targetHasLocalWells,
       CASE WHEN p IS NULL THEN 0 ELSE length(p) END AS hops,
       isPurePurchasedChain,
       CASE WHEN p IS NULL THEN [target.id] ELSE [n IN orderedNodes | n.id] END AS chainIds,
       CASE WHEN p IS NULL THEN [target.name] ELSE [n IN orderedNodes | n.name] END AS chainNames,
       [r IN orderedRels | r.buyerTreated] AS pipeTreatedFlags,
       src.id AS upstreamId,
       src.name AS upstreamName,
       src.pop AS upstreamPop,
       src.intakeNames AS upstreamIntakes,
       v.violationId AS violationId,
       v.contaminantCode AS contaminantCode,
       v.contaminant AS contaminant,
       v.category AS category,
       v.measure AS measure,
       v.mcl AS mcl,
       v.unit AS unit,
       v.beginDate AS beginDate,
       v.status AS status,
       v.rtcDate AS rtcDate,
       v.enfCode AS enfCode,
       v.isOpen AS isOpen
ORDER BY hops ASC, src.id ASC, isOpen DESC, beginDate DESC;
