import React, { useEffect, useState } from "react";
import type { BlindspotRow } from "../types";
import { ExternalLinkIcon } from "../icons/InfraIcons";

interface SciArmSummary {
  strictPass: number;
  totalCases: number;
  strictAccuracyPct: number;
  strictWilson95CI: [number, number];
  coreVerdictPct: number;
  coreWilson95CI: [number, number];
  chemistryAndTemporalPct: number;
  nsfFilterAccuracyPct: number;
  zeroHallucinationPct: number;
  avgPromptTokens: number;
  avgLatencyMs: number;
  byStratum: Record<
    string,
    { strictPassed: number; corePassed: number; total: number; strictWilson95CI: [number, number] }
  >;
  failureTaxonomy: Record<string, number>;
  misses: { caseId: string; stratum: string; expected: string; got: string; failures: string[]; answer: string }[];
}

interface SciArmTranscript {
  strictPass: boolean;
  dims: { core: boolean; nuance: boolean; filter: boolean; noHallucination: boolean };
  failures: string[];
  got: string;
  answer: string;
  promptTokens: number;
  latencyMs: number;
}

interface SciTranscript {
  caseId: string;
  stratum: string;
  pwsid?: string | null;
  question: string;
  expected: string;
  arm1_flat_epa: SciArmTranscript;
  arm2_raw_relate: SciArmTranscript;
  arm3_domain_mcp: SciArmTranscript;
}

interface PairedStat {
  deltaPct: number;
  pairedSePct: number;
  mcnemarB: number;
  mcnemarC: number;
  mcnemarExactP: number;
}

interface SciModelResult {
  provider: string;
  model: string;
  family?: string;
  temperature: number;
  seed: number;
  runAtUtc: string;
  totalCases: number;
  toonVsVerboseJsonSavingsPct: number;
  toonVsRawGraphSavingsPct: number;
  arm1_flat_epa: SciArmSummary;
  arm2_raw_relate: SciArmSummary;
  arm3_domain_mcp: SciArmSummary;
  pairedStats: {
    arm1_to_arm2_raw_graph: PairedStat;
    arm2_to_arm3_domain_mcp: PairedStat;
    arm1_to_arm3_full_stack: PairedStat;
  };
  featuredTranscripts: SciTranscript[];
}

interface SciBenchmarkBundle {
  benchmark: string;
  version: number;
  seed: number;
  totalCases: number;
  modelCount: number;
  methodology: string;
  crossModelMeansPct: {
    arm1_flat_epa: number;
    arm2_raw_relate: number;
    arm3_domain_mcp: number;
    gain_a1_to_a2: number;
    gain_a2_to_a3: number;
    gain_a1_to_a3: number;
  };
  models: SciModelResult[];
}

const STRATUM_LABELS: Record<string, string> = {
  direct_violation: "1. Direct Utility Violations (Flat-Solvable)",
  multi_hop_hidden_positive: "2. Multi-Hop Hidden + False-'Y' / Non-Targeted Chemistry",
  targeted_treatment_or_secondary: "3. Chemistry-Verified Targeted Treatment & Supplemental",
  clean_or_self_supplied: "4. Clean Purchased & Major Self-Supplied Cities",
  partial_or_temporal_trap: "5. Partial-Pipe Ambiguity & Pre-Dating Tap-Sample Traps",
  outage_and_geospatial: "6. Multi-Hop Outage SPOF & Geospatial Hazard Boxes",
};

const FAILURE_LABELS: Record<string, string> = {
  missed_multihop_violation: "Missed upstream violation",
  fooled_by_false_y_no_tp: "Fooled by EPA false-'Y' (0 local plants)",
  fooled_by_nontargeted_chemistry: "Fooled by non-targeted chemistry (e.g. UV vs HAA5)",
  missed_predating_tap_sample: "Missed pre-dating tap sample",
  wrong_tap_temporal: "Wrong tap-sample temporal status",
  wrong_chemistry_target_judgment: "Wrong treatment-chemistry match",
  wrong_nsf42_filter_advice: "Wrong NSF-42 pitcher guidance",
  false_alarm_on_mitigated_or_clean: "False alarm on mitigated/clean water",
  overconfident_on_partial_or_unknown: "Overconfident on partial/unknown pipe",
  hallucinated_id: "Hallucinated PWSID / violation ID",
  wrong_outage_counts: "Wrong outage SPOF / backup count",
  wrong_geo_counts: "Wrong geospatial hazard-box count",
  abstained_no_graph: "Abstained (no graph in flat EPA)",
  verdict_mismatch: "Verdict tier/sub-status mismatch",
};

