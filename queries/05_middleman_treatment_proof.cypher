// 05_middleman_treatment_proof.cypher
// Middleman treatment, cleanup enforcement (SOX / RTC), and downstream LCR tap-sample proof
// Parameters: $pwsid (string, e.g. 'NY2212214' or 'CA3410010')
MATCH (target:WaterSystem {id: $pwsid})
OPTIONAL MATCH (target)-[:OPERATES]->(tp:TreatmentPlant)
OPTIONAL MATCH (target)-[:HAS_TAP_SAMPLE]->(ts:TapSample)
OPTIONAL MATCH (ws:WaterSource)-[:FEEDS_INTAKE]->(target)
WITH target,
     collect(DISTINCT tp.name) AS treatmentPlants,
     collect(DISTINCT {code: ts.contaminantCode, measure: ts.measure, unit: ts.unit, date: ts.samplingEndDate, exceeds: ts.exceedsActionLevel, sampleId: ts.sampleId}) AS tapSamples,
     collect(DISTINCT {name: ws.name, facilityType: ws.facilityType, waterType: ws.waterType}) AS waterSources
OPTIONAL MATCH p = (target)<-[rels:SUPPLIES*1..5]-(src:WaterSystem)
WHERE all(r IN rels WHERE r.isMutualAid = false)
WITH target, treatmentPlants, waterSources, tapSamples, p, src,
     CASE WHEN p IS NULL THEN [] ELSE reverse(nodes(p)) END AS orderedNodes,
     CASE WHEN p IS NULL THEN [] ELSE reverse(rels) END AS orderedRels
WHERE p IS NULL OR all(n IN tail(orderedNodes) WHERE n.primarySource IN ['SWP', 'GWP', 'GUP'])
OPTIONAL MATCH (src)-[:HAS_VIOLATION]->(v:Violation)-[:FOR_CONTAMINANT]->(c:Contaminant)-[rb:REDUCED_BY]->(f:FilterStandard)
RETURN target.id AS pwsid,
       target.name AS name,
       target.tpCount AS tpCount,
       treatmentPlants,
       waterSources,
       tapSamples,
       [n IN orderedNodes | {id: n.id, name: n.name, tpCount: n.tpCount}] AS hopNodes,
       [r IN orderedRels | {buyerTreated: r.buyerTreated, sellerTreatment: r.sellerTreatment}] AS hopPipes,
       v.violationId AS violationId,
       v.contaminant AS contaminant,
       v.beginDate AS beginDate,
       v.status AS status,
       v.rtcDate AS rtcDate,
       v.hasSox AS hasSox,
       v.enfCode AS enfCode,
       collect(DISTINCT {standard: f.name, works: rb.works, note: rb.note}) AS filterGuidance
ORDER BY beginDate DESC;
