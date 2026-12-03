import type { TraceResult } from "../types";
import { buildActionPlan } from "./recommendations";

export interface UtilityEmailDraft {
  subject: string;
  body: string;
  mailtoHref: string;
  gmailHref: string;
  outlookHref: string;
}

/** Normalize US EPA phone numbers into RFC 3966 E.164 `tel:+1XXXXXXXXXX` + clean display `(XXX) XXX-XXXX`. */
export function formatUsPhone(raw: string | null | undefined): { telHref: string; display: string } | null {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length === 10) {
    return {
      telHref: `tel:+1${digits}`,
      display: `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`,
    };
  }
  if (digits.length === 11 && digits.startsWith("1")) {
    const d10 = digits.slice(1);
    return {
      telHref: `tel:+${digits}`,
      display: `(${d10.slice(0, 3)}) ${d10.slice(3, 6)}-${d10.slice(6)}`,
    };
  }
  if (digits.length >= 7) {
    return { telHref: `tel:${digits}`, display: String(raw || "").trim() };
  }
  return null;
}

export function buildUtilityEmail(trace: TraceResult): UtilityEmailDraft {
  const t = trace.target;
  const pIdx = trace.verdict.primaryChainIndex;
  const topChain =
    (pIdx != null && trace.upstreamChains[pIdx]?.violations?.length ? trace.upstreamChains[pIdx] : null) ||
    trace.upstreamChains.find((c) => c.violations.length > 0);
  const pfasNote =
    t.pfasAbove2024Mcl && t.pfasSummary
      ? `\n\nSeparately, EPA UCMR 5 records list ${t.pfasSummary} (above EPA's April 2024 final PFAS MCL). What PFAS treatment timeline is planned ahead of 2029?`
      : "";
  let subject = pfasNote
    ? `PFAS & Consumer Confidence Report inquiry — ${t.name} (${t.id})`
    : `Request for latest Consumer Confidence Report — ${t.name} (${t.id})`;
  let body = `Hello ${t.name} Water Department,\n\nCould you please share the most recent annual Consumer Confidence Report (CCR) and tap-water test results for ${t.name} (${t.id})?${pfasNote}\n\nThank you.`;

  if (trace.verdict.tier === "DIRECT_VIOLATION" && trace.directViolations.length > 0) {
    const v = trace.directViolations[0];
    const statusPhrase = v.isOpen
      ? "currently marked OPEN/UNADDRESSED in EPA records"
      : `marked Resolved by regulators (RTC: ${v.rtcDate || "on file"})`;
    subject = `${v.isOpen ? "Active" : "Follow-up on Resolved"} EPA Violation ${v.violationId} (${v.contaminant}) — ${t.name} (${t.id})`;
    body =
      `Hello ${t.name} Water Department,\n\n` +
      `Public EPA SDWA records (${trace.submissionQuarter}) list Violation ID ${v.violationId} ` +
      `(${v.contaminant}, begin date ${v.beginDate}), which is ${statusPhrase} for ${t.name} (${t.id}).\n\n` +
      `Could you share ${v.isOpen ? "whether any active advisory applies and your current remediation timeline" : `the latest post-resolution sampling results confirming ${v.contaminant} remains below EPA limits`}, plus your current Consumer Confidence Report?${pfasNote}\n\nThank you.`;
  } else if (topChain) {
    const v = topChain.violations[0];
    const route = topChain.chainNodes.map((n) => `${n.name} (${n.id})`).join(" -> ");
    const statusPhrase = v.isOpen ? "currently OPEN/UNADDRESSED" : `marked Resolved (RTC: ${v.rtcDate || "on file"})`;
    subject = `Water quality & latest ${v.contaminant} test inquiry — ${t.name} (${t.id})`;
    body =
      `Hello ${t.name} Water Department,\n\n` +
      `I reviewed official US EPA SDWA public records (${trace.submissionQuarter}). ` +
      `EPA facility records trace a wholesale water connection along:\n  ${route}\n\n` +
      `Upstream supplier ${topChain.upstreamName} (${topChain.upstreamId}) has EPA Violation ID ${v.violationId} ` +
      `(${v.contaminant}, ${v.category}, begin date ${v.beginDate}, ${statusPhrase}).\n\n` +
      `Official EPA verification links:\n` +
      `- Local EPA ECHO Report: https://echo.epa.gov/detailed-facility-report?fid=${t.id}\n` +
      `- Upstream Violations JSON: https://data.epa.gov/efservice/VIOLATION/PWSID/${topChain.upstreamId}/JSON\n\n` +
      `Could you please share:\n` +
      `1. ${v.isOpen ? `Whether any active advisory applies and the latest local tap reading for ${v.contaminant}` : `The latest post-cleanup local tap-water test result for ${v.contaminant} in ${t.name} (${t.id})`}?\n` +
      `2. Whether ${t.name} applies treatment specifically targeting ${v.contaminant} on purchased water from this connection?\n` +
      `3. A copy or link to the latest Consumer Confidence Report (CCR)?${pfasNote}\n\n` +
      `Thank you for your time.`;
  }

  // RFC 6068 CRLF line endings + safe length guard (< 1800 encoded chars) for Outlook/Windows Mail compatibility
  const crlfBody = body.replace(/\r?\n/g, "\r\n");
  const encSubject = encodeURIComponent(subject);
  let mailtoBody = crlfBody;
  let mailtoHref = `mailto:?subject=${encSubject}&body=${encodeURIComponent(mailtoBody)}`;
  if (mailtoHref.length > 1800) {
    const budget = Math.max(240, 1800 - `mailto:?subject=${encSubject}&body=`.length - 60);
    let trimmed = crlfBody;
    while (encodeURIComponent(trimmed).length > budget && trimmed.length > 120) {
      trimmed = trimmed.slice(0, trimmed.length - 40);
    }
    mailtoBody = `${trimmed.trimEnd()}\r\n\r\n[Full details in WaterChain report]`;
    mailtoHref = `mailto:?subject=${encSubject}&body=${encodeURIComponent(mailtoBody)}`;
  }

  const gmailHref = `https://mail.google.com/mail/?view=cm&fs=1&su=${encSubject}&body=${encodeURIComponent(body)}`;
  const outlookHref = `https://outlook.live.com/mail/0/deeplink/compose?subject=${encSubject}&body=${encodeURIComponent(body)}`;

  return {
    subject,
    body,
    mailtoHref,
    gmailHref,
    outlookHref,
  };
}