function fmtP(p: number): string {
  if (p < 0.0001) return p.toExponential(1);
  if (p < 0.001) return "<0.001";
  return p.toFixed(3);
}

const NOTABLE_BLINDSPOT_CITIES = [
  { id: "MI0001800", city: "Detroit, MI", pop: "633,218", flat: "0 local SDWA", finding: "GLWA (pop=0) · 3 upstream health viols (Resolved) · 0 backup wholesaler", tone: "alert" },
  { id: "MD0130002", city: "Howard County / Columbia, MD", pop: "286,158", flat: "0 local · EPA 'Y' trap", finding: "False-'Y' flag caught: 0 local treatment plants · upstream Baltimore TTHM", tone: "alert" },
  { id: "TX1010293", city: "Pasadena, TX", pop: "152,000", flat: "0 local SDWA", finding: "1-hop upstream Houston IESWTR notice (Resolved) · untreated pipe", tone: "amber" },
  { id: "NJ2004001", city: "Elizabeth / Liberty, NJ", pop: "134,000", flat: "0 local SDWA", finding: "1-hop upstream Newark Lead & Copper Rule notice (Resolved)", tone: "amber" },
  { id: "NC0392045", city: "Apex, NC", pop: "83,001", flat: "0 local SDWA", finding: "1-hop upstream Cary Revised Total Coliform notice (Resolved)", tone: "amber" },
  { id: "CA3410010", city: "Sacramento (Rosemont), CA", pop: "54,893", flat: "0 local SDWA", finding: "OPEN upstream Lead & Copper notice + local PFOS 13.4 ppt (3.4× 2024 MCL)", tone: "alert" },
  { id: "TX1050002", city: "Kyle, TX", pop: "52,000", flat: "0 local & 0 seller", finding: "2-hop San Marcos TTHM (0.081 vs 0.080 mg/L) hidden behind pop=0 GBRA pipe", tone: "amber" },
  { id: "FL4130871", city: "Miami-Dade, FL", pop: "2,377,460", flat: "0 SDWA PFAS viols", finding: "EPA UCMR 5 PFOS 33.0 ppt & PFOA 14.0 ppt (8.2× EPA 2024 4.0 ppt MCL)", tone: "alert" },
  { id: "WA5371650", city: "Redmond, WA", pop: "163,335", flat: "0 SDWA viols", finding: "EPA UCMR 5 PFAS exceeds 2024 MCL (compliance begins 2029) + Seattle supply", tone: "amber" },
  { id: "GA1210002", city: "College Park, GA", pop: "20,382", flat: "Untested in UCMR 5", finding: "Upstream PFAS blind spot: wholesalers exceed 2024 PFOA/PFOS MCLs + SWTR", tone: "amber" },
];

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
  const [sciBench, setSciBench] = useState<SciBenchmarkBundle | null>(null);
  const [activeModelIdx, setActiveModelIdx] = useState<number>(0);

  useEffect(() => {
    fetch(`${import.meta.env.BASE_URL}data/scientific-benchmark.json`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && Array.isArray(d.models) && d.models.length > 0) setSciBench(d);
      })
      .catch(() => {});
  }, []);

  const studyModels: SciModelResult[] = sciBench?.models || [];
  const activeStudy: SciModelResult | null = studyModels[activeModelIdx] || studyModels[0] || null;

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
            <div className="sec-cap">Zero-Assumption EPA Data</div>
            <div className="num" style={{ color: "var(--safe)" }}>98.1%</div>
            <div className="txt">UNKNOWN verdicts resolved (535 → 10) via 33,746 EPA sdwis.treatment processes, 3,070 Emergency interties, 4,262 inspection findings &amp; 7,289 UCMR 5 PFAS utilities.</div>
          </div>
          <div className="stat-box">
            <div className="sec-cap">Parity Verified</div>
            <div className="num" style={{ color: "var(--safe)" }}>0 Diffs</div>
            <div className="txt">111/111 Native .rl ↔ Browser WASM &amp; 84-case Python↔JS cross-parity checks pass with 0 mismatches.</div>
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
                {blindspots.length === 0 && (
                  <tr>
                    <td colSpan={7} style={{ textAlign: "center", color: "var(--ink-3)", padding: "18px 12px" }}>
                      Running live Relate WASM pop=0 blind-spot audit across 50 states...
                    </td>
                  </tr>
                )}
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

        <div>
          <div className="sec-cap" style={{ marginBottom: 8 }}>
            <span>Surprising Major US Communities Hidden in Flat EPA Tables (10 Cities · 9 States)</span>
            <span>Click any city to trace live on the map</span>
          </div>
          <div className="ledger-scroll">
            <table className="ledger">
              <thead>
                <tr>
                  <th>US City / Utility</th>
                  <th>Residents</th>
                  <th>What Flat EPA Shows</th>
                  <th>What WaterChain Relate Graph Uncovers</th>
                  <th>Explore</th>
                </tr>
              </thead>
              <tbody>
                {NOTABLE_BLINDSPOT_CITIES.map((c) => (
                  <tr key={c.id} onClick={() => onInspectOnMap(c.id)}>
                    <td>
                      <strong>{c.city}</strong>{" "}
                      <span style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--ink-3)" }}>{c.id}</span>
                    </td>
                    <td style={{ fontFamily: "var(--mono)" }}>{c.pop}</td>
                    <td>
                      <span className="status-pill water">{c.flat}</span>
                    </td>
                    <td style={{ fontSize: 12.2 }}>{c.finding}</td>
                    <td onClick={(e) => e.stopPropagation()} style={{ whiteSpace: "nowrap" }}>
                      <button type="button" className="inspect-map-btn" onClick={() => onInspectOnMap(c.id)}>
                        Trace on Map →
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {sciBench && activeStudy && (
          <div className="ab-box ai-ab-panel" style={{ borderTop: "3px solid var(--safe)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 8 }}>
              <div>
                <div className="sec-cap" style={{ marginBottom: 2 }}>
                  <span>
                    Leak-Free 3-Arm Scientific Benchmark · N={sciBench.totalCases} Stratified Random (25 US States · Seed={sciBench.seed}) · {studyModels.length} Models
                  </span>
                </div>
                <strong style={{ fontSize: 15 }}>
                  Arm 1 (Flat EPA) vs. Arm 2 (Raw Relate Graph — Zero Pre-Computed Verdicts) vs. Arm 3 (WaterChain Domain MCP TOON)
                </strong>
              </div>
              <div style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                <span className="status-pill alert">
                  Mean Arm 1: {sciBench.crossModelMeansPct.arm1_flat_epa}%
                </span>
                <span className="status-pill water">
                  Mean Arm 2 (Raw Graph): {sciBench.crossModelMeansPct.arm2_raw_relate}%
                </span>
                <span className="status-pill safe">
                  Mean Arm 3 (Domain MCP): {sciBench.crossModelMeansPct.arm3_domain_mcp}%
                </span>
              </div>
            </div>

            <div className="audit-explainer-box" style={{ marginTop: 8, fontSize: 12, padding: "8px 12px" }}>
              <strong>Scientific Protocol (zero answer leakage):</strong> Arm 1 gives a realistic single-PWSID flat EPA table and allows honest abstention.
              Arm 2 supplies <strong>raw Relate Cypher graph facts ONLY</strong> (pipes, plant counts, raw EPA chemical processes, raw violation &amp; tap-sample dates —
              <em>no</em> pre-computed verdict, chemistry match, or temporal badge), forcing each LLM to reason directly over graph topology and water chemistry.
              Arm 3 supplies WaterChain&apos;s compact Domain MCP (<code>--mode toon</code>, <strong>{activeStudy.toonVsVerboseJsonSavingsPct}% smaller than JSON</strong>).
              Strict pass requires all 4 dimensions simultaneously: Core Verdict + Chemistry/Temporal Nuance + NSF-42 Filter Accuracy + Zero Hallucinated IDs.
            </div>

            <div className="ledger-scroll" style={{ marginTop: 10 }}>
              <table className="ledger">
                <thead>
                  <tr>
                    <th>Model Family (N={sciBench.totalCases} × 3 Arms)</th>
                    <th>Arm 1: Flat EPA (95% CI)</th>
                    <th>Arm 2: Raw Relate Graph (95% CI)</th>
                    <th>Arm 3: Domain MCP TOON (95% CI)</th>
                    <th>Raw Graph Δ (A1→A2)</th>
                    <th>Domain MCP Δ (A2→A3)</th>
                  </tr>
                </thead>
                <tbody>
                  {studyModels.map((m, idx) => {
                    const p12 = m.pairedStats.arm1_to_arm2_raw_graph;
                    const p23 = m.pairedStats.arm2_to_arm3_domain_mcp;
                    return (
                      <tr
                        key={m.model}
                        onClick={() => setActiveModelIdx(idx)}
                        style={{ background: idx === activeModelIdx ? "var(--water-soft)" : undefined }}
                      >
                        <td>
                          <strong>{m.model}</strong>{" "}
                          {m.family && <span style={{ fontSize: 11, color: "var(--ink-3)" }}>({m.family})</span>}
                          {idx === activeModelIdx && (
                            <span className="status-pill water" style={{ marginLeft: 6 }}>Inspecting</span>
                          )}
                        </td>
                        <td style={{ fontFamily: "var(--mono)", color: "var(--alert)" }}>
                          {m.arm1_flat_epa.strictAccuracyPct}%{" "}
                          <span style={{ fontSize: 10.5, color: "var(--ink-3)" }}>
                            [{m.arm1_flat_epa.strictWilson95CI[0]}–{m.arm1_flat_epa.strictWilson95CI[1]}]
                          </span>
                        </td>
                        <td style={{ fontFamily: "var(--mono)", color: "var(--water)", fontWeight: 600 }}>
                          {m.arm2_raw_relate.strictAccuracyPct}%{" "}
                          <span style={{ fontSize: 10.5, color: "var(--ink-3)" }}>
                            [{m.arm2_raw_relate.strictWilson95CI[0]}–{m.arm2_raw_relate.strictWilson95CI[1]}]
                          </span>
                        </td>
                        <td style={{ fontFamily: "var(--mono)", color: "var(--safe)", fontWeight: 700 }}>
                          {m.arm3_domain_mcp.strictAccuracyPct}%{" "}
                          <span style={{ fontSize: 10.5, color: "var(--ink-3)" }}>
                            [{m.arm3_domain_mcp.strictWilson95CI[0]}–{m.arm3_domain_mcp.strictWilson95CI[1]}]
                          </span>
                        </td>
                        <td style={{ fontFamily: "var(--mono)", fontSize: 11.5 }}>
                          +{p12.deltaPct}% ± {p12.pairedSePct}%{" "}
                          <span style={{ color: "var(--ink-3)" }}>(p={fmtP(p12.mcnemarExactP)})</span>
                        </td>
                        <td style={{ fontFamily: "var(--mono)", fontSize: 11.5 }}>
                          {p23.deltaPct >= 0 ? "+" : ""}
                          {p23.deltaPct}% ± {p23.pairedSePct}%{" "}
                          <span style={{ color: "var(--ink-3)" }}>(p={fmtP(p23.mcnemarExactP)})</span>
                        </td>
                      </tr>
                    );
                  })}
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
                  {m.model} · A2 {m.arm2_raw_relate.strictPass}/{m.totalCases} → A3 {m.arm3_domain_mcp.strictPass}/{m.totalCases}
                </button>
              ))}
            </div>

            <div className="ledger-scroll" style={{ marginTop: 10 }}>
              <table className="ledger">
                <thead>
                  <tr>
                    <th>{activeStudy.model} — 4-Dimension &amp; 6-Stratum Breakdown (N={activeStudy.totalCases})</th>
                    <th>Arm 1 · Flat EPA</th>
                    <th>Arm 2 · Raw Relate Graph</th>
                    <th>Arm 3 · Domain MCP (TOON)</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td><strong>Strict Composite Pass (All 4 Dimensions)</strong></td>
                    <td style={{ fontFamily: "var(--mono)", color: "var(--alert)" }}>
                      {activeStudy.arm1_flat_epa.strictPass}/{activeStudy.totalCases} ({activeStudy.arm1_flat_epa.strictAccuracyPct}%)
                    </td>
                    <td style={{ fontFamily: "var(--mono)", color: "var(--water)", fontWeight: 600 }}>
                      {activeStudy.arm2_raw_relate.strictPass}/{activeStudy.totalCases} ({activeStudy.arm2_raw_relate.strictAccuracyPct}%)
                    </td>
                    <td style={{ fontFamily: "var(--mono)", color: "var(--safe)", fontWeight: 700 }}>
                      {activeStudy.arm3_domain_mcp.strictPass}/{activeStudy.totalCases} ({activeStudy.arm3_domain_mcp.strictAccuracyPct}%)
                    </td>
                  </tr>
                  <tr>
                    <td>Dim 1 · Core Verdict / Outage / Hazard Math</td>
                    <td style={{ fontFamily: "var(--mono)" }}>{activeStudy.arm1_flat_epa.coreVerdictPct}%</td>
                    <td style={{ fontFamily: "var(--mono)" }}>{activeStudy.arm2_raw_relate.coreVerdictPct}%</td>
                    <td style={{ fontFamily: "var(--mono)", fontWeight: 600 }}>{activeStudy.arm3_domain_mcp.coreVerdictPct}%</td>
                  </tr>
                  <tr>
                    <td>Dim 2 · EPA Chemistry &amp; Tap-Sample Temporal Nuance</td>
                    <td style={{ fontFamily: "var(--mono)" }}>{activeStudy.arm1_flat_epa.chemistryAndTemporalPct}%</td>
                    <td style={{ fontFamily: "var(--mono)" }}>{activeStudy.arm2_raw_relate.chemistryAndTemporalPct}%</td>
                    <td style={{ fontFamily: "var(--mono)", fontWeight: 600 }}>{activeStudy.arm3_domain_mcp.chemistryAndTemporalPct}%</td>
                  </tr>
                  <tr>
                    <td>Dim 3 · NSF-42 Filter Accuracy</td>
                    <td style={{ fontFamily: "var(--mono)" }}>{activeStudy.arm1_flat_epa.nsfFilterAccuracyPct}%</td>
                    <td style={{ fontFamily: "var(--mono)" }}>{activeStudy.arm2_raw_relate.nsfFilterAccuracyPct}%</td>
                    <td style={{ fontFamily: "var(--mono)", fontWeight: 600 }}>{activeStudy.arm3_domain_mcp.nsfFilterAccuracyPct}%</td>
                  </tr>
                  <tr>
                    <td>Dim 4 · Zero Hallucinated PWSID / Violation IDs</td>
                    <td style={{ fontFamily: "var(--mono)" }}>{activeStudy.arm1_flat_epa.zeroHallucinationPct}%</td>
                    <td style={{ fontFamily: "var(--mono)" }}>{activeStudy.arm2_raw_relate.zeroHallucinationPct}%</td>
                    <td style={{ fontFamily: "var(--mono)", fontWeight: 600 }}>{activeStudy.arm3_domain_mcp.zeroHallucinationPct}%</td>
                  </tr>
                  {Object.keys(STRATUM_LABELS).map((st) => {
                    const s1 = activeStudy.arm1_flat_epa.byStratum[st] || { strictPassed: 0, total: 10 };
                    const s2 = activeStudy.arm2_raw_relate.byStratum[st] || { strictPassed: 0, total: 10 };
                    const s3 = activeStudy.arm3_domain_mcp.byStratum[st] || { strictPassed: 0, total: 10 };
                    return (
                      <tr key={st}>
                        <td><strong>{STRATUM_LABELS[st]}</strong></td>
                        <td style={{ fontFamily: "var(--mono)", color: s1.strictPassed === s1.total ? "var(--safe)" : "var(--alert)" }}>
                          {s1.strictPassed} / {s1.total}
                        </td>
                        <td style={{ fontFamily: "var(--mono)", color: s2.strictPassed === s2.total ? "var(--safe)" : "var(--water)", fontWeight: 600 }}>
                          {s2.strictPassed} / {s2.total}
                        </td>
                        <td style={{ fontFamily: "var(--mono)", color: s3.strictPassed === s3.total ? "var(--safe)" : "var(--amber)", fontWeight: 700 }}>
                          {s3.strictPassed} / {s3.total}
                        </td>
                      </tr>
                    );
                  })}
                  <tr>
                    <td><strong>Avg Prompt Tokens · Payload Size Savings</strong></td>
                    <td style={{ fontFamily: "var(--mono)" }}>{activeStudy.arm1_flat_epa.avgPromptTokens} tok</td>
                    <td style={{ fontFamily: "var(--mono)" }}>{activeStudy.arm2_raw_relate.avgPromptTokens} tok (raw graph JSON)</td>
                    <td style={{ fontFamily: "var(--mono)", color: "var(--safe)" }}>
                      {activeStudy.arm3_domain_mcp.avgPromptTokens} tok ({activeStudy.toonVsVerboseJsonSavingsPct}% smaller than JSON)
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            {Object.keys(activeStudy.arm2_raw_relate.failureTaxonomy || {}).length > 0 && (
              <div style={{ marginTop: 10, fontSize: 12 }}>
                <div className="sec-cap" style={{ marginBottom: 4 }}>
                  <span>Where {activeStudy.model} Still Struggles on Raw Relate Graph (Arm 2 Failure Taxonomy)</span>
                </div>
                <div className="case-chips">
                  {Object.entries(activeStudy.arm2_raw_relate.failureTaxonomy).map(([k, count]) => (
                    <span key={k} className="status-pill amber">
                      {FAILURE_LABELS[k] || k}: {count}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {activeStudy.featuredTranscripts && activeStudy.featuredTranscripts.length > 0 && (
              <details className="epa-drawer" style={{ marginTop: 10 }}>
                <summary>
                  Inspect Real 3-Arm {activeStudy.model} Transcripts ({activeStudy.featuredTranscripts.length} featured + every Arm 3 miss openly disclosed) ▸
                </summary>
                <div className="ai-transcript-grid">
                  {activeStudy.featuredTranscripts.map((t) => (
                    <div key={`${activeStudy.model}-${t.caseId}`} className="ai-tr-card">
                      <div className="ai-tr-head">
                        <span>
                          <strong>{t.caseId}</strong> · {STRATUM_LABELS[t.stratum] || t.stratum}
                        </span>
                        <span style={{ fontFamily: "var(--mono)", fontSize: 10.5, color: "var(--ink-3)" }}>
                          Truth: {t.expected}
                        </span>
                      </div>
                      <div className="ai-tr-q">{t.question}</div>
                      <div className="ai-tr-cols ai-tr-cols-3">
                        <div className={`ai-arm-box ${t.arm1_flat_epa.strictPass ? "ok" : "fail"}`}>
                          <div className="ai-arm-top">
                            <strong>Arm 1 · Flat EPA</strong>
                            <span className={`status-pill ${t.arm1_flat_epa.strictPass ? "safe" : "alert"}`}>
                              {t.arm1_flat_epa.strictPass ? "4/4 PASS" : "FAIL"}
                            </span>
                          </div>
                          <div style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--ink-3)", marginBottom: 4 }}>
                            {t.arm1_flat_epa.got}
                          </div>
                          <p>{t.arm1_flat_epa.answer}</p>
                        </div>
                        <div className={`ai-arm-box ${t.arm2_raw_relate.strictPass ? "ok" : "fail"}`}>
                          <div className="ai-arm-top">
                            <strong>Arm 2 · Raw Relate Graph</strong>
                            <span className={`status-pill ${t.arm2_raw_relate.strictPass ? "safe" : "alert"}`}>
                              {t.arm2_raw_relate.strictPass ? "4/4 PASS" : "FAIL"}
                            </span>
                          </div>
                          <div style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--ink-3)", marginBottom: 4 }}>
                            {t.arm2_raw_relate.got}
                          </div>
                          <p>{t.arm2_raw_relate.answer}</p>
                        </div>
                        <div className={`ai-arm-box ${t.arm3_domain_mcp.strictPass ? "ok" : "fail"}`}>
                          <div className="ai-arm-top">
                            <strong>Arm 3 · Domain MCP (TOON)</strong>
                            <span className={`status-pill ${t.arm3_domain_mcp.strictPass ? "safe" : "alert"}`}>
                              {t.arm3_domain_mcp.strictPass ? "4/4 PASS" : "FAIL"}
                            </span>
                          </div>
                          <div style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--ink-3)", marginBottom: 4 }}>
                            {t.arm3_domain_mcp.got}
                          </div>
                          <p>{t.arm3_domain_mcp.answer}</p>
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
            <pre>{`Reproducible query comparison on eval/cases.json (EPA sdwis.treatment chemistry-verified):
• Flat 0-Hop EPA Lookup:     5/40 (12.5%) — misses 19/19 multi-hop, 5/5 outage/geo
• Naive 1-Hop Seller Lookup: 14/40 (35.0%) — misses 2-5 hop chains, false-'Y', non-targeted TP
• WaterChain Relate Cypher:  40/40 (100%) — chemistry-verified verdict + backup coverage + uncapped geo

In-process relate-db v1.5.0 vs 6-Index SQLite Recursive CTE (4/4 full result-set parity):
• Kyle 2-hop trace:          Relate 2.61 ms engine (NodeIndexSeek) vs SQLite 0.53 ms
• GLWA outage coverage:      Relate 18.09 ms engine (36 Cypher lines) vs SQLite 11.88 ms (48 SQL lines)
• Uncapped Detroit geo box:  Relate 20.01 ms engine (24.85 ms wall) vs SQLite 48.77 ms (2.0x faster)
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
