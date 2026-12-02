"""Verifiable Evidence Report generator (Markdown, JSON, and printable HTML/PDF).

Every report embeds official US EPA ECHO Facility Report URLs, live EPA
Envirofacts REST JSON verification endpoints, exact EPA SDWA 2026Q3 file/column
references, and the build manifest SHA-256 so nothing can be fabricated.
"""

from __future__ import annotations

import html
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Optional

from waterchain.relate_runner import REPO_ROOT


def load_manifest() -> Dict[str, Any]:
    mpath = REPO_ROOT / "data" / "manifest.json"
    if mpath.exists():
        return json.loads(mpath.read_text(encoding="utf-8"))
    return {}


def render_markdown_report(trace: Dict[str, Any], manifest: Optional[Dict[str, Any]] = None) -> str:
    m = manifest if manifest is not None else load_manifest()
    t = trace["target"]
    v = trace["verdict"]
    now_utc = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    lines = [
        f"# WaterChain Verified Evidence Report — {t['name']} ({t['id']})",
        "",
        f"- **Generated (UTC):** `{now_utc}`",
        f"- **Location:** {t.get('city') or 'N/A'}, {t.get('state') or 'N/A'} {t.get('zip') or ''} ({t.get('country', 'US')})",
        f"- **Population Served (EPA Listed):** {t.get('pop', 0):,}",
        f"- **Primary Water Source Code:** `{t.get('primarySource')}`"
        + (f" (+ {t.get('localWellCount', 0)} active local groundwater wells)" if t.get("hasLocalWells") else ""),
        f"- **Official Utility Office Phone:** `{t.get('officePhone') or 'Not listed in EPA SDWA'}`",
        f"- **Verdict Tier:** `{v['tier']}` (`{v['subStatus']}`) — **{v['label']}**",
        f"- **Relate Cypher Elapsed:** `{trace.get('elapsedMs', 0)} ms`",
        "",
        "## 1. Plain-English Summary",
        "",
        v["summary"],
        "",
    ]

    if v.get("caveats"):
        lines.append("### Scientific Caveats & Honesty Notes")
        for c in v["caveats"]:
            lines.append(f"- {c}")
        lines.append("")

    ap = trace.get("actionPlan")
    if ap:
        lines.append(f"### Recommended Resident Actions ({ap['statusTag']})")
        lines.append(f"**{ap['headline']}**")
        for step in ap.get("steps") or []:
            lines.append(f"- {step}")
        lines.append("")

    # Upstream supply chains
    lines.append("## 2. Verified Supply Chain & Upstream Records")
    lines.append("")
    chains = trace.get("upstreamChains") or []
    if not chains:
        lines.append("_No permanent non-mutual-aid upstream wholesale pipes recorded in EPA SDWA._")
    else:
        for idx, ch in enumerate(chains, 1):
            path_str = " -> ".join(f"**{n['name']}** (`{n['id']}`, pop={n['pop']:,})" for n in ch["chainNodes"])
            treated_str = ", ".join(ch["pipeTreatedFlags"])
            kind = "Pure Purchased-Primary Chain" if ch["isPurePurchasedChain"] else "Supplemental Intertie (Own-Source)"
            lines.append(f"### Chain {idx} ({ch['hops']} hop(s) · {kind})")
            lines.append(f"- **Route:** {path_str}")
            lines.append(f"- **Pipe Downstream Treatment Flags (`IS_SOURCE_TREATED_IND`):** `[{treated_str}]`")
            if ch["violations"]:
                lines.append("- **Upstream EPA Health Violations (2022–2026):**")
                for viol in ch["violations"]:
                    meas = f" ({viol['measure']} {viol['unit']} vs MCL {viol['mcl']})" if viol.get("measure") else ""
                    rtc = f" · RTC `{viol['rtcDate']}`" if viol.get("rtcDate") else " · **NO RTC / OPEN**"
                    enf = f" · Enforcement `{viol['enfCode']}`" if viol.get("enfCode") else ""
                    lines.append(
                        f"  - Violation `{viol['violationId']}`: **{viol['contaminant']}** (`{viol['contaminantCode']}`, {viol['category']}){meas} · "
                        f"{viol['beginDate']} · Status `{viol['status']}`{rtc}{enf}"
                    )
            else:
                lines.append("- **Upstream EPA Health Violations (2022–2026):** None recorded.")
            lines.append("")

    # Direct violations
    if trace.get("directViolations"):
        lines.append("## 3. Direct Local EPA Health Violations (2022–2026)")
        lines.append("")
        for viol in trace["directViolations"]:
            lines.append(
                f"- Violation `{viol['violationId']}`: **{viol['contaminant']}** ({viol['category']}) · "
                f"{viol['beginDate']} · Status `{viol['status']}` · RTC `{viol.get('rtcDate') or 'None'}` · Enf `{viol.get('enfCode') or 'None'}`"
            )
        lines.append("")

    # Water sources & treatment plants
    lines.append("## 4. Official Water Sources, Treatment Plants & Tap Lab Samples")
    lines.append("")
    if trace.get("waterSources"):
        lines.append("**EPA Water Sources (`SDWA_FACILITIES.csv` — `IN`/`SP`/`IG`/`WL`):**")
        for ws in trace["waterSources"]:
            lines.append(f"- `{ws['facilityType']}` ({ws['waterType']}): {ws['name']}")
        lines.append("")
    if trace.get("treatmentPlants"):
        lines.append(f"**Active Treatment Plants (`tpCount={t.get('tpCount', 0)}`):** " + ", ".join(tp["name"] for tp in trace["treatmentPlants"]))
        lines.append("")
    if trace.get("tapSamples"):
        lines.append("**Latest Local Lead/Copper Tap Samples (`SDWA_LCR_SAMPLES.csv`):**")
        for ts in trace["tapSamples"]:
            al = "EXCEEDS Action Level" if ts["exceedsActionLevel"] else "Below EPA Action Level"
            lines.append(
                f"- `{ts['contaminantCode']}`: **{ts['measure']} {ts['unit']}** (Sample `{ts['sampleId']}`, ended `{ts['samplingEndDate']}`, {al})"
            )
        lines.append("")

    # NSF Filter guidance
    if trace.get("filterGuidance"):
        lines.append("## 5. Contaminant-Specific NSF/ANSI Filter Guidance")
        lines.append("")
        lines.append("| Contaminant | Standard | Effective? | Guidance |")
        lines.append("|---|---|---|---|")
        for fg in trace["filterGuidance"]:
            eff = "YES" if fg["works"] else "NO"
            lines.append(f"| {fg['contaminant']} | {fg['filterName']} | **{eff}** | {fg['note']} |")
        lines.append("")

    # Verifiable government links & provenance
    lines.append("## 6. Independent Government Verification Links & Cryptographic Provenance")
    lines.append("")
    lines.append("Verify every record directly on official US federal servers:")
    lines.append("")
    for link in trace.get("evidenceLinks") or []:
        lines.append(
            f"- **`{link['pwsid']}`**: [EPA ECHO Facility Report]({link['echoDetailedFacilityReport']}) · "
            f"[Live EPA Envirofacts Violations JSON]({link['envirofactsViolationsJson']}) · "
            f"[Live EPA Facilities JSON]({link['envirofactsFacilitiesJson']})"
        )
    lines.append("")
    if m:
        lines.append("### Source Archive Manifest")
        lines.append(f"- **EPA Submission Quarter:** `{m.get('epaSubmissionQuarter', '2026Q3')}`")
        lines.append(f"- **`SDWA.zip` SHA-256:** `{(m.get('sourceHashes') or {}).get('SDWA.zip', 'N/A')}`")
        lines.append(f"- **`data/waterchain_us.rl` SHA-256:** `{m.get('rlSha256', 'N/A')}`")
        lines.append("- **Exact EPA Source Tables:** `SDWA_PUB_WATER_SYSTEMS.csv`, `SDWA_FACILITIES.csv`, `SDWA_VIOLATIONS_ENFORCEMENT.csv`, `SDWA_LCR_SAMPLES.csv`, `SDWA_GEOGRAPHIC_AREAS.csv`, `SDWA_SERVICE_AREAS.csv`")
        lines.append("")

    lines.append("## 7. Pre-Filled Utility Inquiry Letter")
    lines.append("")
    inq = trace["utilityInquiry"]
    lines.append(f"**Subject:** {inq['subject']}")
    lines.append("")
    lines.append("```text")
    lines.append(inq["body"])
    lines.append("```")
    return "\n".join(lines) + "\n"


