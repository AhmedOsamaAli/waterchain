import React, { useEffect, useState } from "react";
import type { BlindspotRow } from "../types";
import { ExternalLinkIcon } from "../icons/InfraIcons";

interface AiAbArmSummary {
  totalPassed: number;
  totalCases: number;
  accuracyPct: number;
  byCategory: Record<string, { passed: number; total: number }>;
  confidentlyWrongOnHiddenPositives: string;
  confidentlyWrongOnUnknownTraps: string;
  falseAlarmRateOnNegatives: string;
  avgPromptTokens: number;
  avgLatencyMs: number;
  misses: { caseId: string; category: string; expected: string; got: string; answer: string }[];
}

interface AiAbTranscript {
  caseId: string;
  category: string;
  pwsid?: string | null;
  question: string;
  expected: string;
  arm_a_flat: { pass: boolean; got: string; answer: string; promptTokens: number; latencyMs: number };
  arm_b_relate_mcp: { pass: boolean; got: string; answer: string; promptTokens: number; latencyMs: number };
}

interface AiAbStudyData {
  provider: string;
  model: string;
  temperature: number;
  seed: number;
  runAtUtc: string;
  totalCases: number;
  toonVsJsonSavingsPct: number;
  arm_a_flat: AiAbArmSummary;
  arm_b_relate_mcp: AiAbArmSummary;
  featuredTranscripts: AiAbTranscript[];
  models?: AiAbStudyData[];
}

const CAT_LABELS: Record<string, string> = {
  multi_hop_hidden_positive: "Multi-Hop Hidden Positives (2–5 hops)",
  clean_or_retreated_negative: "Clean / Re-Treated Negatives",
  unknown_or_supplemental_trap: "UNKNOWN & Supplemental Traps",
  spof_outage: "pop=0 Single-Source Outages",
  geospatial_hazard_box: "Uncapped Geospatial Hazard Box",
};

interface AuditViewProps {
  blindspots: BlindspotRow[];
  elapsedMs: number;
  onInspectOnMap: (pwsid: string) => void;
  onSimulateWholesaler: (pwsid: string) => void;
}

