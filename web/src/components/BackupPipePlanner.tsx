import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  OutageResult,
  PlannerCandidatesResult,
  SimulatedIntertie,
} from "../types";
import { relateClient } from "../lib/relateClient";

interface BackupPipePlannerProps {
  outage: OutageResult;
  outageCut: boolean;
  focusedSpofTownId: string | null;
  simulatedIntertie: SimulatedIntertie | null;
  onSimulateIntertie: (sim: SimulatedIntertie | null) => void;
  onToggleOutageCut: () => void;
  onPlannerQuery?: (cypher: string, elapsedMs: number) => void;
  formatShortLabel: (name: string, max?: number) => string;
}

/**
 * Self-contained, race-safe Counterfactual "+1 Backup Pipe" Planner (Relate Q08, <= 35 km).
 * Uses a monotonic sequence token (`seqRef`) so rapid hub/target switches can never display
 * stale candidate results, and keeps target dropdown, candidate list, and simulated tie in sync.
 */
export const BackupPipePlanner: React.FC<BackupPipePlannerProps> = React.memo(
  ({
    outage,
    outageCut,
    focusedSpofTownId,
    simulatedIntertie,
    onSimulateIntertie,
    onToggleOutageCut,
    onPlannerQuery,
    formatShortLabel,
  }) => {
    const [selectedTargetId, setSelectedTargetId] = useState<string | null>(null);
    const [plannerRes, setPlannerRes] = useState<PlannerCandidatesResult | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const seqRef = useRef(0);

    const options = useMemo(() => {
      const spofTowns = outage.towns.filter((t) => t.isSinglePointOfFailure);
      const spofWithPop = spofTowns.filter((t) => t.pop > 0);
      const topUncovered = spofWithPop.length > 0 ? spofWithPop : spofTowns;
      const relays = (outage.relays || []).slice(0, 3);
      const relayIds = new Set(relays.map((r) => r.id));

      const opts = [
        ...relays.map((r) => ({
          id: r.id,
          label: `Relay: ${formatShortLabel(r.name, 22)} (${r.downstreamCount} downstream)`,
        })),
        ...topUncovered
          .filter((t) => !relayIds.has(t.id))
          .slice(0, 8)
          .map((t) => ({
            id: t.id,
            label: `${formatShortLabel(t.name, 22)} (${t.pop.toLocaleString()} pop)`,
          })),
      ];
      if (focusedSpofTownId && !opts.some((o) => o.id === focusedSpofTownId)) {
        const focused = spofTowns.find((t) => t.id === focusedSpofTownId);
        if (focused) {
          opts.unshift({
            id: focused.id,
            label: `${formatShortLabel(focused.name, 22)} (${focused.pop.toLocaleString()} pop)`,
          });
        }
      }
      return opts;
    }, [outage, focusedSpofTownId, formatShortLabel]);

    const activeTargetId =
      focusedSpofTownId || selectedTargetId || options[0]?.id || null;

    // Reset state cleanly whenever the outage hub changes
    useEffect(() => {
      seqRef.current++;
      setSelectedTargetId(null);
      setPlannerRes(null);
      setError(null);
      setLoading(false);
    }, [outage.hub.id]);

    // Keep plannerRes synchronized if user focuses a different SPOF town in the list/map
    useEffect(() => {
      if (plannerRes && activeTargetId && plannerRes.targetId !== activeTargetId) {
        setPlannerRes(null);
        setError(null);
      }
    }, [activeTargetId, plannerRes]);

    if (outage.spofTowns <= 0 || !activeTargetId) return null;

    const runPlanner = async (targetId: string) => {
      const seq = ++seqRef.current;
      setSelectedTargetId(targetId);
      setLoading(true);
      setError(null);
      try {
        const res = await relateClient.plannerCandidates(outage.hub.id, targetId);
        if (seq !== seqRef.current) return;
        setPlannerRes(res);
        onPlannerQuery?.(res.cypher, res.elapsedMs);
      } catch (err: any) {
        if (seq !== seqRef.current) return;
        setError(err?.message || "Could not search nearby backup suppliers.");
        setPlannerRes(null);
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    };

    const visibleRes =
      plannerRes && plannerRes.targetId === activeTargetId ? plannerRes : null;

    return (
      <div className="planner-card" data-testid="planner-card">
        <div className="planner-head">
          <strong>Counterfactual &ldquo;+1 Backup Pipe&rdquo; Planner (&le; 35 km)</strong>
          <span className="status-pill safe">Relate Q08</span>
        </div>
        <div className="planner-desc">
          Test connecting a single surviving US neighbor (real EPA utility outside this shutdown) to a
          single-source town or relay.
        </div>
        <div className="planner-controls">
          <select
            className="planner-select"
            aria-label="Choose single-source town or relay to connect"
            value={activeTargetId}
            onChange={(e) => {
              const tid = e.target.value;
              setSelectedTargetId(tid);
              if (visibleRes) void runPlanner(tid);
            }}
          >
            {options.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn primary"
            data-testid="planner-find-btn"
            disabled={loading}
            onClick={() => void runPlanner(activeTargetId)}
          >
            {loading ? "Querying…" : "Find Real Neighbors"}
          </button>
        </div>

        {error && <div className="planner-err">{error}</div>}

        {visibleRes && (
          <div className="planner-results">
            <div className="planner-meta">
              <span>
                Connecting <strong>{formatShortLabel(visibleRes.targetName, 22)}</strong> rescues{" "}
                <strong>{visibleRes.rescuedCount}</strong>{" "}
                {visibleRes.rescuedCount === 1 ? "utility" : "utilities"} (
                <strong>{visibleRes.rescuedPop.toLocaleString()}</strong> residents)
              </span>
              <span className="planner-ms">{visibleRes.elapsedMs} ms</span>
            </div>
            {visibleRes.candidates.length === 0 ? (
              <div className="planner-empty">
                No surviving US utility with pop &gt; 0 found within 35 km in EPA records.
              </div>
            ) : (
              <div className="planner-cand-list">
                {visibleRes.candidates.map((cand) => {
                  const isActive =
                    outageCut &&
                    simulatedIntertie?.candidate.id === cand.id &&
                    simulatedIntertie?.targetId === visibleRes.targetId;
                  return (
                    <button
                      key={cand.id}
                      type="button"
                      className={`planner-cand ${isActive ? "active" : ""}`}
                      data-testid={`planner-cand-${cand.id}`}
                      onClick={() => {
                        if (isActive) {
                          onSimulateIntertie(null);
                        } else {
                          if (!outageCut) onToggleOutageCut();
                          onSimulateIntertie({
                            candidate: cand,
                            targetId: visibleRes.targetId,
                            targetName: visibleRes.targetName,
                            targetLat: visibleRes.targetLat,
                            targetLon: visibleRes.targetLon,
                            rescuedTownIds: visibleRes.rescuedTownIds,
                            rescuedCount: visibleRes.rescuedCount,
                            rescuedPop: visibleRes.rescuedPop,
                            cypher: visibleRes.cypher,
                            elapsedMs: visibleRes.elapsedMs,
                          });
                        }
                      }}
                    >
                      <div className="planner-cand-main">
                        <strong>{formatShortLabel(cand.name, 22)}</strong>
                        <span className="planner-cand-sub">
                          {cand.city}, {cand.state} · {cand.distanceKm} km · {cand.pop.toLocaleString()} pop
                        </span>
                      </div>
                      <span
                        className={`status-pill ${
                          isActive ? "safe" : cand.isIndependentOrigin ? "water" : "amber"
                        }`}
                      >
                        {isActive ? "✓ Active Tie" : cand.isIndependentOrigin ? "Own Source" : "Other Hub"}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            {outageCut && simulatedIntertie && (
              <div className="planner-clear-row">
                <span>Simulated pipe shown in emerald on map (EPA distance only; hydraulics not modeled).</span>
                <button type="button" className="btn" onClick={() => onSimulateIntertie(null)}>
                  Clear Tie
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }
);
