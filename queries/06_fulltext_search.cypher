// 06_fulltext_search.cypher
// Full-text search across US water system names, cities, ZIPs, served towns, and PWSIDs
// Parameters: $q (string, e.g. 'Kyle' or '78640' or 'MI0002838')
CALL db.index.fulltext.queryNodes('ws_search', $q) YIELD node, score
RETURN node.id AS id,
       node.name AS name,
       node.state AS state,
       node.city AS city,
       node.zip AS zip,
       node.pop AS pop,
       node.primarySource AS primarySource,
       node.isSchoolOrDaycare AS isSchoolOrDaycare,
       node.lat AS lat,
       node.lon AS lon,
       score
ORDER BY score DESC, node.pop DESC
LIMIT 20;
