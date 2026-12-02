import React, { useEffect, useState } from "react";
import { relateClient } from "../lib/relateClient";
import type { WorkerStatus } from "../types";

interface CypherDrawerProps {
  cypher: string;
  elapsedMs: number;
  summaryOutput: string;
  workerStatus: WorkerStatus;
}

export const CypherDrawer: React.FC<CypherDrawerProps> = ({
  cypher,
  elapsedMs,
  summaryOutput,
  workerStatus,
}) => {
  const [open, setOpen] = useState(false);
  const [editableQuery, setEditableQuery] = useState(cypher);
  const [liveOutput, setLiveOutput] = useState(summaryOutput);
  const [liveMs, setLiveMs] = useState(elapsedMs);
  const [running, setRunning] = useState(false);
  const [cachingOpfs, setCachingOpfs] = useState(false);

  useEffect(() => {
    setEditableQuery(cypher);
    setLiveOutput(summaryOutput);
    setLiveMs(elapsedMs);
  }, [cypher, summaryOutput, elapsedMs]);

  const handleRun = async () => {
    setRunning(true);
    try {
      const res = await relateClient.runCypher(editableQuery);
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
            <textarea
              className="cypher-textarea"
              value={editableQuery}
              onChange={(e) => setEditableQuery(e.target.value)}
              spellCheck={false}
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