function esc(s: string): string {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Generates a standalone, replayable Relate Cypher 25 Witness Proof script containing ONLY
 * the minimal nodes, supply pipes, violations, treatment plants, and verification MATCH query
 * required to reproduce this exact trace verdict inside `relate query --database :memory:`.
 */
export function buildWitnessCypherProof(trace: TraceResult): string {
  const t = trace.target;
  const v = trace.verdict;
  const pIdx = v.primaryChainIndex;
  const primaryChain =
    (pIdx != null && trace.upstreamChains[pIdx]) ||
    trace.upstreamChains[0] ||
    null;
  const q = (val: unknown) => JSON.stringify(val ?? "");
  const nodesMap = new Map<string, typeof t>();
  nodesMap.set(t.id, t);
  if (primaryChain) {
    for (const n of primaryChain.chainNodes) nodesMap.set(n.id, n);
  }
  const ascii = (s: string) =>
    String(s || "")
      .replace(/·/g, "|")
      .replace(/[—–]/g, "-")
      .replace(/→/g, "->")
      .replace(/[^\x09\x0A\x0D\x20-\x7E]/g, "");
  const lines: string[] = [
    `// WaterChain Minimal Relate Cypher 25 Witness Proof - ${ascii(t.name)} (${t.id})`,
    `// Generated: ${new Date().toISOString()} | EPA SDWA Snapshot: ${trace.submissionQuarter}`,
    `// SDWA.zip SHA-256: ${trace.sourceHashes["SDWA.zip"] || "4d92d5f46b423742d5fd608257dc63ef666a832d9211199c28434cd8f41dccb0"}`,
    `// Verdict: ${v.tier} / ${v.subStatus} - ${ascii(v.label)}`,
    `// Replay offline in 1 command: relate query --database :memory: < waterchain-witness-${t.id}.cypher`,
    `// Or export full binary .rl proof: waterchain witness ${t.id} --out ${t.id.toLowerCase()}_proof.rl`,
    "",
  ];

  // 1. Minimal WaterSystem nodes along the verdict-driving chain
  for (const n of nodesMap.values()) {
    lines.push(
      `CREATE (:WaterSystem {id: ${q(n.id)}, name: ${q(n.name)}, state: ${q(n.state)}, ` +
        `city: ${q(n.city)}, zip: ${q(n.zip)}, pop: ${Number(n.pop || 0)}, ` +
        `primarySource: ${q(n.primarySource)}, tpCount: ${Number(n.tpCount || 0)}, ` +
        `pfasAbove2024Mcl: ${Boolean(n.pfasAbove2024Mcl)}, ` +
        `treatmentProcesses: ${q(n.treatmentProcesses || "")}});`
    );
  }

  // 2. Minimal permanent [:SUPPLIES] pipe edges along the chain
  if (primaryChain && primaryChain.chainNodes.length >= 2) {
    lines.push("");
    for (let i = 0; i < primaryChain.chainNodes.length - 1; i++) {
      const a = primaryChain.chainNodes[i];
      const b = primaryChain.chainNodes[i + 1];
      const pipe = primaryChain.chainPipes[i];
      const treated = pipe?.buyerTreated || primaryChain.pipeTreatedFlags[i] || "U";
      lines.push(
        `MATCH (a:WaterSystem {id: ${q(a.id)}}), (b:WaterSystem {id: ${q(b.id)}}) ` +
          `CREATE (a)-[:SUPPLIES {buyerTreated: ${q(treated)}, isMutualAid: false, ` +
          `facilityName: ${q(pipe?.facilityName || "WHOLESALE INTERTIE")}}]->(b);`
      );
    }
  }

  // 3. Relevant EPA Violations (direct + primary upstream origin)
  const attachViol = (ownerId: string, vl: (typeof trace.directViolations)[number]) => {
    lines.push(
      `MATCH (w:WaterSystem {id: ${q(ownerId)}}) ` +
        `CREATE (w)-[:HAS_VIOLATION]->(:Violation {id: ${q(`${ownerId}:${vl.violationId}`)}, ` +
        `violationId: ${q(vl.violationId)}, contaminantCode: ${q(vl.contaminantCode)}, ` +
        `contaminant: ${q(vl.contaminant)}, status: ${q(vl.status)}, ` +
        `isOpen: ${Boolean(vl.isOpen)}, beginDate: ${q(vl.beginDate)}, rtcDate: ${q(vl.rtcDate || "")}});`
    );
  };
  if (trace.directViolations.length > 0 || (primaryChain?.violations?.length || 0) > 0) {
    lines.push("");
    for (const vl of trace.directViolations.slice(0, 6)) attachViol(t.id, vl);
    if (primaryChain) {
      for (const vl of primaryChain.violations.slice(0, 6)) attachViol(primaryChain.upstreamId, vl);
    }
  }

  // 4. Verification Query reproducing the exact chain & violations in Relate!
  lines.push(
    "",
    `// Verification query - reproduces the exact supply chain and violations:`,
    `MATCH (target:WaterSystem {id: ${q(t.id)}})`,
    `OPTIONAL MATCH p = (up:WaterSystem)-[r:SUPPLIES*1..5]->(target)`,
    `OPTIONAL MATCH (up)-[:HAS_VIOLATION]->(uv:Violation)`,
    `OPTIONAL MATCH (target)-[:HAS_VIOLATION]->(dv:Violation)`,
    `RETURN target.id AS targetId, target.name AS targetName,`,
    `       [n IN nodes(p) | n.id] AS supplyChain,`,
    `       collect(DISTINCT coalesce(dv.violationId, uv.violationId)) AS citedViolationIds;`
  );

  return ascii(lines.join("\n")) + "\n";
}

export function buildMarkdownEvidenceReport(trace: TraceResult): string {
  const t = trace.target;
  const v = trace.verdict;
  const email = buildUtilityEmail(trace);
  const actionPlan = buildActionPlan(trace);
  const lines = [
    `# WaterChain Verified Evidence Report — ${t.name} (${t.id})`,
    "",
    `- **Generated:** ${new Date().toISOString()}`,
    `- **EPA Snapshot:** US EPA ECHO SDWA ${trace.submissionQuarter}`,
    `- **SDWA.zip SHA-256:** \`${trace.sourceHashes["SDWA.zip"] || "4d92d5f46b423742d5fd608257dc63ef666a832d9211199c28434cd8f41dccb0"}\``,
    `- **System:** ${t.name} (\`${t.id}\`) · ${t.city}, ${t.state} ${t.zip} · Pop: ${t.pop.toLocaleString()} · Primary Source: \`${t.primarySource}\``,
    `- **Official Office Phone:** ${t.officePhone || "Not listed in EPA SDWA"}`,
    `- **Honest 4-Tier Verdict:** \`${v.tier}\` (\`${v.subStatus}\`) — **${v.label}**`,
    `- **Relate WASM Query Elapsed:** \`${trace.elapsedMs} ms\``,
    "",
    "## Summary",
    v.summary,
    "",
    `## Recommended Resident Actions (${actionPlan.statusTag})`,
    `**${actionPlan.headline}**`,
    ...actionPlan.steps.map((s) => `- ${s}`),
    "",
  ];
  if (v.caveats.length) {
    lines.push("## Scientific Caveats");
    for (const c of v.caveats) lines.push(`- ${c}`);
    lines.push("");
  }
  if (trace.directViolations.length) {
    lines.push("## Direct Local EPA Health Violations (2022–2026)");
    for (const vl of trace.directViolations) {
      lines.push(
        `- EPA Violation \`${vl.violationId}\`: **${vl.contaminant}** (\`${vl.contaminantCode}\`, ${vl.category}) · ` +
          `${vl.measure ? `${vl.measure} ${vl.unit} vs ${vl.mcl} · ` : ""}${vl.beginDate} · Status \`${vl.status}\` · RTC \`${vl.rtcDate || "OPEN"}\` · Enf \`${vl.enfCode || "None"}\``
      );
    }
    lines.push("");
  }
  lines.push("## Verified Supply Chains (SDWA_FACILITIES.csv & SDWA_VIOLATIONS_ENFORCEMENT.csv)");
  if (!trace.upstreamChains.length) {
    lines.push("_No permanent non-mutual-aid upstream wholesale connections recorded._");
  } else {
    for (const ch of trace.upstreamChains) {
      const route = ch.chainNodes.map((n) => `**${n.name}** (\`${n.id}\`, pop=${n.pop.toLocaleString()})`).join(" -> ");
      lines.push(`- **${ch.hops} hop(s)** (${ch.isPurePurchasedChain ? "Pure Purchased-Primary" : "Supplemental Intertie"}): ${route}`);
      lines.push(`  - Downstream treatment flags (\`IS_SOURCE_TREATED_IND\`): \`[${ch.pipeTreatedFlags.join(", ")}]\``);
      for (const vl of ch.violations) {
        lines.push(
          `  - EPA Violation \`${vl.violationId}\`: **${vl.contaminant}** (\`${vl.contaminantCode}\`, ${vl.category}) · ` +
            `${vl.measure ? `${vl.measure} ${vl.unit} vs ${vl.mcl} · ` : ""}${vl.beginDate} · Status \`${vl.status}\` · RTC \`${vl.rtcDate || "OPEN"}\` · Enf \`${vl.enfCode || "None"}\``
        );
      }
    }
  }
  if (trace.tapSamples.length) {
    lines.push("", "## Latest Local Lead & Copper Tap Lab Tests (SDWA_LCR_SAMPLES.csv)");
    for (const ts of trace.tapSamples) {
      const tempTag = ts.temporalStatus ? `, timing: ${ts.temporalStatus}` : "";
      lines.push(`- \`${ts.contaminantCode}\`: **${ts.measure} ${ts.unit}** (Sample \`${ts.sampleId}\`, ended \`${ts.samplingEndDate}\`, exceeds action level: ${ts.exceedsActionLevel}${tempTag})`);
    }
  }
  if (trace.filterGuidance.length) {
    lines.push("", "## Contaminant-Specific NSF/ANSI Filter Guidance");
    for (const fg of trace.filterGuidance) {
      lines.push(`- [${fg.works ? "EFFECTIVE" : "DOES NOT FIX"}] **${fg.filterName}** (${fg.contaminant}): ${fg.note}`);
    }
  }
  lines.push("", "## Direct Official US Government Verification Links");
  for (const lk of trace.evidenceLinks) {
    lines.push(
      `- **${lk.name} (\`${lk.pwsid}\`)**: [EPA ECHO Facility Report](${lk.echoDetailedFacilityReport}) | [Live EPA Violations JSON](${lk.envirofactsViolationsJson})`
    );
  }
  lines.push("", "## Pre-Filled Utility Inquiry Letter", `**Subject:** ${email.subject}`, "", "```text", email.body, "```");
  return lines.join("\n") + "\n";
}

export function openPrintableEvidenceReport(trace: TraceResult) {
  const t = trace.target;
  const v = trace.verdict;
  const email = buildUtilityEmail(trace);
  const actionPlan = buildActionPlan(trace);
  const badgeColor = v.severity === "alert" ? "#C43225" : v.severity === "amber" ? "#B4690E" : "#187D52";

  const chainsHtml = trace.upstreamChains
    .map(
      (ch) => `
      <div class="box">
        <div class="route">${ch.chainNodes.map((n) => `<strong>${esc(n.name)}</strong> <code>${esc(n.id)}</code> (pop ${esc(Number(n.pop || 0).toLocaleString())})`).join(" &rarr; ")}</div>
        <div class="meta">${esc(String(Number(ch.hops || 0)))} hop(s) · ${ch.isPurePurchasedChain ? "Pure Purchased-Primary Chain" : "Supplemental Intertie"} · IS_SOURCE_TREATED_IND: <code>[${esc(ch.pipeTreatedFlags.join(", "))}]</code></div>
        <ul>
          ${
            ch.violations.length
              ? ch.violations
                  .map(
                    (vl) =>
                      `<li>Violation <code>${esc(vl.violationId)}</code>: <strong>${esc(vl.contaminant)}</strong> (${esc(vl.category)}) ${
                        vl.measure ? `· ${esc(vl.measure)} ${esc(vl.unit)} vs ${esc(vl.mcl)}` : ""
                      } · ${esc(vl.beginDate)} · Status <strong>${esc(vl.status)}</strong>${vl.rtcDate ? ` · RTC ${esc(vl.rtcDate)}` : " · OPEN"}${
                        vl.enfCode ? ` · Enforcement <code>${esc(vl.enfCode)}</code>` : ""
                      }</li>`
                  )
                  .join("")
              : "<li>No 2022–2026 health-based EPA violations recorded on this upstream supplier.</li>"
          }
        </ul>
      </div>`
    )
    .join("");

  const directHtml = trace.directViolations.length
    ? `<h2>Direct Local EPA Health Violations (2022–2026)</h2><div class="box"><ul>${trace.directViolations
        .map(
          (vl) =>
            `<li>Violation <code>${esc(vl.violationId)}</code>: <strong>${esc(vl.contaminant)}</strong> (${esc(vl.category)}) ${
              vl.measure ? `· ${esc(vl.measure)} ${esc(vl.unit)} vs ${esc(vl.mcl)}` : ""
            } · ${esc(vl.beginDate)} · Status <strong>${esc(vl.status)}</strong>${vl.rtcDate ? ` · RTC ${esc(vl.rtcDate)}` : " · OPEN"}${
              vl.enfCode ? ` · Enforcement <code>${esc(vl.enfCode)}</code>` : ""
            }</li>`
        )
        .join("")}</ul></div>`
    : "";

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" />
<title>WaterChain Evidence Dossier — ${esc(t.name)} (${esc(t.id)})</title>
<style>
  body { font-family: Georgia, serif; background: #F7F5F0; color: #14191F; max-width: 820px; margin: 28px auto; padding: 0 24px 48px; line-height: 1.55; }
  .top-actions { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #C4BBA8; padding-bottom: 12px; margin-bottom: 20px; font-family: system-ui, sans-serif; }
  .print-btn { background: #14191F; color: #FDFBF7; border: none; padding: 8px 14px; border-radius: 6px; cursor: pointer; font-weight: 600; font-size: 12px; }
  .badge { display: inline-block; background: ${badgeColor}; color: #fff; padding: 4px 10px; border-radius: 999px; font-family: system-ui, sans-serif; font-size: 12px; font-weight: 600; margin: 6px 0 12px; }
  .box { background: #FDFBF7; border: 1px solid #DCD6C8; border-radius: 8px; padding: 12px 15px; margin: 10px 0; }
  .meta { font-family: ui-monospace, Consolas, monospace; font-size: 11.5px; color: #52606D; margin-top: 4px; }
  code { background: #EFECE3; padding: 1px 4px; border-radius: 3px; font-family: ui-monospace, Consolas, monospace; font-size: 11.5px; }
  a { color: #0F6FB8; }
  pre { background: #EFECE3; border: 1px solid #DCD6C8; border-radius: 6px; padding: 12px; white-space: pre-wrap; font-size: 12px; }
  @media print { .print-btn { display: none; } body { background: #fff; margin: 0; } }
</style></head><body>
  <div class="top-actions">
    <div class="meta">WATERCHAIN VERIFIED EVIDENCE DOSSIER · OFFICIAL US EPA SDWA ${esc(trace.submissionQuarter)}</div>
    <button class="print-btn" onclick="window.print()">Print / Save as PDF</button>
  </div>
  <h1>${esc(t.name)} <span class="meta">(${esc(t.id)})</span></h1>
  <div class="meta">${esc(t.city)}, ${esc(t.state)} ${esc(t.zip)} · Population Served: ${esc(Number(t.pop || 0).toLocaleString())} · Primary Source: ${esc(t.primarySource)} · Office Phone: ${esc(t.officePhone || "Not listed")}</div>
  <div class="badge">${esc(v.tier)} · ${esc(v.label)}</div>
  <p>${esc(v.summary)}</p>
  <div class="box"><strong>Recommended Actions (${esc(actionPlan.statusTag)}): ${esc(actionPlan.headline)}</strong><ul>${actionPlan.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ul></div>
  ${v.caveats.length ? `<div class="box"><strong>Scientific Honesty &amp; Caveats</strong><ul>${v.caveats.map((c) => `<li>${esc(c)}</li>`).join("")}</ul></div>` : ""}
  ${directHtml}
  <h2>Verified Multi-Hop Supply Chain</h2>
  ${chainsHtml || "<p>No permanent non-mutual-aid upstream wholesale connections recorded.</p>"}
  ${trace.tapSamples.length ? `<h2>Latest Downstream Lead &amp; Copper Tap Lab Tests</h2><ul>${trace.tapSamples.map((ts) => `<li><code>${esc(ts.contaminantCode)}</code>: <strong>${esc(ts.measure)} ${esc(ts.unit)}</strong> (Sample ${esc(ts.sampleId)}, ended ${esc(ts.samplingEndDate)}${ts.temporalStatus ? ` · <strong>${esc(ts.temporalStatus)}</strong>` : ""})</li>`).join("")}</ul>` : ""}
  ${trace.filterGuidance.length ? `<h2>Contaminant-Specific NSF/ANSI Filter Guidance</h2><ul>${trace.filterGuidance.map((fg) => `<li><strong>[${fg.works ? "EFFECTIVE" : "DOES NOT FIX"}] ${esc(fg.filterName)}</strong>: ${esc(fg.note)}</li>`).join("")}</ul>` : ""}
  <h2>Verify Independently on Official US Government Servers</h2>
  <ul>${trace.evidenceLinks.map((lk) => `<li><strong>${esc(lk.name)}</strong> (<code>${esc(lk.pwsid)}</code>): <a href="${esc(lk.echoDetailedFacilityReport)}" target="_blank" rel="noopener noreferrer">EPA ECHO Facility Report</a> · <a href="${esc(lk.envirofactsViolationsJson)}" target="_blank" rel="noopener noreferrer">Live EPA Envirofacts Violations JSON</a></li>`).join("")}</ul>
  <div class="box">
    <strong>Cryptographic Archive Provenance</strong>
    <div class="meta">EPA SDWA Bulk ZIP SHA-256: <code>${esc(trace.sourceHashes["SDWA.zip"] || "4d92d5f46b423742d5fd608257dc63ef666a832d9211199c28434cd8f41dccb0")}</code></div>
    <div class="meta">US Census 2024 ZCTA Gazetteer SHA-256: <code>${esc(trace.sourceHashes["2024_Gaz_zcta_national.zip"] || "")}</code></div>
    <div class="meta">Tables: SDWA_PUB_WATER_SYSTEMS.csv · SDWA_FACILITIES.csv · SDWA_VIOLATIONS_ENFORCEMENT.csv · SDWA_LCR_SAMPLES.csv</div>
  </div>
  <h2>Pre-Filled Utility Inquiry Letter</h2>
  <pre>${esc(email.body)}</pre>
</body></html>`;

  const w = window.open("", "_blank");
  if (w) {
    w.document.open();
    w.document.write(html);
    w.document.close();
  } else {
    downloadBlob(html, `waterchain-evidence-${t.id}.html`, "text/html;charset=utf-8");
  }
}

export function downloadBlob(content: string, filename: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