def render_html_report(trace: Dict[str, Any], manifest: Optional[Dict[str, Any]] = None) -> str:
    """Render a clean editorial printable HTML evidence dossier (Save as PDF ready)."""
    m = manifest if manifest is not None else load_manifest()
    t = trace["target"]
    v = trace["verdict"]
    esc = html.escape
    badge_color = {"alert": "#C43225", "amber": "#B4690E", "safe": "#187D52"}.get(v["severity"], "#1B6CA8")

    chain_rows = []
    for ch in trace.get("upstreamChains") or []:
        route = " &rarr; ".join(f"<strong>{esc(n['name'])}</strong> ({esc(n['id'])})" for n in ch["chainNodes"])
        vhtml = "".join(
            f"<li><code>{esc(vl['violationId'])}</code> <strong>{esc(vl['contaminant'])}</strong> "
            f"({esc(vl['category'])}) · {esc(vl['beginDate'])} · Status: <strong>{esc(vl['status'])}</strong>"
            f"{' · RTC ' + esc(vl['rtcDate']) if vl.get('rtcDate') else ''}</li>"
            for vl in ch["violations"]
        ) or "<li>No 2022–2026 health-based violations recorded on this upstream supplier.</li>"
        chain_rows.append(
            f"<div class='card'><div>{route}</div>"
            f"<div class='meta'>Hops: {ch['hops']} · Pure purchased chain: {ch['isPurePurchasedChain']} · "
            f"Pipe treated flags: <code>{esc(', '.join(ch['pipeTreatedFlags']))}</code></div>"
            f"<ul>{vhtml}</ul></div>"
        )

    direct_rows_html = "".join(
        f"<li><code>{esc(vl['violationId'])}</code> <strong>{esc(vl['contaminant'])}</strong> "
        f"({esc(vl['category'])})"
        f"{' · ' + esc(str(vl['measure'])) + ' ' + esc(str(vl.get('unit') or '')) + ' vs MCL ' + esc(str(vl.get('mcl') or '')) if vl.get('measure') else ''}"
        f" · {esc(vl['beginDate'])} · Status: <strong>{esc(vl['status'])}</strong>"
        f"{' · RTC ' + esc(vl['rtcDate']) if vl.get('rtcDate') else ' · OPEN'}"
        f"{' · Enforcement <code>' + esc(vl['enfCode']) + '</code>' if vl.get('enfCode') else ''}</li>"
        for vl in (trace.get("directViolations") or [])
    )

    caveats_html = (
        f"<div class='card'><strong>Scientific Caveats &amp; Honesty Notes</strong><ul>"
        + "".join(f"<li>{esc(c)}</li>" for c in v["caveats"])
        + "</ul></div>"
        if v.get("caveats")
        else ""
    )

    tap_html = (
        "<h2>Latest Local Lead &amp; Copper Tap Samples</h2><ul>"
        + "".join(
            f"<li><code>{esc(ts['contaminantCode'])}</code>: <strong>{esc(str(ts['measure']))} {esc(str(ts['unit']))}</strong> "
            f"(Sample <code>{esc(str(ts['sampleId']))}</code>, ended {esc(str(ts['samplingEndDate']))}, "
            f"{'EXCEEDS Action Level' if ts.get('exceedsActionLevel') else 'Below Action Level'}"
            f"{' · <strong>' + esc(str(ts.get('temporalStatus') or '')) + '</strong>' if ts.get('temporalStatus') else ''})</li>"
            for ts in trace["tapSamples"]
        )
        + "</ul>"
        if trace.get("tapSamples")
        else ""
    )

    filter_html = (
        "<h2>Contaminant-Specific NSF/ANSI Filter Guidance</h2><ul>"
        + "".join(
            f"<li><strong>[{'EFFECTIVE' if fg.get('works') else 'DOES NOT FIX'}] {esc(fg['filterName'])}</strong> "
            f"({esc(fg['contaminant'])}): {esc(fg['note'])}</li>"
            for fg in trace["filterGuidance"]
        )
        + "</ul>"
        if trace.get("filterGuidance")
        else ""
    )

    links_html = "".join(
        f"<li><code>{esc(l['pwsid'])}</code>: "
        f"<a href='{esc(l['echoDetailedFacilityReport'])}'>EPA ECHO Report</a> · "
        f"<a href='{esc(l['envirofactsViolationsJson'])}'>Live EPA Violations JSON</a></li>"
        for l in (trace.get("evidenceLinks") or [])
    )

    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>WaterChain Evidence Report — {esc(t['name'])} ({esc(t['id'])})</title>
