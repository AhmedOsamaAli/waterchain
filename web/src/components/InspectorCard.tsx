import React, { useEffect, useState } from "react";
import type {
  AppMode,
  HazardBoxResult,
  NearestSystemHit,
  OutageResult,
  PlannerCandidatesResult,
  SimulatedIntertie,
  TraceResult,
  WaterSystemNode,
} from "../types";
import {
  CollapseMapIcon,
  DownloadReportIcon,
  EvidenceSealIcon,
  ExpandMapIcon,
  ExternalLinkIcon,
  FilterCartridgeIcon,
  HazardBoxIcon,
  HomeResidentIcon,
  MailIcon,
  OutageShutoffIcon,
  PhoneIcon,
  PipelineValveIcon,
  TreatmentPlantIcon,
  WaterIntakeIcon,
  WaterTowerIcon,
  WellheadIcon,
} from "../icons/InfraIcons";
import {
  buildMarkdownEvidenceReport,
  buildUtilityEmail,
  buildWitnessCypherProof,
  downloadBlob,
  formatUsPhone,
  openPrintableEvidenceReport,
} from "../lib/evidenceReport";
import { relateClient } from "../lib/relateClient";
import { buildActionPlan, PFAS_FILTER_ROWS } from "../lib/recommendations";
import {
  formatFacilityType,
  formatPrimarySource,
  formatWaterTypeShort,
  summarizeWaterSourcesPlainEnglish,
} from "../lib/plainEnglish";
import type { SourceWaterHighlight } from "../data/sourceWaterRivers";

export interface LocationMatchBadge {
  kind: "boundary" | "independent" | "centroid";
  label: string;
}

interface InspectorCardProps {
  mode: AppMode;
  trace: TraceResult | null;
  activePwsid: string | null;
  selectedStationIdx: number;
  onSelectStation: (idx: number) => void;
  outage: OutageResult | null;
  outageCut: boolean;
  focusedOutageTownId: string | null;
  outageContextNote: string | null;
  simulatedIntertie: SimulatedIntertie | null;
  onSimulateIntertie: (sim: SimulatedIntertie | null) => void;
  onFocusOutageTown: (townId: string | null) => void;
  onToggleOutageCut: () => void;
  onSelectOutageHub: (hubId: string) => void;
  hazardBox: HazardBoxResult | null;
  drawingBBox: boolean;
  onToggleDrawBBox: () => void;
  onClearHazardBox: () => void;
  onInspectSystem: (pwsid: string) => void;
  onSelectNearbyUtility: (hit: NearestSystemHit) => void;
  watershedHighlight: SourceWaterHighlight | null;
  locationMatchBadge: LocationMatchBadge | null;
  nearbyUtilities: NearestSystemHit[];
  sheetExpanded: boolean;
  onToggleSheet: () => void;
  fullReportOpen: boolean;
  onToggleFullReport: () => void;
  onCloseFullReport: () => void;
  onLogoReset: () => void;
}

function shortLabel(name: string, max = 14): string {
  const clean = name
    .replace(/^CITY OF\s+/i, "")
    .replace(/^TOWN OF\s+/i, "")
    .replace(/TRANSMISSION MAIN/i, "Pipe")
    .replace(/WATER AUTHORITY/i, "WA")
    .trim();
  const title = clean
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\bGbra\b/i, "GBRA")
    .replace(/\bScwa\b/i, "SCWA")
    .replace(/\bSocwa\b/i, "SOCWA")
    .replace(/\bDanc\b/i, "DANC")
    .replace(/\bGlwa\b/i, "GLWA")
    .replace(/\bWa\b/g, "WA");
  return title.length > max ? title.slice(0, max - 1).trimEnd() + "…" : title;
}

function parseNumeric(s: string): number | null {
  const m = String(s || "").match(/[\d.]+/);
  return m ? parseFloat(m[0]) : null;
}

