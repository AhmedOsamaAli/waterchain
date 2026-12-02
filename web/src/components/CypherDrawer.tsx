import React, { useEffect, useState } from "react";
import { relateClient } from "../lib/relateClient";
import type { WorkerStatus } from "../types";

interface CypherDrawerProps {
  cypher: string;
  elapsedMs: number;
  summaryOutput: string;
  workerStatus: WorkerStatus;
}

const PRESET_QUERIES: { label: string; cypher: string }[] = [
  {
    label: "Kyle TX 2-Hop Trace",
    cypher: `MATCH (target:WaterSystem {id: 'TX1050002'})
MATCH p = (target)<-[rels:SUPPLIES*1..5]-(src:WaterSystem)
WHERE all(r IN rels WHERE r.isMutualAid = false)
OPTIONAL MATCH (src)-[:HAS_VIOLATION]->(v:Violation)
RETURN length(p) AS hops, src.id AS originId, src.name AS originName,
       count(DISTINCT v) AS violations
ORDER BY hops ASC`,
  },
  {
    label: "GLWA Detroit Outage",
    cypher: `MATCH p = (hub:WaterSystem {id: 'MI0002838'})-[rels:SUPPLIES*1..5]->(d:WaterSystem)
WHERE all(r IN rels WHERE r.isMutualAid = false)
  AND all(n IN tail(nodes(p)) WHERE n.primarySource IN ['SWP','GWP','GUP'])
WITH DISTINCT d
RETURN count(d) AS townsFed, sum(d.pop) AS realResidents`,
  },
  {
    label: "33,746 EPA Chem Processes",
    cypher: `MATCH (w:WaterSystem)-[:HAS_TREATMENT_PROCESS]->(tp:TreatmentProcess)
RETURN tp.objectiveName AS objective, count(*) AS links
ORDER BY links DESC LIMIT 10`,
  },
  {
    label: "Top pop=0 Blindspots",
    cypher: `MATCH (w:WaterSystem)-[:HAS_VIOLATION]->(v:Violation)
WHERE w.pop = 0
WITH w, count(DISTINCT v) AS viols
MATCH p = (w)-[r:SUPPLIES*1..5]->(d:WaterSystem)
WHERE all(x IN r WHERE x.isMutualAid = false)
  AND all(n IN tail(nodes(p)) WHERE n.primarySource IN ['SWP','GWP','GUP'])
WITH w, viols, collect(DISTINCT d) AS downs
RETURN w.id AS id, w.name AS wholesaler, w.state AS state, viols,
       size(downs) AS towns, reduce(s=0, x IN downs | s + x.pop) AS residents
ORDER BY residents DESC LIMIT 10`,
  },
];

const DEFAULT_CYPHER = PRESET_QUERIES[0].cypher;

export const CypherDrawer: React.FC<CypherDrawerProps> = ({
  cypher,
  elapsedMs,
  summaryOutput,
  workerStatus,
}) => {
  const [open, setOpen] = useState(false);
  const [editableQuery, setEditableQuery] = useState(cypher || DEFAULT_CYPHER);
  const [liveOutput, setLiveOutput] = useState(
    summaryOutput || "Click any preset above or press Run to execute live Cypher 25 inside Relate WASM."
  );
  const [liveMs, setLiveMs] = useState(elapsedMs);
  const [running, setRunning] = useState(false);
  const [cachingOpfs, setCachingOpfs] = useState(false);

  useEffect(() => {
    setEditableQuery(cypher || DEFAULT_CYPHER);
    setLiveOutput(
      summaryOutput || "Click any preset above or press Run to execute live Cypher 25 inside Relate WASM."
    );
    setLiveMs(elapsedMs);
  }, [cypher, summaryOutput, elapsedMs]);

  const executeQuery = async (queryText: string) => {
    setRunning(true);
    try {
      const res = await relateClient.runCypher(queryText);
      setLiveMs(Number(res.elapsedMs.toFixed(2)));
      const preview = res.rows.slice(0, 12);
      setLiveOutput(
        `elapsed_ms: ${res.elapsedMs.toFixed(2)} ms · rows: ${res.rows.length}\n` +
          JSON.stringify(preview, null, 2)
      );
    } catch (err: any) {
      setLiveOutput(`ERROR: ${err?.message || String(err)}`);
    } finally {
      setRunning(false);
    }
  };

  const handleRun = () => executeQuery(editableQuery);

  const handlePreset = (q: string) => {
    setEditableQuery(q);
    void executeQuery(q);
  };

  const handleCacheOpfs = async () => {
    setCachingOpfs(true);
    try {
      const r = await relateClient.hydrateFullStore();
      setLiveOutput(
        `Full 50-state Relate store cached (${r.systemsLoaded.toLocaleString()} systems, ` +
          `${r.opfsReadOnly ? "OPFS Read-Only ADR-0145/0136 active" : "in-memory"}).`
      );
    } catch (err: any) {
      setLiveOutput(`ERROR: ${err?.message || String(err)}`);
    } finally {
      setCachingOpfs(false);
    }
  };

  const dotColor =
    workerStatus.stage === "full"
      ? "#38C172"
      : workerStatus.stage === "seed" || workerStatus.stage === "hydrating"
        ? "#5AC0F8"
        : workerStatus.stage === "error"
          ? "#F27468"
          : "#EEAA5B";

  return (
    <footer className="relate-bar">
      <button
        type="button"
        className="relate-head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span className="relate-head-status" title={workerStatus.message}>
          <span style={{ color: dotColor }}>●</span>{" "}
          <strong>Relate WASM</strong> · {workerStatus.message}{" "}
          <span style={{ color: "#8DA2B5" }}>· {liveMs} ms</span>
        </span>
        <span className="relate-head-action">{open ? "Hide Cypher ▼" : "Live Cypher ▲"}</span>
      </button>
      {open && (
        <div className="relate-drawer">
          <div className="cypher-editor-wrap">
            <div className="cypher-preset-row">
              <span className="cypher-hint">Auto-loaded from view · or run a preset:</span>
              {PRESET_QUERIES.map((pq) => (
                <button
                  key={pq.label}
                  type="button"
                  className="cypher-preset-btn"
                  disabled={running || cachingOpfs}
                  onClick={() => handlePreset(pq.cypher)}
                >
                  {pq.label}
                </button>
              ))}
            </div>
            <textarea
              className="cypher-textarea"
              value={editableQuery}
              onChange={(e) => setEditableQuery(e.target.value)}
              spellCheck={false}
              aria-label="Read-only Cypher 25 query editor"
            />
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button className="cypher-run-btn" onClick={handleRun} disabled={running || cachingOpfs}>
                {running ? "Executing in Relate WASM..." : "Run Cypher 25 in Browser WASM"}
              </button>
              {workerStatus.stage !== "full" && (
                <button
                  type="button"
                  className="cypher-run-btn"
                  style={{ background: "#243447", border: "1px solid #3A5068" }}
                  onClick={handleCacheOpfs}
                  disabled={running || cachingOpfs}
                  title="Persist all 95,531 nodes to browser OPFS (read-only) for instant nationwide ad-hoc Cypher across reloads"
                >
                  {cachingOpfs ? "Caching to OPFS..." : "Cache Full 50-State OPFS"}
                </button>
              )}
            </div>
          </div>
          <div className="code-blk">{liveOutput}</div>
        </div>
      )}
    </footer>
  );
};