<style>
  body {{ font-family: Georgia, serif; background: #F7F5F0; color: #14191F; max-width: 820px; margin: 32px auto; padding: 0 24px; line-height: 1.55; }}
  h1, h2 {{ font-weight: 600; letter-spacing: -0.015em; }}
  .badge {{ display: inline-block; padding: 4px 10px; border-radius: 999px; background: {badge_color}; color: #fff; font-family: system-ui, sans-serif; font-size: 12px; font-weight: 600; }}
  .card {{ background: #FDFBF7; border: 1px solid #D8D1C2; border-radius: 8px; padding: 14px 16px; margin: 12px 0; }}
  .meta {{ font-family: ui-monospace, monospace; font-size: 12px; color: #52606D; margin-top: 6px; }}
  code {{ font-family: ui-monospace, monospace; font-size: 12px; background: #EFECE3; padding: 1px 4px; border-radius: 3px; }}
  a {{ color: #1B6CA8; }}
  pre {{ background: #EFECE3; padding: 12px; border-radius: 6px; white-space: pre-wrap; font-size: 12px; }}
</style>
</head>
<body>
  <div class="meta">WATERCHAIN VERIFIED EVIDENCE DOSSIER · US EPA SDWA {esc(m.get('epaSubmissionQuarter', '2026Q3'))}</div>
  <h1>{esc(t['name'])} <span class="meta">({esc(t['id'])})</span></h1>
  <span class="badge">{esc(v['tier'])} · {esc(v['label'])}</span>
  <p>{esc(v['summary'])}</p>
  {caveats_html}
  {f"<h2>Direct Local EPA Health Violations (2022–2026)</h2><div class='card'><ul>{direct_rows_html}</ul></div>" if direct_rows_html else ""}
  <h2>Verified Supply Chain</h2>
  {"".join(chain_rows) or "<p>No permanent upstream wholesale pipes recorded.</p>"}
  {tap_html}
  {filter_html}
  <h2>Independent Official EPA Links</h2>
  <ul>{links_html}</ul>
  <h2>Cryptographic Provenance</h2>
  <div class="meta">SDWA.zip SHA-256: <code>{esc((m.get('sourceHashes') or {}).get('SDWA.zip', 'N/A'))}</code></div>
  <div class="meta">waterchain_us.rl SHA-256: <code>{esc(m.get('rlSha256', 'N/A'))}</code></div>
  <h2>Pre-Filled Utility Inquiry Letter</h2>
  <pre>{esc(trace['utilityInquiry']['body'])}</pre>
</body>
</html>
"""