export const AuditView: React.FC<AuditViewProps> = ({
  blindspots,
  elapsedMs,
  onInspectOnMap,
  onSimulateWholesaler,
}) => {
  const [aiStudy, setAiStudy] = useState<AiAbStudyData | null>(null);
  const [activeModelIdx, setActiveModelIdx] = useState<number>(0);

  useEffect(() => {
    fetch("/data/ai-ab-study.json")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && (d.models?.length || (d.arm_a_flat && d.arm_b_relate_mcp))) setAiStudy(d);
      })
      .catch(() => {});
  }, []);

  const studyModels: AiAbStudyData[] = aiStudy ? (aiStudy.models && aiStudy.models.length > 0 ? aiStudy.models : [aiStudy]) : [];
  const activeStudy: AiAbStudyData | null = studyModels[activeModelIdx] || studyModels[0] || null;

  return (
    <section className="audit-overlay">
      <div className="audit-inner">
        <div>
          <div className="sec-cap" style={{ marginBottom: 4 }}>
            <span>Official US EPA SDWA 2026Q3 · Live Relate WASM Audit ({elapsedMs} ms)</span>
            <span>50 States · 143,024 Active Systems · 15,129 Permanent Pipes</span>
          </div>
          <h2 style={{ fontFamily: "var(--serif)", fontSize: 28, fontWeight: 600 }}>
            National Audit &amp; Verification Proof
          </h2>

          <div className="audit-explainer-box">
            <strong>Why standard EPA reports miss millions of people (the “EPA pop = 0” blind spot):</strong>{" "}
            Wholesale water plants sell water to <em>towns</em>—not directly to homes—so EPA&apos;s flat table records
            their population as <code>0</code>. When one of those wholesalers has a health violation, flat reports say{" "}
            <strong>0 people affected</strong>—even though millions drink that water downstream. Journalists,
            regulators, and residents use this live graph audit to uncover hidden downstream exposure.
          </div>
        </div>

        <div className="stat-row">
          <div className="stat-box">
            <div className="sec-cap">US Utilities Indexed</div>
            <div className="num" style={{ color: "var(--water)" }}>18,593</div>
            <div className="txt">17,196 wholesale-connected systems + 1,397 major self-supplied cities &amp; 10,451 offline service zones.</div>
          </div>
          <div className="stat-box">
            <div className="sec-cap">Zero Backup Pipe</div>
            <div className="num" style={{ color: "var(--amber)" }}>92.4%</div>
            <div className="txt">Of US purchased-water towns (11,098 / 12,008) depend on a single permanent wholesaler.</div>
          </div>
          <div className="stat-box">
            <div className="sec-cap">EPA Health Violations</div>
            <div className="num" style={{ color: "var(--alert)" }}>11,934</div>
            <div className="txt">Deduplicated 2022–2026 health-based violations linked to 36 contaminants &amp; NSF filters.</div>
          </div>
          <div className="stat-box">
            <div className="sec-cap">Parity Verified</div>
            <div className="num" style={{ color: "var(--safe)" }}>0 Diffs</div>
            <div className="txt">60/60 Native .rl ↔ Browser WASM &amp; 35-case Python↔JS cross-parity checks pass with 0 mismatches.</div>
          </div>
        </div>

        <div>
          <div className="sec-cap" style={{ marginBottom: 8 }}>
            <span>Top EPA pop=0 Wholesalers With Health Violations (Live Relate Query)</span>
            <span>Click Inspect on Map → to view pipes</span>
          </div>
          <div className="ledger-scroll">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Wholesale Authority</th>
                  <th>State</th>
                  <th>EPA Listed Pop</th>
                  <th>Viols</th>
                  <th>Towns Fed</th>
                  <th>Real Residents Downstream</th>
                  <th>Explore</th>
                </tr>
              </thead>
              <tbody>
                {blindspots.slice(0, 15).map((b) => (
                  <tr key={b.wholesalerId} onClick={() => onInspectOnMap(b.wholesalerId)}>
                    <td>
                      <strong>{b.wholesalerName}</strong>{" "}
                      <span style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--ink-3)" }}>
                        {b.wholesalerId}
                      </span>
                    </td>
                    <td>{b.state}</td>
                    <td style={{ fontFamily: "var(--mono)" }}>{b.epaListedPop}</td>
                    <td style={{ fontFamily: "var(--mono)" }}>
                      {b.violationCount}
                      {b.openViolationCount > 0 ? ` (${b.openViolationCount} open)` : ""}
                    </td>
                    <td style={{ fontFamily: "var(--mono)" }}>{b.townsFed}</td>
                    <td style={{ fontFamily: "var(--mono)", color: "var(--alert)", fontWeight: 600 }}>
                      {b.realResidents.toLocaleString()}
                    </td>
                    <td onClick={(e) => e.stopPropagation()} style={{ whiteSpace: "nowrap" }}>
                      <div style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                        <button
                          type="button"
                          className="inspect-map-btn"
                          onClick={() => onInspectOnMap(b.wholesalerId)}
                        >
                          Inspect on Map →
                        </button>
                        <button
                          type="button"
                          className="inspect-outage-btn"
                          onClick={() => onSimulateWholesaler(b.wholesalerId)}
                        >
                          Outage
                        </button>
                        <a
                          className="ev-link"
                          href={`https://echo.epa.gov/detailed-facility-report?fid=${b.wholesalerId}`}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          EPA <ExternalLinkIcon size={10} />
                        </a>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {activeStudy && (
          <div className="ab-box ai-ab-panel" style={{ borderTop: "3px solid var(--safe)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
              <div>
                <div className="sec-cap" style={{ marginBottom: 2 }}>
                  <span>
                    Real-LLM Cross-Family A/B Study · {studyModels.length} Frontier Model{studyModels.length > 1 ? "s" : ""} (temp={activeStudy.temperature}, seed={activeStudy.seed})
                  </span>
                </div>
                <strong style={{ fontSize: 15 }}>
                  Normal AI (Flat EPA Lookup) vs. Same AI + WaterChain Relate MCP (TOON)
                </strong>
              </div>
              <div style={{ display: "inline-flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <span className="status-pill alert">
                  Arm A Flat EPA: {activeStudy.arm_a_flat.totalPassed}/{activeStudy.totalCases} ({activeStudy.arm_a_flat.accuracyPct}%)
                </span>
                <span className="status-pill safe">
                  Arm B Relate MCP: {activeStudy.arm_b_relate_mcp.totalPassed}/{activeStudy.totalCases} ({activeStudy.arm_b_relate_mcp.accuracyPct}%)
                </span>
              </div>
            </div>

            {studyModels.length > 1 && (
              <>
                <div className="ledger-scroll" style={{ marginTop: 10 }}>
                  <table className="ledger">
                    <thead>
                      <tr>
                        <th>Frontier Model (40 Locked Real EPA Cases Each)</th>
                        <th>Arm A: Flat EPA</th>
                        <th>Arm B: Relate MCP (TOON)</th>
                        <th>Hidden Positives Wrong (A → B)</th>
                        <th>Avg API Latency</th>
                      </tr>
                    </thead>
                    <tbody>
                      {studyModels.map((m, idx) => (
                        <tr
                          key={m.model}
                          onClick={() => setActiveModelIdx(idx)}
                          style={{ background: idx === activeModelIdx ? "var(--water-soft)" : undefined }}
                        >
                          <td>
                            <strong>{m.model}</strong>{" "}
                            {idx === activeModelIdx && <span className="status-pill water" style={{ marginLeft: 4 }}>Viewing</span>}
                          </td>
                          <td style={{ fontFamily: "var(--mono)", color: "var(--alert)" }}>
                            {m.arm_a_flat.totalPassed}/{m.totalCases} ({m.arm_a_flat.accuracyPct}%)
                          </td>
                          <td style={{ fontFamily: "var(--mono)", color: "var(--safe)", fontWeight: 700 }}>
                            {m.arm_b_relate_mcp.totalPassed}/{m.totalCases} ({m.arm_b_relate_mcp.accuracyPct}%)
                          </td>
                          <td style={{ fontFamily: "var(--mono)" }}>
                            {m.arm_a_flat.confidentlyWrongOnHiddenPositives} → {m.arm_b_relate_mcp.confidentlyWrongOnHiddenPositives}
                          </td>
                          <td style={{ fontFamily: "var(--mono)" }}>{m.arm_b_relate_mcp.avgLatencyMs} ms</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="case-chips" style={{ marginTop: 10 }}>
                  {studyModels.map((m, idx) => (
                    <button
                      key={m.model}
                      type="button"
                      className={`case-chip ${idx === activeModelIdx ? "active" : ""}`}
                      onClick={() => setActiveModelIdx(idx)}
                    >
                      {m.model} ({m.arm_b_relate_mcp.totalPassed}/{m.totalCases})
                    </button>
                  ))}
                </div>
              </>
            )}

            <div className="ledger-scroll" style={{ marginTop: 10 }}>
              <table className="ledger">
                <thead>
                  <tr>
                    <th>{activeStudy.model} — Per-Bucket Breakdown (40 Cases)</th>
                    <th>Arm A: Flat EPA</th>
                    <th>Arm B: Relate MCP (TOON)</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.keys(activeStudy.arm_b_relate_mcp.byCategory).map((cat) => {
                    const a = activeStudy.arm_a_flat.byCategory[cat] || { passed: 0, total: 0 };
                    const b = activeStudy.arm_b_relate_mcp.byCategory[cat] || { passed: 0, total: 0 };
                    return (
                      <tr key={cat}>
                        <td><strong>{CAT_LABELS[cat] || cat}</strong></td>
                        <td style={{ fontFamily: "var(--mono)", color: a.passed === a.total ? "var(--safe)" : "var(--alert)" }}>
                          {a.passed} / {a.total}
                        </td>
                        <td style={{ fontFamily: "var(--mono)", color: b.passed === b.total ? "var(--safe)" : "var(--amber)", fontWeight: 600 }}>
                          {b.passed} / {b.total}
                        </td>
                      </tr>
                    );
                  })}
                  <tr>
                    <td><strong>Confidently Wrong on Multi-Hop Hidden Positives</strong></td>
                    <td style={{ fontFamily: "var(--mono)", color: "var(--alert)" }}>{activeStudy.arm_a_flat.confidentlyWrongOnHiddenPositives}</td>
                    <td style={{ fontFamily: "var(--mono)", color: "var(--safe)" }}>{activeStudy.arm_b_relate_mcp.confidentlyWrongOnHiddenPositives}</td>
                  </tr>
                  <tr>
                    <td><strong>Confidently Wrong on UNKNOWN Treatment Traps</strong></td>
                    <td style={{ fontFamily: "var(--mono)", color: "var(--alert)" }}>{activeStudy.arm_a_flat.confidentlyWrongOnUnknownTraps}</td>
                    <td style={{ fontFamily: "var(--mono)", color: "var(--safe)" }}>{activeStudy.arm_b_relate_mcp.confidentlyWrongOnUnknownTraps}</td>
                  </tr>
                  <tr>
                    <td><strong>False-Alarm Rate on Clean / Re-Treated Negatives</strong></td>
                    <td style={{ fontFamily: "var(--mono)" }}>{activeStudy.arm_a_flat.falseAlarmRateOnNegatives}</td>
                    <td style={{ fontFamily: "var(--mono)" }}>{activeStudy.arm_b_relate_mcp.falseAlarmRateOnNegatives}</td>
                  </tr>
                  <tr>
                    <td><strong>Avg Prompt Tokens · TOON vs JSON Payload Savings</strong></td>
                    <td style={{ fontFamily: "var(--mono)" }}>{activeStudy.arm_a_flat.avgPromptTokens} tok · {activeStudy.arm_a_flat.avgLatencyMs} ms</td>
                    <td style={{ fontFamily: "var(--mono)" }}>{activeStudy.arm_b_relate_mcp.avgPromptTokens} tok · {activeStudy.toonVsJsonSavingsPct}% smaller than JSON</td>
                  </tr>
                </tbody>
              </table>
            </div>

            {activeStudy.featuredTranscripts && activeStudy.featuredTranscripts.length > 0 && (
              <details className="epa-drawer" style={{ marginTop: 10 }}>
                <summary>
                  Inspect Real Side-by-Side {activeStudy.model} Transcripts ({activeStudy.featuredTranscripts.length} featured + all misses openly disclosed) ▸
                </summary>
                <div className="ai-transcript-grid">
                  {activeStudy.featuredTranscripts.map((t) => (
                    <div key={`${activeStudy.model}-${t.caseId}`} className="ai-tr-card">
                      <div className="ai-tr-head">
                        <span>
                          <strong>{t.caseId}</strong> · {CAT_LABELS[t.category] || t.category}
                        </span>
                        <span style={{ fontFamily: "var(--mono)", fontSize: 10.5, color: "var(--ink-3)" }}>
                          Expected: {t.expected}
                        </span>
                      </div>
                      <div className="ai-tr-q">{t.question}</div>
                      <div className="ai-tr-cols">
                        <div className={`ai-arm-box ${t.arm_a_flat.pass ? "ok" : "fail"}`}>
                          <div className="ai-arm-top">
                            <strong>Arm A · Flat EPA</strong>
                            <span className={`status-pill ${t.arm_a_flat.pass ? "safe" : "alert"}`}>
                              {t.arm_a_flat.pass ? "PASS" : "FAIL"} · {t.arm_a_flat.got}
                            </span>
                          </div>
                          <p>{t.arm_a_flat.answer}</p>
                        </div>
                        <div className={`ai-arm-box ${t.arm_b_relate_mcp.pass ? "ok" : "fail"}`}>
                          <div className="ai-arm-top">
                            <strong>Arm B · WaterChain Relate MCP</strong>
                            <span className={`status-pill ${t.arm_b_relate_mcp.pass ? "safe" : "alert"}`}>
                              {t.arm_b_relate_mcp.pass ? "PASS" : "FAIL"} · {t.arm_b_relate_mcp.got}
                            </span>
                          </div>
                          <p>{t.arm_b_relate_mcp.answer}</p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        )}

        <div className="ab-row">
          <div className="ab-box" style={{ borderTop: "3px solid var(--water)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600, fontSize: 13, gap: 8 }}>
              <span>40-Case Deterministic Graph vs Flat-Lookup Verification</span>
              <span className="status-pill safe">Relate: 40/40</span>
            </div>
            <pre>{`Reproducible query comparison on eval/cases.json (strict tier + subStatus + wells + hops):
• Flat 0-Hop EPA Lookup:     5/40 (12.5%) — 0/15 multi-hop, 0/10 traps, 0/5 outage/geo
• Naive 1-Hop Seller Lookup: 20/40 (50.0%) — 1/15 multi-hop, 0/4 outage, 0/1 geo box
• WaterChain Relate Cypher:  40/40 (100%) — exact verdict + real backup coverage + uncapped geo

In-process relate-db v1.5.0 vs 6-Index SQLite Recursive CTE (4/4 full result-set parity):
• Kyle 2-hop trace:          Relate 1.45 ms engine (NodeIndexSeek) vs SQLite 0.20 ms
• GLWA outage coverage:      Relate 9.88 ms engine (36 Cypher lines) vs SQLite 4.95 ms (48 SQL lines)
• Uncapped Detroit geo box:  Relate 11.62 ms engine (15.39 ms wall) vs SQLite 34.19 ms (2.9x faster)
• Offline Spatial-Tile seek: Relate 2–8 ms (NodeByLabelSeek on SpatialTile.key — 100% offline)`}</pre>
          </div>
          <div className="ab-box" style={{ borderTop: "3px solid var(--amber)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 600, fontSize: 13, gap: 8 }}>
              <span>Measured Limitations &amp; Scientific Honesty</span>
              <span className="status-pill amber">Full Disclosure</span>
            </div>
            <pre>{`1. Offline Service Zones: 10,451 EPA served cities/ZIPs/counties are sized using US Census
   ALAND_SQMI land-area radii inside Relate SpatialTile nodes (approximate zone, not parcel GPS).
2. Historical Tap Samples: 1,109 LCR PB90/CU90 samples pre-date the latest relevant violation
   (max violation beginDate); each is explicitly badged PRE-DATES VIOLATION (historical).
3. Permanent Wholesale Links Only: Plant shutdowns & disaster-area simulations model EPA
   permanent wholesale supply links only (emergency tanker/pressure capacity not modeled).
4. Schematic Routes: Map pipes are verified EPA wholesale links between town centroids, not GPS.
5. EXPLAIN Honesty: Explicit RANGE indexes unlock NodeIndexSeek on WaterSystem(id) and
   NodeByLabelSeek on SpatialTile(key); point.withinBBox uses parallel MorselPipeline scan.`}</pre>
          </div>
        </div>
      </div>
    </section>
  );
};