export const InspectorCard: React.FC<InspectorCardProps> = React.memo(({
  mode,
  trace,
  activePwsid,
  selectedStationIdx,
  onSelectStation,
  outage,
  outageCut,
  focusedOutageTownId,
  outageContextNote,
  simulatedIntertie,
  onSimulateIntertie,
  onFocusOutageTown,
  onToggleOutageCut,
  onSelectOutageHub,
  hazardBox,
  drawingBBox,
  onToggleDrawBBox,
  onClearHazardBox,
  onInspectSystem,
  onSelectNearbyUtility,
  watershedHighlight,
  locationMatchBadge,
  nearbyUtilities,
  sheetExpanded,
  onToggleSheet,
  fullReportOpen,
  onToggleFullReport,
  onCloseFullReport,
  onLogoReset,
}) => {
  const [nearbyOpen, setNearbyOpen] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [emailComposerOpen, setEmailComposerOpen] = useState(false);
  const [emailCopied, setEmailCopied] = useState(false);

  const traceTargetId = trace?.target?.id || null;
  const [plannerRes, setPlannerRes] = useState<PlannerCandidatesResult | null>(null);
  const [plannerLoading, setPlannerLoading] = useState(false);
  const [plannerErr, setPlannerErr] = useState<string | null>(null);
  const [plannerTargetId, setPlannerTargetId] = useState<string | null>(null);

  useEffect(() => {
    setEmailComposerOpen(false);
    setEmailCopied(false);
  }, [traceTargetId]);

  const outageHubKey = outage?.hub?.id || null;
  useEffect(() => {
    setPlannerRes(null);
    setPlannerErr(null);
    setPlannerLoading(false);
    setPlannerTargetId(null);
  }, [outageHubKey]);

  const handleRunPlanner = async (hubId: string, targetId: string) => {
    setPlannerTargetId(targetId);
    setPlannerLoading(true);
    setPlannerErr(null);
    try {
      const res = await relateClient.plannerCandidates(hubId, targetId);
      setPlannerRes(res);
    } catch (err: any) {
      setPlannerErr(err?.message || "Could not search nearby backup suppliers.");
      setPlannerRes(null);
    } finally {
      setPlannerLoading(false);
    }
  };

  const handleCopyShareLink = () => {
    try {
      navigator.clipboard?.writeText(window.location.href);
      setLinkCopied(true);
      window.setTimeout(() => setLinkCopied(false), 2000);
    } catch {}
  };

  const handleCopyEmail = (subject: string, body: string) => {
    try {
      navigator.clipboard?.writeText(`Subject: ${subject}\n\n${body}`);
      setEmailCopied(true);
      window.setTimeout(() => setEmailCopied(false), 2000);
    } catch {}
  };

  const sheetCls = fullReportOpen
    ? "fullscreen-panel"
    : sheetExpanded
      ? "sheet-expanded"
      : "sheet-collapsed";

  // Unified Expand <-> Minimize bar anchored directly to the top edge of the text box itself
  // (stays in ONE fixed spot on the box edge across Tab 1 Overview, Tab 1 Trace, Tab 2 Outage & Disaster Box!)
  const renderSheetHandle = (summaryLbl: string, showClose: boolean = true) => (
    <div
      className="panel-edge-bar"
      onClick={() => {
        if (window.innerWidth <= 820) {
          if (fullReportOpen) onCloseFullReport();
          else onToggleSheet();
        }
      }}
    >
      <button
        type="button"
        className={`panel-edge-expand-btn ${fullReportOpen ? "active" : ""}`}
        onClick={(e) => {
          e.stopPropagation();
          onToggleFullReport();
        }}
        title={fullReportOpen ? "Minimize back to map (Esc)" : "Expand this panel to full screen"}
        aria-label={fullReportOpen ? "Minimize panel to map" : "Expand panel to full screen"}
      >
        {fullReportOpen ? <CollapseMapIcon size={14} /> : <ExpandMapIcon size={14} />}
        <span>{fullReportOpen ? "Minimize" : "Full Screen"}</span>
      </button>

      <span className="panel-edge-summary">{summaryLbl}</span>

      <div className="panel-edge-right">
        <span className="mobile-sheet-arrow">{fullReportOpen ? "" : sheetExpanded ? "▼" : "▲"}</span>
        {showClose && (
          <button
            type="button"
            className="inspector-close-btn"
            onClick={(e) => {
              e.stopPropagation();
              onLogoReset();
            }}
            title="Return to US Overview"
            aria-label="Return to US Overview"
          >
            ×
          </button>
        )}
      </div>
    </div>
  );

  // MODE 2: Plant Outage & Geospatial Hazard Box Simulator (stays strictly in Tab 2!)
  if (mode === "outage") {
    if (hazardBox) {
      const focusedBoxTown = focusedOutageTownId
        ? hazardBox.towns.find((t) => t.id === focusedOutageTownId) || null
        : null;
      return (
        <aside className={`inspector ${sheetCls}`}>
          <div className="inspector-stripe" style={{ background: "var(--alert)" }} />
          {renderSheetHandle(`Disaster Area · ${hazardBox.outsideCount} outside`)}
          <div className="inspector-scroll">
            <div>
              <div className="kicker-row">
                <span>Flood / Spill Area Check · Anywhere in US</span>
                <span className="status-pill alert">Real EPA Links</span>
              </div>
              <h1 className="hero-title">Disaster Area Impact</h1>
              <div className="hero-sub">
                {hazardBox.insideCount} plant(s) inside box · {hazardBox.totalDownstreamCount} total downstream ·{" "}
                {hazardBox.elapsedMs} ms
              </div>
              <p className="hero-lead">
                If plants inside this drawn area go offline,{" "}
                <strong>{hazardBox.outsideCount} utilities outside the area</strong> (
                <strong>{hazardBox.outsidePop.toLocaleString()} residents</strong>) depend on their pipes —{" "}
                <strong>
                  {hazardBox.outsideSpofCount} utilities ({hazardBox.outsideSpofPop.toLocaleString()} people)
                </strong>{" "}
                have no other permanent backup supplier.
              </p>
              <div className="act-btns" style={{ marginTop: 10 }}>
                <button className="btn danger" onClick={onToggleDrawBBox}>
                  <HazardBoxIcon size={14} /> {drawingBBox ? "Drag a Box on Map..." : "Draw New Disaster Area"}
                </button>
                <button className="btn" onClick={onClearHazardBox}>
                  ← Back to Plant Shutdown
                </button>
              </div>
            </div>

            {focusedBoxTown && (
              <div className="focused-town-card">
                <div className="focused-town-head">
                  <strong>{focusedBoxTown.name}</strong>
                  <span className={`status-pill ${focusedBoxTown.losesOnlyPermanentSource ? "alert" : "safe"}`}>
                    {focusedBoxTown.losesOnlyPermanentSource
                      ? "No Backup Supplier"
                      : `Covered (${focusedBoxTown.backupCount} backup)`}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: "var(--ink-2)" }}>
                  {focusedBoxTown.pop.toLocaleString()} residents ({focusedBoxTown.state}) ·{" "}
                  {focusedBoxTown.losesOnlyPermanentSource
                    ? "Loses its only permanent EPA wholesale source if plants inside this box fail."
                    : `Stays connected via ${focusedBoxTown.backupCount} surviving permanent backup supplier(s) outside the box.`}
                </div>
                <div className="act-btns" style={{ marginTop: 6 }}>
                  <button type="button" className="btn primary" onClick={() => onInspectSystem(focusedBoxTown.id)}>
                    Check Its Tap Water →
                  </button>
                  <button type="button" className="btn" onClick={() => onFocusOutageTown(null)}>
                    Clear Focus
                  </button>
                </div>
              </div>
            )}

            <div>
              <div className="sec-cap">
                <span>Top Downstream Utilities Outside Area (of {hazardBox.outsideCount})</span>
                <span>Click to Highlight</span>
              </div>
              <div className="town-grid" style={{ marginTop: 7 }}>
                {hazardBox.towns.slice(0, 14).map((t) => (
                  <div
                    key={t.id}
                    className={`town-pill ${t.losesOnlyPermanentSource ? "dry" : "ok"} ${focusedOutageTownId === t.id ? "focused" : ""}`}
                    onClick={() => onFocusOutageTown(t.id)}
                  >
                    <span>
                      <strong>{shortLabel(t.name, 20)}</strong> · {t.pop.toLocaleString()}
                    </span>
                    <span className={`status-pill ${t.losesOnlyPermanentSource ? "alert" : "safe"}`}>
                      {t.losesOnlyPermanentSource ? "No Backup" : `Covered (${t.backupCount})`}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="caveat-box">
              Based on EPA permanent wholesale links (emergency tanker/pressure capacity not modeled).
            </div>
          </div>
        </aside>
      );
    }

    if (!outage) {
      const REGIONAL_HUBS = [
        { id: "MI0002838", title: "Detroit · Great Lakes WA (GLWA)", tag: "115 towns · 3.51M", desc: "EPA lists pop=0 — 111 single-source towns vs 4 backup-covered (Flint, Hurley, McLaren, Superior).", tone: "alert" },
        { id: "CA1910087", title: "Southern California · MWD", tag: "116 towns · 32 backed", desc: "Largest Southern California wholesale network — compare single-source vs multi-supplier cities.", tone: "amber" },
        { id: "IL0316000", title: "Chicago Water Management, IL", tag: "321 towns · 5.4M", desc: "America's largest Lake Michigan wholesale tree — instant 162 ms Relate Cypher cascade.", tone: "water" },
      ];
      return (
        <aside className={`inspector ${sheetCls}`}>
          <div className="inspector-stripe" style={{ background: "var(--alert)" }} />
          {renderSheetHandle("Plant Outage · Tap any hub", false)}
          <div className="inspector-scroll">
            <div>
              <div className="kicker-row">
                <span>Regional Plant Shutdown &amp; Disaster Area</span>
                <span className="status-pill water">Live Relate</span>
              </div>
              <h1 className="hero-title">If a Plant Fails</h1>
              <p className="hero-lead">
                Tap any town or wholesale plant on the US map, draw a flood/spill Disaster Area box,
                or pick a major regional hub below to see which towns lose their only permanent supply
                and which stay covered by real EPA backup suppliers.
              </p>
              <div className="act-btns" style={{ marginTop: 10 }}>
                <button className="btn danger" onClick={onToggleDrawBBox}>
                  <HazardBoxIcon size={14} /> {drawingBBox ? "Drag a Box on Map..." : "Draw Disaster Area on Map"}
                </button>
              </div>
            </div>

            <div>
              <div className="sec-cap" style={{ marginBottom: 8 }}>
                <span>Major Regional Hub Examples (Instant)</span>
                <span>Click to Simulate</span>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                {REGIONAL_HUBS.map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    className="starter-case-card"
                    onClick={() => onSelectOutageHub(h.id)}
                  >
                    <div className="starter-case-top">
                      <strong>{h.title}</strong>
                      <span className={`status-pill ${h.tone}`}>{h.tag}</span>
                    </div>
                    <div className="starter-case-desc">{h.desc}</div>
                  </button>
                ))}
              </div>
            </div>

            <div className="caveat-box">
              <strong>True Post-Outage Reachability:</strong> Checks whether downstream towns have a
              surviving permanent supply path bypassing the failed plant, plus <strong>3,070</strong>{" "}
              official EPA Emergency/Seasonal interties.
            </div>
          </div>
        </aside>
      );
    }

    const rescuedSet = new Set(outageCut && simulatedIntertie ? simulatedIntertie.rescuedTownIds : []);
    const rescuedTownsCount = outage.towns.filter((t) => t.isSinglePointOfFailure && rescuedSet.has(t.id)).length;
    const rescuedPopCount = outage.towns
      .filter((t) => t.isSinglePointOfFailure && rescuedSet.has(t.id))
      .reduce((acc, t) => acc + t.pop, 0);
    const cutTowns = !outageCut ? 0 : Math.max(0, outage.spofTowns - rescuedTownsCount);
    const cutPop = !outageCut ? 0 : Math.max(0, outage.spofPop - rescuedPopCount);
    const stripeColor = !outageCut ? "var(--water)" : cutTowns === 0 ? "var(--safe)" : "var(--alert)";
    const coveredTowns = outage.towns.filter((t) => !t.isSinglePointOfFailure);
    const uncoveredWithPop = outage.towns.filter((t) => t.isSinglePointOfFailure && t.pop > 0);
    // If all single-source downstream nodes are pop=0 relays, show them rather than an empty list
    const uncoveredTowns = uncoveredWithPop.length > 0 ? uncoveredWithPop : outage.towns.filter((t) => t.isSinglePointOfFailure);
    const focusedTown = focusedOutageTownId
      ? outage.towns.find((t) => t.id === focusedOutageTownId) || null
      : null;
    const focusedBackupSupplier =
      !focusedTown && focusedOutageTownId
        ? outage.backupSuppliersList.find((b) => b.id === focusedOutageTownId) || null
        : null;
    const plannerOptions = [
      ...(outage.relays || []).slice(0, 3).map((r) => ({
        id: r.id,
        label: `Relay: ${shortLabel(r.name, 22)} (${r.downstreamCount} downstream)`,
      })),
      ...uncoveredTowns
        .filter((t) => !(outage.relays || []).slice(0, 3).some((r) => r.id === t.id))
        .slice(0, 8)
        .map((t) => ({
          id: t.id,
          label: `${shortLabel(t.name, 22)} (${t.pop.toLocaleString()} pop)`,
        })),
    ];
    const defaultPlannerTargetId =
      (focusedTown && focusedTown.isSinglePointOfFailure ? focusedTown.id : null) ||
      plannerTargetId ||
      plannerOptions[0]?.id ||
      null;

    return (
      <aside className={`inspector ${sheetCls}`}>
        <div className="inspector-stripe" style={{ background: stripeColor }} />
        {renderSheetHandle(`Shutdown · ${shortLabel(outage.hub.name, 16)}`)}
        <div className="inspector-scroll">
          <div>
            {outageContextNote && (
              <div className="match-badge centroid" style={{ marginBottom: 8 }}>
                <EvidenceSealIcon size={13} />
                <span>{outageContextNote}</span>
              </div>
            )}
            <div className="kicker-row">
              <span>{outage.hub.state} Water Plant · {outage.hub.id}</span>
              <span className={`status-pill ${!outageCut ? "water" : "alert"}`}>
                {outage.towns.length === 0 ? "Self-Supplied" : !outageCut ? "Normal Flow" : "Plant Shut Down"}
              </span>
            </div>
            <h1 className="hero-title">
              {outage.towns.length === 0
                ? shortLabel(outage.hub.name, 26)
                : `If ${shortLabel(outage.hub.name, 26)} Shuts Down`}
            </h1>
            <div className="hero-sub">
              EPA Listed Direct Pop: {outage.hub.pop.toLocaleString()} · Supplies{" "}
              {outage.towns.length} downstream utilities ({(outage.spofPop + outage.backupPop).toLocaleString()} people)
            </div>
            {watershedHighlight && (
              <div className="inspector-watershed-pill">
                {watershedHighlight.sourceKind === "groundwater" ? (
                  <WellheadIcon size={13} color="#0F6FB8" />
                ) : (
                  <WaterIntakeIcon size={13} color="#0F6FB8" />
                )}
                <span>
                  <strong>Source Water:</strong> {watershedHighlight.displayLabel}
                </span>
              </div>
            )}
            <p className="hero-lead">
              {outage.towns.length === 0
                ? `${shortLabel(outage.hub.name, 28)} is self-supplied — it does not supply downstream wholesale towns in EPA records. Click anywhere else on the map or search another town to check its wholesale plant.`
                : !outageCut
                  ? `What happens if ${shortLabel(outage.hub.name, 26)} shuts down? See which towns lose their only water supply and which towns stay covered by another real supplier.`
                  : `If ${shortLabel(outage.hub.name, 26)} shuts down, ${outage.spofTowns} utilities (${outage.spofPop.toLocaleString()} residents) have no backup water supplier, while ${outage.backupTowns} ${outage.backupTowns === 1 ? "utility stays" : "utilities stay"} covered by another real EPA supplier (shown in green on the map).`}
            </p>
            {outage.towns.length > 0 && (
              <div className="act-btns" style={{ marginTop: 10 }}>
                <button className={`btn ${outageCut ? "ink" : "danger"}`} onClick={onToggleOutageCut}>
                  <OutageShutoffIcon size={14} />
                  {outageCut ? "↺ Restore Normal Flow" : "Shut Down This Plant"}
                </button>
              </div>
            )}
          </div>

          {focusedTown && (
            <div className="focused-town-card">
              <div className="focused-town-head">
                <strong>{focusedTown.name}</strong>
                <span
                  className={`status-pill ${
                    !focusedTown.isSinglePointOfFailure
                      ? "safe"
                      : focusedTown.hasLocalWells && focusedTown.localWellCount > 0
                        ? "amber"
                        : "alert"
                  }`}
                >
                  {!focusedTown.isSinglePointOfFailure
                    ? `Covered by ${shortLabel(focusedTown.backupSuppliers?.[0]?.name || "Backup", 18)}`
                    : (focusedTown.emergencyBackupSuppliers?.length || 0) > 0
                      ? `Emergency Tie (${focusedTown.emergencyBackupSuppliers![0].avail}): ${shortLabel(focusedTown.emergencyBackupSuppliers![0].name, 16)}`
                      : focusedTown.hasLocalWells && focusedTown.localWellCount > 0
                        ? `0 Permanent Backups · Has ${focusedTown.localWellCount} Local Well${focusedTown.localWellCount === 1 ? "" : "s"}`
                        : "0 Permanent · 0 Emergency · 0 Wells"}
                </span>
              </div>
              <div style={{ fontSize: 12, color: "var(--ink-2)" }}>
                {focusedTown.pop.toLocaleString()} residents ({focusedTown.city || focusedTown.state}) ·{" "}
                {!focusedTown.isSinglePointOfFailure
                  ? `Stays covered by ${focusedTown.backupSuppliers.map((b) => b.name).slice(0, 3).join(", ")}.`
                  : (focusedTown.emergencyBackupSuppliers?.length || 0) > 0
                    ? `Has 0 other permanent wholesale suppliers besides ${shortLabel(outage.hub.name, 22)}, but EPA records an official Emergency/Seasonal intertie (${focusedTown.emergencyBackupSuppliers!.map((e) => `${e.name} [${e.avail}]`).slice(0, 2).join(", ")}) that operators can open during an outage${focusedTown.hasLocalWells && focusedTown.localWellCount > 0 ? `, plus ${focusedTown.localWellCount} local well(s)` : ""}.`
                    : focusedTown.hasLocalWells && focusedTown.localWellCount > 0
                      ? `Has 0 other permanent or emergency wholesale interties besides ${shortLabel(outage.hub.name, 22)}, but operates ${focusedTown.localWellCount} active local groundwater well(s) that may provide partial local fallback (well capacity not modeled).`
                      : `Depends solely on ${shortLabel(outage.hub.name, 22)} with 0 other permanent or emergency EPA wholesale interties and 0 local groundwater wells.`}
              </div>
              <div className="act-btns" style={{ marginTop: 6 }}>
                <button type="button" className="btn primary" onClick={() => onInspectSystem(focusedTown.id)}>
                  Check Its Tap Water →
                </button>
                {focusedTown.isSinglePointOfFailure && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => handleRunPlanner(outage.hub.id, focusedTown.id)}
                  >
                    +1 Backup Pipe (≤ 35 km)
                  </button>
                )}
                <button type="button" className="btn" onClick={() => onFocusOutageTown(null)}>
                  Clear Focus
                </button>
              </div>
            </div>
          )}

          {focusedBackupSupplier && (
            <div className="focused-town-card">
              <div className="focused-town-head">
                <strong>{focusedBackupSupplier.name}</strong>
                <span className="status-pill safe">Real Backup Supplier</span>
              </div>
              <div style={{ fontSize: 12, color: "var(--ink-2)" }}>
                Independent permanent EPA supplier ({focusedBackupSupplier.id}) that continues feeding covered towns
                even if {shortLabel(outage.hub.name, 22)} shuts down.
              </div>
              <div className="act-btns" style={{ marginTop: 6 }}>
                <button type="button" className="btn primary" onClick={() => onInspectSystem(focusedBackupSupplier.id)}>
                  Check Its Tap Water →
                </button>
                <button type="button" className="btn" onClick={() => onFocusOutageTown(null)}>
                  Clear Focus
                </button>
              </div>
            </div>
          )}

          {outage.towns.length > 0 && (
            <div className="gauge-card">
              <div className="gauge-top">
                <span>
                  {outageCut
                    ? "Residents Without a Backup Wholesaler"
                    : "Currently Cut Off (Normal Flow)"}
                </span>
                <strong style={{ color: stripeColor }}>{cutPop.toLocaleString()}</strong>
              </div>
              <div className="ruler">
                <div
                  className="ruler-fill"
                  style={{
                    width: `${!outageCut ? 4 : Math.max(6, Math.round((cutPop / Math.max(1, outage.spofPop + outage.backupPop)) * 100))}%`,
                    background: stripeColor,
                  }}
                />
              </div>
              <div className="ruler-labels">
                <span>
                  {outageCut
                    ? `Not Covered: ${cutTowns} of ${outage.towns.length}${rescuedTownsCount > 0 ? ` (−${rescuedPopCount.toLocaleString()} rescued by +1 tie)` : ""}`
                    : `If shut down: ${outage.spofTowns} of ${outage.towns.length} have no backup wholesaler (${outage.spofPop.toLocaleString()} people)`}
                </span>
                <span>Backup Wholesaler: {outage.backupTowns + rescuedTownsCount}</span>
              </div>
            </div>
          )}

          {outage.spofTowns > 0 && defaultPlannerTargetId && (
            <div className="planner-card" data-testid="planner-card">
              <div className="planner-head">
                <strong>Counterfactual "+1 Backup Pipe" Planner (≤ 35 km)</strong>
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
                  value={defaultPlannerTargetId}
                  onChange={(e) => {
                    const tid = e.target.value;
                    setPlannerTargetId(tid);
                    if (plannerRes) void handleRunPlanner(outage.hub.id, tid);
                  }}
                >
                  {plannerOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn primary"
                  data-testid="planner-find-btn"
                  disabled={plannerLoading}
                  onClick={() => handleRunPlanner(outage.hub.id, defaultPlannerTargetId)}
                >
                  {plannerLoading ? "Querying…" : "Find Real Neighbors"}
                </button>
              </div>

              {plannerErr && <div className="planner-err">{plannerErr}</div>}

              {plannerRes && (
                <div className="planner-results">
                  <div className="planner-meta">
                    <span>
                      Connecting <strong>{shortLabel(plannerRes.targetName, 22)}</strong> rescues{" "}
                      <strong>{plannerRes.rescuedCount}</strong>{" "}
                      {plannerRes.rescuedCount === 1 ? "utility" : "utilities"} (
                      <strong>{plannerRes.rescuedPop.toLocaleString()}</strong> residents)
                    </span>
                    <span className="planner-ms">{plannerRes.elapsedMs} ms</span>
                  </div>
                  {plannerRes.candidates.length === 0 ? (
                    <div className="planner-empty">
                      No surviving US utility with pop &gt; 0 found within 35 km in EPA records.
                    </div>
                  ) : (
                    <div className="planner-cand-list">
                      {plannerRes.candidates.map((cand) => {
                        const isActive =
                          simulatedIntertie?.candidate.id === cand.id &&
                          simulatedIntertie?.targetId === plannerRes.targetId;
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
                                  targetId: plannerRes.targetId,
                                  targetName: plannerRes.targetName,
                                  targetLat: plannerRes.targetLat,
                                  targetLon: plannerRes.targetLon,
                                  rescuedTownIds: plannerRes.rescuedTownIds,
                                  rescuedCount: plannerRes.rescuedCount,
                                  rescuedPop: plannerRes.rescuedPop,
                                  cypher: plannerRes.cypher,
                                  elapsedMs: plannerRes.elapsedMs,
                                });
                              }
                            }}
                          >
                            <div className="planner-cand-main">
                              <strong>{shortLabel(cand.name, 22)}</strong>
                              <span className="planner-cand-sub">
                                {cand.city}, {cand.state} · {cand.distanceKm} km · {cand.pop.toLocaleString()} pop
                              </span>
                            </div>
                            <span className={`status-pill ${isActive ? "safe" : cand.isIndependentOrigin ? "water" : "amber"}`}>
                              {isActive ? "✓ Active Tie" : cand.isIndependentOrigin ? "Own Source" : "Other Hub"}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {simulatedIntertie && (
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
          )}

          {outage.towns.length > 0 && (
            <div>
              <div className="sec-cap">
                <span>
                  {outageCut
                    ? `Not Covered — No Backup Wholesaler (${outage.spofTowns} · ${outage.spofPop.toLocaleString()} people)`
                    : `Single Wholesale Supplier — At Risk If Shut Down (${outage.spofTowns} · ${outage.spofPop.toLocaleString()} people)`}
                </span>
              </div>
              <div className="town-grid" style={{ marginTop: 7 }}>
                {uncoveredTowns.slice(0, 6).map((t) => {
                  const isSimRescued = Boolean(outageCut && rescuedSet.has(t.id));
                  const hasEmerg = (t.emergencyBackupSuppliers?.length || 0) > 0;
                  const hasWells = Boolean(t.hasLocalWells && t.localWellCount > 0);
                  const pillTone = isSimRescued
                    ? "safe"
                    : !outageCut
                      ? hasEmerg || hasWells
                        ? "amber"
                        : "water"
                      : hasEmerg || hasWells
                        ? "amber"
                        : "alert";
                  const pillLabel = isSimRescued
                    ? "Rescued (+1 Tie)"
                    : hasEmerg
                      ? `Emergency Tie (${t.emergencyBackupSuppliers![0].avail})`
                      : hasWells
                        ? `Has ${t.localWellCount} Local Well${t.localWellCount === 1 ? "" : "s"}`
                        : outageCut
                          ? "0 Backup · 0 Wells"
                          : "Only 1 Source";
                  return (
                    <div
                      key={t.id}
                      className={`town-pill ${isSimRescued ? "ok" : outageCut ? "dry" : ""} ${focusedOutageTownId === t.id ? "focused" : ""}`}
                      onClick={() => onFocusOutageTown(t.id)}
                    >
                      <span>
                        <strong>{shortLabel(t.name, 20)}</strong> · {t.pop.toLocaleString()}
                      </span>
                      <span className={`status-pill ${pillTone}`}>{pillLabel}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {coveredTowns.length > 0 && (
            <div>
              <div className="sec-cap">
                <span>
                  Covered by Another Real Supplier ({outage.backupTowns} · {outage.backupPop.toLocaleString()} people)
                </span>
              </div>
              <div className="town-grid" style={{ marginTop: 7 }}>
                {coveredTowns.slice(0, 6).map((t) => {
                  const supName = t.backupSuppliers?.[0]
                    ? shortLabel(t.backupSuppliers[0].name, 16)
                    : `${t.independentBackupSuppliers} backup(s)`;
                  return (
                    <div
                      key={t.id}
                      className={`town-pill ${outageCut ? "ok" : ""} ${focusedOutageTownId === t.id ? "focused" : ""}`}
                      onClick={() => onFocusOutageTown(t.id)}
                    >
                      <span>
                        <strong>{shortLabel(t.name, 18)}</strong> · {t.pop.toLocaleString()}
                      </span>
                      <span className="status-pill safe">
                        Covered by {supName}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <details className="epa-drawer">
            <summary>Test a Flood or Spill Area (Anywhere in US) ▸</summary>
            <div className="epa-body" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ fontFamily: "var(--sans)", fontSize: 12, color: "var(--ink-2)" }}>
                Drag a box over any flooded or contaminated area on the map to see which towns outside the zone lose
                their tap water.
              </div>
              <button className={`btn ${drawingBBox ? "ink" : ""}`} onClick={onToggleDrawBBox} style={{ alignSelf: "flex-start" }}>
                <HazardBoxIcon size={14} />
                {drawingBBox ? "Drag Box on Map Now..." : "Draw Disaster Area on Map"}
              </button>
            </div>
          </details>

          <details className="epa-drawer">
            <summary>National Example Hubs (Demo Shortcuts) ▾</summary>
            <div className="epa-body" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ fontFamily: "var(--sans)", fontSize: 11.5, color: "var(--ink-2)" }}>
                Unrelated to the current city — quick national demos to inspect how mega-hub shutdowns cascade across
                100+ towns (or click/search any US city to check its own local plant).
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {[
                  { id: "MI0002838", label: "Detroit · GLWA (115 towns)" },
                  { id: "CA1910087", label: "SoCal · MWD (116 towns)" },
                  { id: "IL0316000", label: "Chicago, IL (321 towns)" },
                ].map((hp) => (
                <button
                  key={hp.id}
                  type="button"
                  className="btn"
                  onClick={() => onSelectOutageHub(hp.id)}
                >
                  {hp.label}
                </button>
              ))}
              </div>
            </div>
          </details>

          <div className="action-strip">
            <div className="act-line">
              <span className="act-icon">
                <HomeResidentIcon size={15} />
              </span>
              <div>
                <strong>Preparedness tip:</strong> Single-source towns should keep a 3-day emergency drinking water
                supply (1 gal/person/day) and subscribe to local boil-water alerts.
              </div>
            </div>
            <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 4 }}>
              Based on EPA permanent wholesale links (emergency tanker/pressure capacity not modeled).
            </div>
          </div>
        </div>
      </aside>
    );
  }

  // MODE 1: Trace My Tap — Clean US Overview Landing (no specific city route pre-selected on boot!)
  if (!activePwsid) {
    const STARTER_INVESTIGATIONS = [
      { id: "TX1050002", title: "Kyle, TX", tag: "2-hop hidden TTHM", desc: "0 local & 0 seller viols — 2 hops upstream to San Marcos via pop=0 GBRA relay.", tone: "alert" },
      { id: "MD0130002", title: "Howard County / Columbia, MD", tag: "EPA false-'Y' caught", desc: "286k residents — EPA marks pipe treated ('Y') despite 0 local treatment plants.", tone: "alert" },
      { id: "CA3410010", title: "Sacramento (Rosemont), CA", tag: "OPEN LCR + PFOS", desc: "Active upstream Lead & Copper notice + local PFOS 13.4 ppt (3.4× 2024 MCL).", tone: "alert" },
      { id: "FL4130871", title: "Miami-Dade, FL", tag: "PFOS 8.2× 2024 MCL", desc: "2.38M residents — 0 SDWA PFAS violations yet, but EPA UCMR 5 shows 33.0 ppt PFOS.", tone: "amber" },
      { id: "TX0840003", title: "Galveston, TX", tag: "Targeted treatment", desc: "Verified downstream Polyphosphate Corrosion Inhibitor on file in EPA sdwis.treatment.", tone: "safe" },
    ];
    return (
      <aside className={`inspector ${sheetCls}`}>
        <div className="inspector-stripe" style={{ background: "var(--water)" }} />
        {renderSheetHandle("US Water Network · Tap any city", false)}
        <div className="inspector-scroll">
          <div>
            <div className="kicker-row">
              <span>50-State US EPA SDWA · Relate Graph</span>
              <span className="status-pill water">Live WASM</span>
            </div>
            <h1 className="hero-title">Trace Any US Tap</h1>
            <p className="hero-lead">
              Tap anywhere on the US map or search a city, ZIP, or water utility to trace multi-hop
              upstream suppliers, verified EPA treatment chemistry, UCMR 5 PFAS tests, and backup pipes.
            </p>
          </div>

          <div className="overview-metrics-grid">
            <div className="overview-metric">
              <strong>18,593</strong>
              <span>US Water Systems</span>
            </div>
            <div className="overview-metric">
              <strong>15,129</strong>
              <span>Permanent Pipes</span>
            </div>
            <div className="overview-metric">
              <strong>33,746</strong>
              <span>EPA Chem Processes</span>
            </div>
            <div className="overview-metric">
              <strong>7,289</strong>
              <span>UCMR 5 PFAS Tests</span>
            </div>
          </div>

          <div>
            <div className="sec-cap" style={{ marginBottom: 8 }}>
              <span>Start With a Verified Investigation</span>
              <span>Click to Trace</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
              {STARTER_INVESTIGATIONS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className="starter-case-card"
                  onClick={() => onInspectSystem(c.id)}
                >
                  <div className="starter-case-top">
                    <strong>{c.title}</strong>
                    <span className={`status-pill ${c.tone}`}>{c.tag}</span>
                  </div>
                  <div className="starter-case-desc">{c.desc}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="caveat-box">
            <strong>100% Public-Domain Federal Data · $0 · Zero API Keys:</strong> Runs directly in your
            browser via <code>@relate/relate-wasm</code>. Switch to <strong>2. If a Plant Fails</strong> to
            simulate regional shutdowns or <strong>3. National Audit &amp; Proof</strong> for the full EPA{" "}
            <code>pop=0</code> ledger and 900-call AI benchmark.
          </div>
        </div>
      </aside>
    );
  }

  if (!trace) {
    return (
      <aside className={`inspector ${sheetCls}`}>
        <div className="inspector-stripe" style={{ background: "var(--water)" }} />
        {renderSheetHandle("Tracing supply chain...")}
        <div className="inspector-scroll">
          <p className="hero-lead">Querying live US EPA graph in Relate WASM...</p>
        </div>
      </aside>
    );
  }

  const { target, verdict, upstreamChains, filterGuidance, tapSamples, evidenceLinks } = trace;
  const pIdx = verdict.primaryChainIndex;
  const primaryChain =
    (pIdx != null && upstreamChains[pIdx]) ||
    upstreamChains[0] ||
    null;

  // Exact 1-to-1 4-color parity with the US Overview dot (`build_us_dots.py`) & opened map marker across ALL upstream chains:
  // Red (alert) · Golden Amber (amber / PFAS > MCL) · Emerald Green (safe: Re-Treated) · Hydro Blue (water: Clean)
  const hasPfasCaution =
    Boolean(target.pfasAbove2024Mcl) ||
    (!target.pfasTested &&
      upstreamChains.some(
        (ch) =>
          Boolean(ch.isPurePurchasedChain) &&
          (ch.chainNodes || []).slice(0, -1).some((cn) => Boolean(cn.pfasAbove2024Mcl))
      ));
  const visualTone: "alert" | "amber" | "safe" | "water" =
    verdict.severity === "alert"
      ? "alert"
      : verdict.severity === "amber" || hasPfasCaution
        ? "amber"
        : verdict.tier === "UPSTREAM_RETREATED_OR_SUPPLEMENTAL"
          ? "safe"
          : "water";
  const stripeColor =
    visualTone === "alert"
      ? "var(--alert)"
      : visualTone === "amber"
        ? "var(--amber)"
        : visualTone === "safe"
          ? "var(--safe)"
          : "var(--water)";

  const chainNodes: WaterSystemNode[] = primaryChain ? primaryChain.chainNodes : [target];
  const clampedIdx = Math.min(selectedStationIdx, chainNodes.length - 1);
  const selectedNode = chainNodes[clampedIdx];
  const email = buildUtilityEmail(trace);
  const phone = formatUsPhone(target.officePhone);
  const actionPlan = buildActionPlan(trace);

  const renderEmailComposer = () => {
    if (!emailComposerOpen) return null;
    return (
      <div className="email-composer-box" role="region" aria-label="Drafted utility inquiry email">
        <div className="email-composer-head">
          <strong>Pre-Filled Utility Inquiry Draft</strong>
          <button
            type="button"
            className="hint-dismiss"
            onClick={() => setEmailComposerOpen(false)}
            aria-label="Close email draft"
            style={{ color: "var(--ink-2)" }}
          >
            ×
          </button>
        </div>
        <div className="email-composer-subject">
          <span>Subject:</span> {email.subject}
        </div>
        <pre className="email-composer-body">{email.body}</pre>
        <div className="act-btns" style={{ marginTop: 8 }}>
          <a className="btn primary" href={email.mailtoHref} title="Open directly in your default Mail app">
            <MailIcon size={13} /> Open Mail App
          </a>
          <a
            className="btn"
            href={email.gmailHref}
            target="_blank"
            rel="noopener noreferrer"
            title="Open pre-filled draft in Gmail web"
          >
            <ExternalLinkIcon size={12} /> Gmail Web
          </a>
          <a
            className="btn"
            href={email.outlookHref}
            target="_blank"
            rel="noopener noreferrer"
            title="Open pre-filled draft in Outlook Web"
          >
            <ExternalLinkIcon size={12} /> Outlook Web
          </a>
          <button
            type="button"
            className="btn"
            onClick={() => handleCopyEmail(email.subject, email.body)}
          >
            {emailCopied ? "✓ Email Copied" : "Copy Email"}
          </button>
        </div>
      </div>
    );
  };

  // Build visual threshold ruler from real primary violation (normalizing UG/L <-> mg/L!)
  const topViol = primaryChain?.violations[0] || trace.directViolations[0] || null;

  // Deduplicate filter recommendations (works first, then what does NOT fix!)
  // Prioritize filters for the primary unmitigated contaminant (`topViol.contaminant`) so mixed
  // chemical + microbial histories never display contradictory Boil vs Don't-Boil advice together.
  // Respects status-aware actionPlan: e.g. NEVER shows "Boil Water" for a RESOLVED past microbial notice,
  // and ALWAYS shows PFAS-specific NSF-53/NSF-58 guidance when EPA UCMR 5 PFAS exceeds EPA's 2024 MCL!
  const primaryContamName = (topViol?.contaminant || "").toLowerCase();
  const primaryOnlyFilters = primaryContamName
    ? filterGuidance.filter((fg) => (fg.contaminant || "").toLowerCase() === primaryContamName)
    : [];
  const orderedFilters = primaryOnlyFilters.length > 0 ? primaryOnlyFilters : filterGuidance;
  const seenFilters = new Set<string>();
  const uniqFilters = actionPlan.showViolationFilters
    ? orderedFilters.filter((fg) => {
        const k = `${fg.filterId}:${fg.works}`;
        if (seenFilters.has(k)) return false;
        seenFilters.add(k);
        return true;
      })
    : [];
  const effectiveFilters = uniqFilters.filter((f) => f.works).slice(0, 2);
  const ineffectiveFilters = uniqFilters.filter((f) => !f.works).slice(0, 2);

  const displayEffectiveFilters =
    effectiveFilters.length > 0
      ? effectiveFilters
      : actionPlan.showPfasFilters
        ? PFAS_FILTER_ROWS.filter((f) => f.works)
        : [];
  const displayIneffectiveFilters =
    effectiveFilters.length > 0
      ? ineffectiveFilters
      : actionPlan.showPfasFilters
        ? PFAS_FILTER_ROWS.filter((f) => !f.works)
        : [];

  const renderActionGuidance = (prefix: string) => {
    const badgeTone =
      actionPlan.urgency === "urgent" ? "alert" : actionPlan.urgency === "advisory" ? "amber" : "safe";
    return (
      <>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 5,
            padding: "8px 10px",
            borderRadius: 8,
            background:
              actionPlan.urgency === "urgent"
                ? "#FFF5F4"
                : actionPlan.urgency === "advisory"
                  ? "#FFF9EE"
                  : "#F1F9F4",
            border:
              actionPlan.urgency === "urgent"
                ? "1px solid #F2C4BE"
                : actionPlan.urgency === "advisory"
                  ? "1px solid #EBD1A0"
                  : "1px solid #C6E6D2",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <strong style={{ fontSize: 12.5, color: "var(--ink)" }}>{actionPlan.headline}</strong>
            <span className={`status-pill ${badgeTone}`}>{actionPlan.statusTag}</span>
          </div>
          <ul style={{ margin: "2px 0 0 16px", padding: 0, fontSize: 12, lineHeight: 1.45, color: "var(--ink-2)" }}>
            {actionPlan.steps.map((st, idx) => (
              <li key={`${prefix}-step-${idx}`} style={{ marginBottom: 3 }}>
                {st}
              </li>
            ))}
          </ul>
        </div>
        {displayEffectiveFilters.length > 0 && (
          <div className="filter-list">
            {displayEffectiveFilters.map((f) => (
              <div className="filter-row" key={`${prefix}-${f.filterId}-y`}>
                <span className="act-icon safe" style={{ width: 20, height: 20 }}>
                  <FilterCartridgeIcon size={13} />
                </span>
                <div>
                  <span className="filter-badge yes">WORKS</span>{" "}
                  <strong>{f.filterName}</strong> — {f.note}
                </div>
              </div>
            ))}
            {displayIneffectiveFilters.map((f) => (
              <div className="filter-row no" key={`${prefix}-${f.filterId}-n`}>
                <span className="filter-badge no">NOT EFFECTIVE</span>
                <div>
                  <strong>{f.filterName}:</strong> {f.note}
                </div>
              </div>
            ))}
          </div>
        )}
      </>
    );
  };
  let gaugeTitle = "Supply-Chain Compliance Window (2022–2026)";
  let gaugeValue = verdict.tier === "NO_RECORDED_VIOLATION" ? "0 VIOLATIONS" : verdict.subStatus;
  let gaugePct = verdict.severity === "safe" ? 100 : 88;
  let gaugeLimitPct: number | null = null;
  let gaugeLeft = "2022";
  let gaugeMid = "EPA SDWA 2026Q3";
  let gaugeRight = "2026";
  let gaugeNote = verdict.label;

  if (topViol) {
    let measNum = parseNumeric(topViol.measure);
    const mclNum = parseNumeric(topViol.mcl);
    const measUnit = (topViol.unit || "").toUpperCase();
    const mclUnit = (topViol.mcl || "").toUpperCase();
    if (measNum !== null && mclNum !== null && measUnit.includes("UG/L") && mclUnit.includes("MG/L")) {
      measNum = measNum / 1000;
    }
    if (measNum !== null && mclNum !== null && mclNum > 0) {
      const maxScale = Math.max(mclNum * 1.25, measNum * 1.15);
      gaugeTitle = `${topViol.contaminant} (${topViol.category} · Viol ${topViol.violationId})`;
      gaugeValue = `${measNum.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")} mg/L`;
      gaugePct = Math.min(100, Math.round((measNum / maxScale) * 100));
      gaugeLimitPct = Math.round((mclNum / maxScale) * 100);
      gaugeLeft = "0.000";
      gaugeMid = `EPA Limit: ${topViol.mcl}`;
      gaugeRight = `${maxScale.toFixed(3)} mg/L`;
      gaugeNote = `${topViol.status}${topViol.rtcDate ? ` · RTC ${topViol.rtcDate}` : " · STILL OPEN"}${topViol.enfCode ? ` · Enforcement: ${topViol.enfCode}` : ""}`;
    } else {
      gaugeTitle = `${topViol.contaminant} (Viol ${topViol.violationId})`;
      gaugeValue = topViol.isOpen ? "OPEN / UNADDRESSED" : topViol.status.toUpperCase();
      gaugePct = 100;
      gaugeLeft = `Began ${topViol.beginDate}`;
      gaugeMid = topViol.hasSox ? "SOX Compliance Achieved" : topViol.category;
      gaugeRight = topViol.rtcDate ? `RTC ${topViol.rtcDate}` : "No RTC Date";
      gaugeNote =
        verdict.tier === "UPSTREAM_RETREATED_OR_SUPPLEMENTAL"
          ? verdict.label
          : topViol.enfDesc || `Status: ${topViol.status}`;
    }
  }

  const selLink = evidenceLinks.find((l) => l.pwsid === selectedNode.id) || evidenceLinks[0];
  const selViol =
    clampedIdx === 0 && primaryChain
      ? primaryChain.violations[0]
      : clampedIdx === chainNodes.length - 1
        ? trace.directViolations[0]
        : null;

  const renderMatchBadge = () =>
    locationMatchBadge ? (
      <div className={`match-badge ${locationMatchBadge.kind}`}>
        <EvidenceSealIcon size={13} />
        <span>{locationMatchBadge.label}</span>
      </div>
    ) : null;

  const upstreamPfasNode =
    !target.pfasAbove2024Mcl && !target.pfasTested
      ? upstreamChains
          .filter((ch) => ch.isPurePurchasedChain)
          .flatMap((ch) => ch.chainNodes.slice(0, -1))
          .find((n) => n.pfasAbove2024Mcl && n.pfasSummary) || null
      : null;

  const renderEpaContextNotices = () => {
    const hasLocalPfas = Boolean(target.pfasAbove2024Mcl && target.pfasSummary);
    const hasUpPfas = Boolean(upstreamPfasNode);
    const hasSigDef = Boolean(target.sigDeficiencyCount && target.sigDeficiencyCount > 0);
    if (!hasLocalPfas && !hasUpPfas && !hasSigDef) return null;
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
        {hasLocalPfas && (
          <div
            style={{
              background: "#FFF5F4",
              border: "1px solid #F2C4BE",
              borderLeft: "3px solid var(--alert)",
              borderRadius: 7,
              padding: "7px 10px",
              fontSize: 11.8,
              lineHeight: 1.4,
              color: "var(--ink)",
            }}
          >
            <strong>EPA UCMR 5 PFAS Detection:</strong> {target.pfasSummary}.{" "}
            <span style={{ color: "var(--ink-2)" }}>
              (EPA 2024 PFAS limits take effect 2029, so PFAS does not appear in SDWA violations yet — NSF-53 Carbon or NSF-58 RO reduces PFAS.)
            </span>
          </div>
        )}
        {hasUpPfas && upstreamPfasNode && (
          <div
            style={{
              background: "#FFF8EB",
              border: "1px solid #EBD1A0",
              borderLeft: "3px solid var(--amber)",
              borderRadius: 7,
              padding: "7px 10px",
              fontSize: 11.8,
              lineHeight: 1.4,
              color: "var(--ink)",
            }}
          >
            <strong>Upstream EPA UCMR 5 PFAS Blind Spot:</strong> {target.name} was not tested in UCMR 5, but upstream wholesaler{" "}
            <strong>{upstreamPfasNode.name}</strong> detected <strong>{upstreamPfasNode.pfasSummary}</strong>.{" "}
            <span style={{ color: "var(--ink-2)" }}>(NSF-53 Carbon or NSF-58 RO reduces PFAS.)</span>
          </div>
        )}
        {hasSigDef && (
          <div
            style={{
              background: "#FBF8F1",
              border: "1px solid #DDD4C2",
              borderLeft: "3px solid var(--amber)",
              borderRadius: 7,
              padding: "6px 10px",
              fontSize: 11.5,
              lineHeight: 1.4,
              color: "var(--ink-2)",
            }}
          >
            <strong>EPA Sanitary Survey (2022–2026):</strong> {target.sigDeficiencyCount} physical Significant Deficiency finding(s) on file
            {target.sigDeficiencyAreas ? ` (${target.sigDeficiencyAreas}` : ""}
            {target.sigDeficiencyDate ? `, latest ${target.sigDeficiencyDate})` : target.sigDeficiencyAreas ? ")" : ""}.
          </div>
        )}
      </div>
    );
  };

  // FULLSCREEN EDITORIAL 2-COLUMN READING DOSSIER (scrolls naturally — unified Minimize button docked at top-left edge of box!)
  if (fullReportOpen) {
    return (
      <section className="full-report-overlay" aria-label="Full WaterChain Evidence Report">
        <div className="full-report-header-strip">
          <div className="full-report-sticky-inner">
            <div className="full-report-bar-left">
              <button
                type="button"
                className="panel-edge-expand-btn active"
                onClick={onCloseFullReport}
                title="Minimize back to map (Esc)"
                aria-label="Minimize panel to map"
              >
                <CollapseMapIcon size={14} />
                <span>Minimize</span>
              </button>
              <span className="kicker-row" style={{ fontSize: 11.5 }}>
                {target.name} · {target.id} · Official US EPA SDWA ({trace.submissionQuarter})
              </span>
            </div>
            <div className="full-report-bar-right">
              <button type="button" className="btn primary" onClick={() => openPrintableEvidenceReport(trace)}>
                <DownloadReportIcon size={14} /> Download Printable Report
              </button>
              <button
                type="button"
                className="btn"
                title="Download minimal replayable Relate Cypher 25 proof script runnable offline in relate query --database :memory:"
                onClick={() =>
                  downloadBlob(
                    buildWitnessCypherProof(trace),
                    `waterchain-witness-${target.id}.cypher`,
                    "text/plain;charset=utf-8"
                  )
                }
              >
                Witness .CYPHER
              </button>
              <a className="btn" href={email.mailtoHref} title="Open pre-filled draft in your Mail app">
                <MailIcon size={14} /> Open Mail App
              </a>
              <button type="button" className="btn" onClick={handleCopyShareLink}>
                {linkCopied ? "✓ Link Copied" : "Share Link"}
              </button>
            </div>
          </div>
        </div>

        <div className="full-report-body">
          <div className="full-report-grid">
            {/* LEFT COLUMN: Verdict, Gauge, Journey Schematic, What You Should Do */}
            <div className="full-report-col">
              <div className="fr-card" style={{ borderTop: `4px solid ${stripeColor}` }}>
                {renderMatchBadge()}
                <div className="kicker-row" style={{ marginTop: locationMatchBadge ? 8 : 0 }}>
                  <span>
                    {target.city || target.state}, {target.state} · {target.id}
                  </span>
                  <span className={`status-pill ${visualTone}`}>{verdict.label}</span>
                </div>
                <h1 className="hero-title" style={{ fontSize: 30, marginTop: 6 }}>
                  {target.name}
                </h1>
                <div className="hero-sub">
                  {target.pop.toLocaleString()} residents · {trace.directViolations.length} local EPA health violations ·{" "}
                  {primaryChain
                    ? `${primaryChain.hops} hop(s) upstream (${formatPrimarySource(target.primarySource)})`
                    : `Self-Supplied Local System (0 wholesale supply hops · ${formatPrimarySource(target.primarySource)})`}
                </div>
                {watershedHighlight && (
                  <div className="inspector-watershed-pill" style={{ marginTop: 10 }}>
                    {watershedHighlight.sourceKind === "groundwater" ? (
                      <WellheadIcon size={14} color="#0F6FB8" />
                    ) : (
                      <WaterIntakeIcon size={14} color="#0F6FB8" />
                    )}
                    <span>
                      <strong>Source Water:</strong> {watershedHighlight.displayLabel}
                    </span>
                  </div>
                )}
                <p className="hero-lead" style={{ fontSize: 14.5, marginTop: 12 }}>
                  {verdict.summary}
                </p>
                {renderEpaContextNotices()}
              </div>

              {/* Actionable Next Steps + Status-Aware NSF Filter Matrix */}
              <div className="action-strip">
                <div className="sec-cap">
                  <span>What You Should Do</span>
                  <span>Status- &amp; Contaminant-Specific Guidance</span>
                </div>
                {renderActionGuidance("fr")}
                <div className="act-btns">
                  <button
                    type="button"
                    className="btn primary"
                    aria-expanded={emailComposerOpen}
                    onClick={() => setEmailComposerOpen((v) => !v)}
                  >
                    <MailIcon size={14} /> {emailComposerOpen ? "Hide Email Draft" : "Send Utility Email"}
                  </button>
                  {phone && (
                    <a
                      className="btn"
                      href={phone.telHref}
                      title={`Call official utility office: ${phone.display}`}
                      aria-label={`Call official utility office ${phone.display}`}
                    >
                      <PhoneIcon size={14} /> Call {phone.display}
                    </a>
                  )}
                  <button
                    className="btn"
                    onClick={() =>
                      downloadBlob(
                        buildMarkdownEvidenceReport(trace),
                        `waterchain-evidence-${target.id}.md`,
                        "text/markdown;charset=utf-8"
                      )
                    }
                  >
                    Download .MD
                  </button>
                  <button
                    className="btn"
                    onClick={() =>
                      downloadBlob(
                        JSON.stringify(trace, null, 2),
                        `waterchain-evidence-${target.id}.json`,
                        "application/json"
                      )
                    }
                  >
                    Download .JSON
                  </button>
                </div>
                {renderEmailComposer()}
              </div>

              {/* Threshold Gauge */}
              <div className="gauge-card">
                <div className="gauge-top">
                  <span>{gaugeTitle}</span>
                  <strong style={{ color: stripeColor }}>{gaugeValue}</strong>
                </div>
                <div className="ruler">
                  <div className="ruler-fill" style={{ width: `${gaugePct}%`, background: stripeColor }} />
                  {gaugeLimitPct !== null && <div className="ruler-limit" style={{ left: `${gaugeLimitPct}%` }} />}
                </div>
                <div className="ruler-labels">
                  <span>{gaugeLeft}</span>
                  <span>{gaugeMid}</span>
                  <span>{gaugeRight}</span>
                </div>
                <div style={{ fontSize: 11.5, color: "var(--ink-2)", marginTop: 6 }}>{gaugeNote}</div>
              </div>

              {/* Interactive Water's Journey Schematic */}
              <div className="fr-card">
                <div className="sec-cap" style={{ marginBottom: 8 }}>
                  <span>Water&apos;s Journey (Click Any Station)</span>
                  <span>Origin → Tap</span>
                </div>
                <div className="pipe-schematic">
                  {chainNodes.map((n, idx) => {
                    const isOrigin = idx === 0 && chainNodes.length > 1;
                    const isTap = idx === chainNodes.length - 1;
                    const isRelay = !isOrigin && !isTap;
                    const bg = isOrigin
                      ? primaryChain && primaryChain.violations.length > 0
                        ? verdict.tier === "UPSTREAM_RETREATED_OR_SUPPLEMENTAL"
                          ? "#B8650A"
                          : "#C93326"
                        : "#0F6FB8"
                      : isRelay
                        ? "#B8650A"
                        : verdict.tier === "UPSTREAM_RETREATED_OR_SUPPLEMENTAL"
                          ? "#187D52"
                          : "#0F6FB8";
                    const verdictIsMitigated = verdict.tier === "UPSTREAM_RETREATED_OR_SUPPLEMENTAL";
                    const treatedUpToHere =
                      verdictIsMitigated &&
                      Boolean(
                        primaryChain?.chainPipes.slice(0, idx + 1).some((p) => p?.buyerTreated === "Y") ||
                          verdict.subStatus === "TARGETED_TREATMENT"
                      );
                    const pipeCol =
                      treatedUpToHere || (verdictIsMitigated && primaryChain && !primaryChain.isPurePurchasedChain)
                        ? "#187D52"
                        : primaryChain && primaryChain.violations.length > 0 && primaryChain.isPurePurchasedChain
                          ? verdict.tier === "UNKNOWN"
                            ? "#B8650A"
                            : "#C93326"
                          : "#0F6FB8";
                    return (
                      <React.Fragment key={`fr-${n.id}-${idx}`}>
                        <div
                          className={`sch-node ${idx === clampedIdx ? "active" : ""}`}
                          onClick={() => onSelectStation(idx)}
                        >
                          <div className="sch-icon" style={{ background: bg }}>
                            {isOrigin ? (
                              n.intakeNames ? (
                                <WaterIntakeIcon size={16} color="#FDFBF7" />
                              ) : (
                                <TreatmentPlantIcon size={16} color="#FDFBF7" />
                              )
                            ) : isRelay ? (
                              <PipelineValveIcon size={16} color="#FDFBF7" />
                            ) : (
                              <WaterTowerIcon size={16} color="#FDFBF7" />
                            )}
                          </div>
                          <div className="sch-lbl">{shortLabel(n.name, 14)}</div>
                          <div className="sch-sub">
                            {n.pop === 0 ? "EPA pop=0" : `${Math.round(n.pop / 1000) || "<1"}k pop`}
                          </div>
                        </div>
                        {idx < chainNodes.length - 1 && (
                          <div className="sch-pipe" style={{ background: pipeCol, color: pipeCol }} />
                        )}
                      </React.Fragment>
                    );
                  })}
                </div>
                <div className="station-detail" style={{ marginTop: 8 }}>
                  <div>
                    <strong>{selectedNode.name}</strong> (<code>{selectedNode.id}</code>) · {selectedNode.city},{" "}
                    {selectedNode.state} · {formatPrimarySource(selectedNode.primarySource)} · EPA Pop:{" "}
                    <strong>{selectedNode.pop.toLocaleString()}</strong>
                  </div>
                  {selectedNode.intakeNames && (
                    <div>
                      <strong>EPA Intake(s):</strong> {selectedNode.intakeNames}
                    </div>
                  )}
                  {selViol && (
                    <div>
                      <strong>EPA Violation {selViol.violationId}:</strong> {selViol.contaminant} ({selViol.category}) ·{" "}
                      {selViol.beginDate} · Status <strong>{selViol.status}</strong>
                      {selViol.rtcDate ? ` · RTC ${selViol.rtcDate}` : " · OPEN"}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* RIGHT COLUMN: Step-by-Step Evidence Audit Trail, Sources/Plants, Tap Tests, Caveats, Cypher */}
            <div className="full-report-col">
              <div className="fr-card">
                <div className="sec-cap" style={{ marginBottom: 8 }}>
                  <span>Step-by-Step Verifiable Official EPA Evidence Trail</span>
                  <span>SDWA {trace.submissionQuarter}</span>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {evidenceLinks.map((lk, idx) => (
                    <div className="fr-ev-row" key={`fr-ev-${lk.pwsid}`}>
                      <div>
                        <strong>
                          {idx + 1}. {lk.name}
                        </strong>{" "}
                        <code>{lk.pwsid}</code>
                      </div>
                      <div className="evidence-links-row">
                        <a className="ev-link" href={lk.echoDetailedFacilityReport} target="_blank" rel="noopener noreferrer">
                          EPA ECHO Report <ExternalLinkIcon size={10} />
                        </a>
                        <a className="ev-link" href={lk.envirofactsViolationsJson} target="_blank" rel="noopener noreferrer">
                          Live Violations JSON <ExternalLinkIcon size={10} />
                        </a>
                        <a className="ev-link" href={lk.envirofactsFacilitiesJson} target="_blank" rel="noopener noreferrer">
                          Live Facilities JSON <ExternalLinkIcon size={10} />
                        </a>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="epa-body" style={{ marginTop: 10 }}>
                  <div>EPA Quarter: {trace.submissionQuarter} (Public Domain)</div>
                  <div>SDWA.zip SHA-256: {trace.sourceHashes["SDWA.zip"] || "4d92d5f46b423742d5fd608257dc63ef666a832d9211199c28434cd8f41dccb0"}</div>
                  <div>Map routes: Verified EPA supply links (schematic route between real towns, not buried pipe GPS).</div>
                </div>
              </div>

              <div className="fr-card">
                <div className="sec-cap" style={{ marginBottom: 8 }}>
                  <span>Where This Water Comes From</span>
                  <span>{formatPrimarySource(target.primarySource)}</span>
                </div>
                <p style={{ fontSize: 13.5, lineHeight: 1.55, color: "var(--ink)", margin: 0 }}>
                  {summarizeWaterSourcesPlainEnglish(trace, watershedHighlight?.displayLabel)}
                </p>
                {(trace.originWaterSources.length > 0 || trace.waterSources.length > 0 || trace.treatmentPlants.length > 0) && (
                  <details className="epa-drawer" style={{ marginTop: 10 }}>
                    <summary>
                      View official EPA facility records (
                      {trace.originWaterSources.length + trace.waterSources.length + trace.treatmentPlants.length}) ▸
                    </summary>
                    <div className="epa-body" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      {trace.originWaterSources.length > 0 && (
                        <div>
                          <strong>Upstream Origin Intakes:</strong>
                          <ul style={{ marginLeft: 18, marginTop: 4 }}>
                            {trace.originWaterSources.slice(0, 8).map((ws) => (
                              <li key={ws.id}>
                                {formatFacilityType(ws.facilityType)} ({formatWaterTypeShort(ws.waterType)}): {ws.name}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {trace.waterSources.length > 0 && (
                        <div>
                          <strong>Local Water Facilities:</strong>
                          <ul style={{ marginLeft: 18, marginTop: 4 }}>
                            {trace.waterSources.slice(0, 8).map((ws) => (
                              <li key={ws.id}>
                                {formatFacilityType(ws.facilityType)} ({formatWaterTypeShort(ws.waterType)}): {ws.name}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {trace.treatmentPlants.length > 0 && (
                        <div>
                          <strong>Active Treatment Plants ({target.tpCount}):</strong>{" "}
                          {trace.treatmentPlants.map((tp) => tp.name).join(", ")}
                        </div>
                      )}
                      <div style={{ opacity: 0.8 }}>Source table: EPA SDWA_FACILITIES.csv ({trace.submissionQuarter})</div>
                    </div>
                  </details>
                )}
              </div>

              {tapSamples.length > 0 && (
                <div className="fr-card">
                  <div className="sec-cap" style={{ marginBottom: 8 }}>
                    <span>Latest Downstream Lead &amp; Copper Tap Lab Tests</span>
                    <span>SDWA_LCR_SAMPLES.csv</span>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {tapSamples.map((ts) => (
                      <div className="lab-row" key={`fr-${ts.sampleId}-${ts.contaminantCode}`}>
                        <div className="lab-row-top">
                          <span>
                            <strong>{ts.contaminantCode === "PB90" ? "Lead 90th Pct (PB90)" : "Copper 90th Pct (CU90)"}</strong>{" "}
                            <span style={{ color: "var(--ink-3)", fontFamily: "var(--mono)", fontSize: 10.5 }}>
                              Sample {ts.sampleId} · {ts.samplingEndDate}
                            </span>
                          </span>
                          <span
                            className={`status-pill ${
                              ts.exceedsActionLevel ? "alert" : ts.preDatesViolation ? "amber" : "safe"
                            }`}
                          >
                            {ts.measure} {ts.unit}{" "}
                            {ts.exceedsActionLevel
                              ? "EXCEEDS"
                              : ts.preDatesViolation
                                ? "PRE-DATES VIOLATION (historical)"
                                : "Below Action Level"}
                          </span>
                        </div>
                        {ts.preDatesViolation && ts.temporalNote && (
                          <div className="lab-temporal-note">{ts.temporalNote}</div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {verdict.caveats.length > 0 && (
                <div className="caveat-box">
                  <strong>Scientific Honesty &amp; Caveats</strong>
                  <ul>
                    {verdict.caveats.map((c, i) => (
                      <li key={i}>{c}</li>
                    ))}
                  </ul>
                </div>
              )}

              <details className="epa-drawer">
                <summary>For Developers &amp; Judges: Inspect Relate Cypher 25 Query ({trace.elapsedMs} ms) ▸</summary>
                <div className="epa-body" style={{ paddingTop: 8 }}>
                  <pre className="fr-cypher">{trace.cypher}</pre>
                </div>
              </details>
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <aside className={`inspector ${sheetCls}`}>
      <div className="inspector-stripe" style={{ background: stripeColor }} />
      {renderSheetHandle(`${shortLabel(target.name, 16)} · ${verdict.tier === "UPSTREAM_UNTREATED" ? "Check Upstream" : verdict.subStatus}`)}
      <div className="inspector-scroll">
        {renderMatchBadge()}
        {/* 1. Headline & Honest 4-Tier Verdict */}
        <div>
          <div className="kicker-row">
            <span>
              {target.city || target.state}, {target.state} · {target.id}
            </span>
            <span className={`status-pill ${visualTone}`}>
              {verdict.tier === "UPSTREAM_UNTREATED"
                ? verdict.subStatus === "OPEN"
                  ? "Upstream OPEN"
                  : "Check Recommended"
                : verdict.tier === "UPSTREAM_RETREATED_OR_SUPPLEMENTAL"
                  ? "Re-Treated / Context"
                  : verdict.tier === "UNKNOWN"
                    ? "Unknown Metadata"
                    : verdict.tier === "DIRECT_VIOLATION"
                      ? "Direct Violation"
                      : hasPfasCaution
                        ? "PFAS > 2024 MCL"
                        : "Clean 2022–2026"}
            </span>
          </div>
          <h1 className="hero-title">{shortLabel(target.name, 34)}</h1>
          <div className="hero-sub">
            {target.pop.toLocaleString()} residents · {trace.directViolations.length} local violations ·{" "}
            {primaryChain
              ? `${primaryChain.hops} hop(s) upstream (${formatPrimarySource(target.primarySource)})`
              : `Self-Supplied Local System (0 wholesale supply hops · ${formatPrimarySource(target.primarySource)})`}
          </div>
          {watershedHighlight && (
            <div className="inspector-watershed-pill">
              {watershedHighlight.sourceKind === "groundwater" ? (
                <WellheadIcon size={13} color="#0F6FB8" />
              ) : (
                <WaterIntakeIcon size={13} color="#0F6FB8" />
              )}
              <span>
                <strong>Source Water:</strong> {watershedHighlight.displayLabel}
              </span>
            </div>
          )}
            {renderEpaContextNotices()}
          {nearbyUtilities.length > 1 && (
            <div className="nearby-switcher-wrap">
              <button
                type="button"
                className="nearby-switcher-btn"
                onClick={() => setNearbyOpen((v) => !v)}
              >
                Nearby utilities in this area ({nearbyUtilities.length}) {nearbyOpen ? "▲" : "▾"}
              </button>
              {nearbyOpen && (
                <div className="nearby-switcher-list">
                  {nearbyUtilities.map((u) => {
                    const isActive = u.id === target.id;
                    return (
                      <button
                        key={u.id}
                        type="button"
                        className={`search-item ${isActive ? "nearby-active" : ""}`}
                        onClick={() => {
                          if (!isActive) onSelectNearbyUtility(u);
                        }}
                      >
                        <div>
                          <div className="search-item-title">{u.name}</div>
                          <div className="search-item-sub">
                            {u.matchedPlace || u.city}, {u.state} · {u.id} · {u.distanceKm} km
                          </div>
                        </div>
                        <div className="search-item-sub">
                          {isActive ? (
                            <span className="status-pill water">Active</span>
                          ) : (
                            `${u.pop.toLocaleString()} →`
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
          <p className="hero-lead">{verdict.summary}</p>
        </div>

        {/* 2. PINNED AT TOP: Status-Aware What You Should Do + Exact NSF Filter Matrix + Verified Evidence Actions */}
        <div className="action-strip">
          <div className="sec-cap">
            <span>What You Should Do</span>
            <span>Status- &amp; Contaminant-Specific</span>
          </div>

          {renderActionGuidance("side")}

          <div className="act-btns">
            <button
              type="button"
              className="btn primary"
              aria-expanded={emailComposerOpen}
              onClick={() => setEmailComposerOpen((v) => !v)}
            >
              <MailIcon size={14} /> {emailComposerOpen ? "Hide Email Draft" : "Send Email"}
            </button>
            {phone && (
              <a
                className="btn"
                href={phone.telHref}
                title={`Call official utility office: ${phone.display}`}
                aria-label={`Call official utility office ${phone.display}`}
              >
                <PhoneIcon size={14} /> {phone.display}
              </a>
            )}
            <button className="btn ink" onClick={() => openPrintableEvidenceReport(trace)}>
              <DownloadReportIcon size={14} /> Verified Report (PDF/HTML)
            </button>
            <button
              className="btn"
              data-testid="witness-cypher-btn"
              title="Download minimal replayable Relate Cypher 25 proof script (relate query --database :memory: < file.cypher)"
              onClick={() =>
                downloadBlob(
                  buildWitnessCypherProof(trace),
                  `waterchain-witness-${target.id}.cypher`,
                  "text/plain;charset=utf-8"
                )
              }
            >
              Witness .CYPHER
            </button>
            <button
              className="btn"
              onClick={() =>
                downloadBlob(
                  buildMarkdownEvidenceReport(trace),
                  `waterchain-evidence-${target.id}.md`,
                  "text/markdown;charset=utf-8"
                )
              }
            >
              .MD
            </button>
            <button
              className="btn"
              onClick={() =>
                downloadBlob(
                  JSON.stringify(trace, null, 2),
                  `waterchain-evidence-${target.id}.json`,
                  "application/json"
                )
              }
            >
              .JSON
            </button>
            <button type="button" className="btn" onClick={handleCopyShareLink}>
              {linkCopied ? "✓ Copied" : "Copy Link"}
            </button>
          </div>
          {renderEmailComposer()}
        </div>

        {/* 3. Visual Gauge / Threshold Ruler */}
        <div className="gauge-card">
          <div className="gauge-top">
            <span>{gaugeTitle}</span>
            <strong style={{ color: stripeColor }}>{gaugeValue}</strong>
          </div>
          <div className="ruler">
            <div className="ruler-fill" style={{ width: `${gaugePct}%`, background: stripeColor }} />
            {gaugeLimitPct !== null && <div className="ruler-limit" style={{ left: `${gaugeLimitPct}%` }} />}
          </div>
          <div className="ruler-labels">
            <span>{gaugeLeft}</span>
            <span>{gaugeMid}</span>
            <span>{gaugeRight}</span>
          </div>
          <div style={{ fontSize: 11, color: "var(--ink-2)", marginTop: 5 }}>{gaugeNote}</div>
        </div>

        {/* 4. Interactive Horizontal Pipe Schematic + Official EPA Links Per Station */}
        <div className="schematic-wrap">
          <div className="sec-cap">
            <span>Water's Journey (Click Any Station)</span>
            <span>Origin → Tap</span>
          </div>
          <div className="pipe-schematic">
            {chainNodes.map((n, idx) => {
              const isOrigin = idx === 0 && chainNodes.length > 1;
              const isTap = idx === chainNodes.length - 1;
              const isRelay = !isOrigin && !isTap;
              const bg = isOrigin
                ? primaryChain && primaryChain.violations.length > 0
                  ? verdict.tier === "UPSTREAM_RETREATED_OR_SUPPLEMENTAL"
                    ? "#B8650A"
                    : "#C93326"
                  : "#0F6FB8"
                : isRelay
                  ? "#B8650A"
                  : verdict.tier === "UPSTREAM_RETREATED_OR_SUPPLEMENTAL"
                    ? "#187D52"
                    : "#0F6FB8";

              const verdictIsMitigated = verdict.tier === "UPSTREAM_RETREATED_OR_SUPPLEMENTAL";
              const treatedUpToHere =
                verdictIsMitigated &&
                Boolean(
                  primaryChain?.chainPipes.slice(0, idx + 1).some((p) => p?.buyerTreated === "Y") ||
                    verdict.subStatus === "TARGETED_TREATMENT"
                );
              const pipeCol =
                treatedUpToHere || (verdictIsMitigated && primaryChain && !primaryChain.isPurePurchasedChain)
                  ? "#187D52"
                  : primaryChain && primaryChain.violations.length > 0 && primaryChain.isPurePurchasedChain
                    ? verdict.tier === "UNKNOWN"
                      ? "#B8650A"
                      : "#C93326"
                    : "#0F6FB8";

              return (
                <React.Fragment key={`${n.id}-${idx}`}>
                  <div
                    className={`sch-node ${idx === clampedIdx ? "active" : ""}`}
                    onClick={() => onSelectStation(idx)}
                  >
                    <div className="sch-icon" style={{ background: bg }}>
                      {isOrigin ? (
                        n.intakeNames ? (
                          <WaterIntakeIcon size={16} color="#FDFBF7" />
                        ) : (
                          <TreatmentPlantIcon size={16} color="#FDFBF7" />
                        )
                      ) : isRelay ? (
                        <PipelineValveIcon size={16} color="#FDFBF7" />
                      ) : (
                        <WaterTowerIcon size={16} color="#FDFBF7" />
                      )}
                    </div>
                    <div className="sch-lbl">{shortLabel(n.name, 13)}</div>
                    <div className="sch-sub">
                      {n.pop === 0 ? "EPA pop=0" : `${Math.round(n.pop / 1000) || "<1"}k pop`}
                    </div>
                  </div>
                  {idx < chainNodes.length - 1 && (
                    <div className="sch-pipe" style={{ background: pipeCol, color: pipeCol }} />
                  )}
                </React.Fragment>
              );
            })}
          </div>

          {/* Selected Station Receipt + Official Clickable EPA Source Links */}
          <div className="station-detail">
            <div>
              <strong>{selectedNode.name}</strong> (<code>{selectedNode.id}</code>) · {selectedNode.city},{" "}
              {selectedNode.state} · {formatPrimarySource(selectedNode.primarySource)} · EPA Pop:{" "}
              <strong>{selectedNode.pop.toLocaleString()}</strong>
            </div>
            {selectedNode.intakeNames && (
              <div style={{ display: "flex", alignItems: "center", gap: 5, color: "#0D4B7A" }}>
                <WaterIntakeIcon size={14} color="#0F6FB8" />
                <span>
                  <strong>EPA Intake(s):</strong> {selectedNode.intakeNames}
                </span>
              </div>
            )}
            {selectedNode.hasLocalWells && (
              <div style={{ display: "flex", alignItems: "center", gap: 5, color: "#52606D" }}>
                <WellheadIcon size={14} color="#44505D" />
                <span>
                  Also operates <strong>{selectedNode.localWellCount} local groundwater well(s)</strong> (blended supply)
                </span>
              </div>
            )}
            {selViol && (
              <div>
                <strong>EPA Violation {selViol.violationId}:</strong> {selViol.contaminant} ({selViol.category}) ·{" "}
                {selViol.beginDate} · Status <strong>{selViol.status}</strong>
                {selViol.rtcDate ? ` · RTC ${selViol.rtcDate}` : " · OPEN"}
                {selViol.enfCode ? ` · Codes: ${selViol.enfCode}` : ""}
              </div>
            )}
            {selLink && (
              <div className="evidence-links-row">
                <a
                  className="ev-link"
                  href={selLink.echoDetailedFacilityReport}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  EPA ECHO Report <ExternalLinkIcon size={11} />
                </a>
                <a
                  className="ev-link"
                  href={selLink.envirofactsViolationsJson}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Live EPA JSON <ExternalLinkIcon size={11} />
                </a>
              </div>
            )}
          </div>
        </div>

        {/* 4b. Downstream Wholesale Network (shown whenever the selected utility sells water downstream!) */}
        {trace.downstreamTotalCount > 0 && (
          <div>
            <div className="sec-cap">
              <span>Wholesale Distribution ({trace.downstreamTotalCount} downstream utilities)</span>
              <span>{trace.downstreamTotalPop.toLocaleString()} pop</span>
            </div>
            <div className="town-grid" style={{ marginTop: 6 }}>
              {trace.downstreamBuyers.slice(0, 5).map((db) => (
                <div key={db.id} className="town-pill" onClick={() => onInspectSystem(db.id)}>
                  <span>
                    <strong>{shortLabel(db.name, 20)}</strong> · {db.pop.toLocaleString()}
                  </span>
                  <span className="status-pill water">
                    {db.hops === 1 ? "Direct buyer →" : "2-hop buyer →"}
                  </span>
                </div>
              ))}
            </div>
            <div className="act-btns" style={{ marginTop: 7 }}>
              <button
                type="button"
                className="btn danger"
                onClick={() => onSelectOutageHub(target.id)}
              >
                <OutageShutoffIcon size={13} /> Simulate Outage for This Wholesaler →
              </button>
            </div>
          </div>
        )}

        {/* 5. Latest Local Lead/Copper Tap Lab Samples (SDWA_LCR_SAMPLES.csv) */}
        {tapSamples.length > 0 && (
          <div>
            <div className="sec-cap">
              <span>Latest Downstream Tap Lab Tests</span>
              <span>SDWA_LCR_SAMPLES</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 5, marginTop: 6 }}>
              {tapSamples.map((ts) => (
                <div className="lab-row" key={ts.sampleId + ts.contaminantCode}>
                  <div className="lab-row-top">
                    <span>
                      <strong>{ts.contaminantCode === "PB90" ? "Lead 90th Pct (PB90)" : "Copper 90th Pct (CU90)"}</strong>{" "}
                      <span style={{ color: "var(--ink-3)", fontFamily: "var(--mono)", fontSize: 10 }}>
                        {ts.samplingEndDate}
                      </span>
                    </span>
                    <span
                      className={`status-pill ${
                        ts.exceedsActionLevel ? "alert" : ts.preDatesViolation ? "amber" : "safe"
                      }`}
                    >
                      {ts.measure} {ts.unit}{" "}
                      {ts.exceedsActionLevel
                        ? "EXCEEDS"
                        : ts.preDatesViolation
                          ? "PRE-DATES VIOLATION (historical)"
                          : "Below Action Level"}
                    </span>
                  </div>
                  {ts.preDatesViolation && ts.temporalNote && (
                    <div className="lab-temporal-note">{ts.temporalNote}</div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 6. Scientific Honesty Caveats */}
        {verdict.caveats.length > 0 && (
          <div className="caveat-box">
            <strong>Scientific Honesty &amp; Caveats</strong>
            <ul>
              {verdict.caveats.map((c, i) => (
                <li key={i}>{c}</li>
              ))}
            </ul>
          </div>
        )}

        {/* 7. Verifiable Official EPA Provenance Drawer */}
        <details className="epa-drawer">
          <summary>Official US EPA Evidence Links &amp; SHA-256 Receipt ({evidenceLinks.length} utilities)</summary>
          <div className="epa-body">
            <div>EPA Quarter: {trace.submissionQuarter} (Public Domain)</div>
            <div>Map routes: Verified EPA supply links (schematic route between real towns, not buried pipe GPS).</div>
            <div>SDWA.zip SHA-256: {trace.sourceHashes["SDWA.zip"] || "4d92d5f4..."}</div>
            {watershedHighlight && <div>Source Watershed: {watershedHighlight.displayLabel}</div>}
            <div style={{ marginTop: 6 }}>
              {evidenceLinks.map((lk) => (
                <div key={lk.pwsid} style={{ marginTop: 3 }}>
                  <strong>{lk.pwsid}</strong>:{" "}
                  <a href={lk.echoDetailedFacilityReport} target="_blank" rel="noopener noreferrer">
                    ECHO
                  </a>{" "}
                  ·{" "}
                  <a href={lk.envirofactsViolationsJson} target="_blank" rel="noopener noreferrer">
                    Violations JSON
                  </a>{" "}
                  ·{" "}
                  <a href={lk.envirofactsFacilitiesJson} target="_blank" rel="noopener noreferrer">
                    Facilities JSON
                  </a>
                </div>
              ))}
            </div>
          </div>
        </details>
      </div>
    </aside>
  );
});
