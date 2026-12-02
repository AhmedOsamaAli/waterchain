// 09_offline_spatial_tile_lookup.cypher
// 100% Offline Graph-Native Spatial-Tile Lookup (O(1) Indexed Tile Seek!)
// Uses UNWIND + Relate's explicit RANGE index `tile_key` on (:SpatialTile {key})
// (verified NodeByLabelSeek in Relate v1.5.0 EXPLAIN, zero MissingIndex notifications)
// covering a 3x3 grid of 0.25-degree tiles around ($lat, $lon), then scores
// EPA served cities & ZIPs using real US Census ALAND_SQMI land-area radii.
// Parameters: $tileKeys (list<string>), $lat (float), $lon (float)
UNWIND $tileKeys AS tk
MATCH (t:SpatialTile {key: tk})
MATCH (t)-[:COVERS]->(sa:ServiceArea)<-[:SERVES_AREA]-(w:WaterSystem)
WITH DISTINCT w, sa,
     point.distance(
       point({latitude: sa.lat, longitude: sa.lon}),
       point({latitude: $lat, longitude: $lon})
     ) AS rawDistM
WHERE rawDistM <= 80000.0
WITH w, sa, round(rawDistM / 100.0) / 10.0 AS distanceKm
WITH w, sa, distanceKm,
     (distanceKm <= sa.radiusKm + 1.5) AS insideServedZone,
     (sa.kind IN ['City', 'ZIP']) AS isSpecificPlace,
     (w.pop > 0) AS servesResidents
ORDER BY insideServedZone DESC, isSpecificPlace DESC, distanceKm ASC, sa.radiusKm ASC, sa.id ASC
WITH w, servesResidents,
     head(collect({
       sa: sa,
       distanceKm: distanceKm,
       insideServedZone: insideServedZone,
       isSpecificPlace: isSpecificPlace
     })) AS best
WITH w, servesResidents, best.sa AS sa, best.distanceKm AS distanceKm,
     best.insideServedZone AS insideServedZone, best.isSpecificPlace AS isSpecificPlace
ORDER BY insideServedZone DESC, isSpecificPlace DESC,
         CASE WHEN insideServedZone THEN w.pop ELSE 0 END DESC,
         servesResidents DESC, distanceKm ASC, w.pop DESC, w.id ASC
RETURN w.id AS id,
       w.name AS name,
       w.state AS state,
       w.city AS city,
       w.zip AS zip,
       w.pop AS pop,
       w.primarySource AS primarySource,
       w.lat AS lat,
       w.lon AS lon,
       sa.name AS matchedPlace,
       sa.kind AS matchKind,
       sa.lat AS areaLat,
       sa.lon AS areaLon,
       sa.radiusKm AS areaRadiusKm,
       insideServedZone,
       distanceKm
LIMIT 8;
