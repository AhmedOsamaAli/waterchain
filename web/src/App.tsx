import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { relateClient } from "./lib/relateClient";
import type {
  AppMode,
  BlindspotRow,
  HazardBoxResult,
  NearestSystemHit,
  OutageResult,
  SearchHit,
  SimulatedIntertie,
  TraceResult,
  WorkerStatus,
} from "./types";
import { InspectorCard, type LocationMatchBadge } from "./components/InspectorCard";
import { CypherDrawer } from "./components/CypherDrawer";
import { SearchBox } from "./components/SearchBox";
import { BrandDropIcon } from "./icons/InfraIcons";
import { resolveSourceWaterHighlight } from "./data/sourceWaterRivers";
import { getInstantSnapshots, getInstantSnapshotsSync } from "./lib/instantSnapshots";
import { prefetchMapAssetsAfterPaint } from "./lib/mapPrefetch";
import type { ServedZoneCircle } from "./types";

// True lazy loading: React paints the header, search & US Overview card FIRST without waiting on 218 KB maplibre-gl!
const HydraulicMap = lazy(() =>
  import("./components/HydraulicMap").then((m) => ({ default: m.HydraulicMap }))
);
const AuditView = lazy(() => import("./components/AuditView").then((m) => ({ default: m.AuditView })));

const SHOWCASE_CASES = [
  { id: "TX1050002", label: "Kyle, TX", dot: "var(--alert)" },
  { id: "MI0006160", label: "Detroit, MI", dot: "var(--alert)" },
  { id: "CA3410010", label: "Sacramento, CA", dot: "var(--alert)" },
  { id: "TX0840003", label: "Galveston, TX", dot: "var(--safe)" },
];

const VALID_PWSID_RE = /^[A-Z0-9]{5,12}$/i;

function readInitialUrlState(): {
  mode: AppMode;
  pwsid: string | null;
  hub: string | null;
} {
  if (typeof window === "undefined") return { mode: "trace", pwsid: null, hub: null };
  const sp = new URLSearchParams(window.location.search);
  const rawMode = (sp.get("mode") || "").toLowerCase();
  const rawPwsid = (sp.get("pwsid") || "").trim().toUpperCase();
  const rawHub = (sp.get("hub") || "").trim().toUpperCase();
  const pwsid = VALID_PWSID_RE.test(rawPwsid) ? rawPwsid : null;
  const hub = VALID_PWSID_RE.test(rawHub) ? rawHub : null;
  if (rawMode === "audit") return { mode: "audit", pwsid, hub };
  if (rawMode === "outage" || hub) return { mode: "outage", pwsid, hub: hub || pwsid || null };
  return { mode: "trace", pwsid, hub: null };
}

export const App: React.FC = () => {
  const initialUrl = useMemo(() => readInitialUrlState(), []);
  const [mode, setMode] = useState<AppMode>(initialUrl.mode);
  const [compareMode, setCompareMode] = useState<"flat" | "graph">("graph");
  const [activePwsid, setActivePwsid] = useState<string | null>(initialUrl.pwsid);
  const [outageHubId, setOutageHubId] = useState<string | null>(initialUrl.hub);
  const [selectedStationIdx, setSelectedStationIdx] = useState<number>(0);

  const [trace, setTrace] = useState<TraceResult | null>(null);
  const [outage, setOutage] = useState<OutageResult | null>(null);
  const [outageCut, setOutageCut] = useState<boolean>(false);
  const [focusedOutageTownId, setFocusedOutageTownId] = useState<string | null>(null);
  const [simulatedIntertie, setSimulatedIntertie] = useState<SimulatedIntertie | null>(null);
  const [plannerCypherMeta, setPlannerCypherMeta] = useState<{ cypher: string; elapsedMs: number } | null>(null);
  const [outageContextNote, setOutageContextNote] = useState<string | null>(null);
  const [locating, setLocating] = useState<boolean>(false);
  const [usOverviewActive, setUsOverviewActive] = useState<boolean>(
    (initialUrl.mode === "trace" && initialUrl.pwsid === null) ||
      (initialUrl.mode === "outage" && initialUrl.hub === null)
  );
  const [hazardBox, setHazardBox] = useState<HazardBoxResult | null>(null);
  const [drawingBBox, setDrawingBBox] = useState<boolean>(false);
  const [blindspots, setBlindspots] = useState<BlindspotRow[]>([]);
  const [blindspotMs, setBlindspotMs] = useState<number>(0);
  const [blindspotCypher, setBlindspotCypher] = useState<string>("");

  const [locationMatchBadge, setLocationMatchBadge] = useState<LocationMatchBadge | null>(null);
  const [servedZoneCircle, setServedZoneCircle] = useState<ServedZoneCircle | null>(null);
  const [nearbyUtilities, setNearbyUtilities] = useState<NearestSystemHit[]>([]);
  const [mapToast, setMapToast] = useState<{ text: string; pos: { x: number; y: number } } | null>(null);
  const [showOnboardingHint, setShowOnboardingHint] = useState<boolean>(initialUrl.pwsid === null && initialUrl.hub === null);
  const [fullReportOpen, setFullReportOpen] = useState<boolean>(false);

  const [baseMapStatus, setBaseMapStatus] = useState<"local" | "loading_remote" | "remote_ready" | "offline_fallback">("local");
  const [retryTilesToken, setRetryTilesToken] = useState<number>(0);
  const [sheetExpanded, setSheetExpanded] = useState<boolean>(false);
  const [showSchematicTip, setShowSchematicTip] = useState<boolean>(false);
  const [showMobileLegend, setShowMobileLegend] = useState<boolean>(false);

  const [searchResetToken, setSearchResetToken] = useState<number>(0);
  // Bumped STRICTLY AFTER async trace/outage resolves so camera NEVER jumps back to stale town!
  const [cameraFitToken, setCameraFitToken] = useState<number>(0);
  const [flyAllUsToken, setFlyAllUsToken] = useState<number>(0);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [workerStatus, setWorkerStatus] = useState<WorkerStatus>({
    stage: "booting",
    progressPct: 0,
    systemsLoaded: 0,
    message: "Booting Relate WASM...",
  });

  const traceSeqRef = useRef<number>(0);
  const outageSeqRef = useRef<number>(0);
  const tapSeqRef = useRef<number>(0);
  const prevStageRef = useRef<WorkerStatus["stage"]>("booting");
  const activePwsidRef = useRef<string | null>(activePwsid);
  const modeRef = useRef<AppMode>(mode);
  const outageHubIdRef = useRef<string | null>(outageHubId);
  const toastTimerRef = useRef<number | null>(null);

  activePwsidRef.current = activePwsid;
  modeRef.current = mode;
  outageHubIdRef.current = outageHubId;

  useEffect(() => relateClient.onStatus(setWorkerStatus), []);
  // Warm tiny 41 KB instant-snapshots + 58 KB us-dots.bin + 30 KB Positron style in parallel right after First Paint!
  useEffect(() => {
    void getInstantSnapshots();
    prefetchMapAssetsAfterPaint();
  }, []);

  // Escape key exits Full Report reading view cleanly
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setFullReportOpen(false);
        setDrawingBBox(false);
        setShowSchematicTip(false);
        setShowMobileLegend(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const currentOriginHubId = useMemo(() => {
    if (!trace) return null;
    const idx = trace.verdict.primaryChainIndex;
    const chosen =
      (idx != null && trace.upstreamChains[idx]) ||
      trace.upstreamChains[0] ||
      null;
    return chosen ? chosen.upstreamId : trace.target.id;
  }, [trace]);

  const loadTrace = useCallback(async (pwsid: string, shouldFly: boolean) => {
    const seq = ++traceSeqRef.current;
    const pid = pwsid.trim().toUpperCase();
    setErrorBanner(null);
    // Instant <10 ms render for featured starter cases (even on 4G before WASM finishes streaming!)
    const snap = getInstantSnapshotsSync() || (await getInstantSnapshots());
    if (seq !== traceSeqRef.current) return;
    if (snap?.traces?.[pid]) {
      setTrace(snap.traces[pid]);
      setSelectedStationIdx(0);
      if (shouldFly) setCameraFitToken((n) => n + 1);
      // Warm this town's state shard quietly in the background so nearby clicks run in <20 ms!
      window.setTimeout(() => relateClient.prefetchStates([pid]), 350);
      return;
    }
    try {
      const res = await relateClient.trace(pid);
      if (seq !== traceSeqRef.current) return; // stale async response ignored
      setTrace(res);
      setSelectedStationIdx(0);
      if (shouldFly && res.target.id === pid) {
        setCameraFitToken((n) => n + 1);
      }
    } catch (err: any) {
      if (seq === traceSeqRef.current) {
        setErrorBanner(err?.message || String(err));
      }
    }
  }, []);

  const loadOutage = useCallback(async (hubId: string, shouldFly: boolean) => {
    const seq = ++outageSeqRef.current;
    const hid = hubId.trim().toUpperCase();
    setErrorBanner(null);
    // Instant <10 ms render for national showcase hubs (GLWA / MWD / Chicago — even on 4G!)
    const snap = getInstantSnapshotsSync() || (await getInstantSnapshots());
    if (seq !== outageSeqRef.current) return;
    if (snap?.outages?.[hid]) {
      setOutage(snap.outages[hid]);
      if (shouldFly) setCameraFitToken((n) => n + 1);
      // Warm this hub's state shard quietly in the background so "+1 Backup Pipe" runs in <25 ms!
      window.setTimeout(() => relateClient.prefetchStates([hid]), 250);
      return;
    }
    try {
      const res = await relateClient.outage(hid);
      if (seq !== outageSeqRef.current) return;
      setOutage(res);
      if (shouldFly && res.hub.id === hid) {
        setCameraFitToken((n) => n + 1);
      }
    } catch (err: any) {
      if (seq === outageSeqRef.current) {
        setErrorBanner(err?.message || String(err));
      }
    }
  }, []);

  const loadBlindspots = useCallback(async () => {
    // Instant <15 ms render of verified 25-row EPA pop=0 blindspots (down from 5.3s on Mobile 4G!)
    const snap = getInstantSnapshotsSync() || (await getInstantSnapshots());
    if (snap?.blindspots?.rows?.length) {
      setBlindspots(snap.blindspots.rows);
      setBlindspotMs(snap.blindspots.elapsedMs);
      setBlindspotCypher(snap.blindspots.cypher);
      return;
    }
    try {
      const res = await relateClient.blindspots();
      setBlindspots(res.rows);
      setBlindspotMs(res.elapsedMs);
      setBlindspotCypher(res.cypher);
    } catch {}
  }, []);

  // Deep-link initial URL state ONLY when a specific pwsid/hub/audit is requested;
  // otherwise open directly onto the clean, unobstructed Full US Map (zero initial trace lag on phones!).
  useEffect(() => {
    if (initialUrl.mode === "audit") {
      loadBlindspots();
    } else if (initialUrl.mode === "outage" && initialUrl.hub) {
      loadOutage(initialUrl.hub, true);
    } else if (initialUrl.pwsid) {
      loadTrace(initialUrl.pwsid, true);
    }
  }, [initialUrl, loadTrace, loadOutage, loadBlindspots]);

  // Keep browser URL cleanly shareable (?pwsid=... / ?mode=outage&hub=... / ?mode=audit)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    url.searchParams.delete("mode");
    url.searchParams.delete("pwsid");
    url.searchParams.delete("hub");
    if (mode === "audit") {
      url.searchParams.set("mode", "audit");
    } else if (mode === "outage") {
      url.searchParams.set("mode", "outage");
      if (outageHubId) url.searchParams.set("hub", outageHubId);
    } else if (activePwsid) {
      url.searchParams.set("pwsid", activePwsid);
    }
    const nextSearch = url.searchParams.toString();
    const nextRelative = `${url.pathname}${nextSearch ? `?${nextSearch}` : ""}${url.hash}`;
    window.history.replaceState(null, "", nextRelative);
  }, [mode, activePwsid, outageHubId]);

  // Refresh active view ONLY if user explicitly upgrades to full OPFS store while viewing a system
  useEffect(() => {
    const prev = prevStageRef.current;
    prevStageRef.current = workerStatus.stage;
    if (prev === workerStatus.stage) return;
    if (workerStatus.stage === "full") {
      if (modeRef.current === "audit") loadBlindspots();
      if (activePwsidRef.current) loadTrace(activePwsidRef.current, false);
      if (modeRef.current === "outage" && outageHubIdRef.current) loadOutage(outageHubIdRef.current, false);
    }
  }, [workerStatus.stage, loadBlindspots, loadTrace, loadOutage]);

  // Search state lives inside <SearchBox /> so typing never re-renders <App> or <HydraulicMap>!

  // Selective real source-water river/lake highlighting dynamically for ANY US utility (spatially bounded to originCoord!)
  const watershedHighlight = useMemo(() => {
    if (usOverviewActive) return null;
    if (mode === "outage" && outage) {
      const originCoord: [number, number] | null =
        outage.hub.lon != null && outage.hub.lat != null ? [outage.hub.lon, outage.hub.lat] : null;
      const hasSurfaceIntake = outage.hubWaterSources.some((s) => s.facilityType !== "WL");
      return resolveSourceWaterHighlight(
        [outage.hub.id],
        [outage.hub.intakeNames, ...outage.hubWaterSources.map((s) => s.name)],
        outage.hub.primarySource,
        originCoord,
        hasSurfaceIntake
      );
    }
    if (!trace) return null;
    const pIdx = trace.verdict.primaryChainIndex;
    const primaryChain =
      (pIdx != null && trace.upstreamChains[pIdx]) ||
      trace.upstreamChains[0] ||
      null;
    const originNode = primaryChain ? primaryChain.chainNodes[0] : trace.target;
    const originCoord: [number, number] | null =
      originNode.lon != null && originNode.lat != null
        ? [originNode.lon, originNode.lat]
        : trace.target.lon != null && trace.target.lat != null
          ? [trace.target.lon, trace.target.lat]
          : null;
    const originIds = primaryChain ? [primaryChain.upstreamId, trace.target.id] : [trace.target.id];
    const hasSurfaceIntake =
      trace.originWaterSources.some((s) => s.facilityType !== "WL") ||
      trace.waterSources.some((s) => s.facilityType !== "WL");
    const intakeStrings = [
      ...(primaryChain?.chainNodes.map((n) => n.intakeNames) || []),
      trace.target.intakeNames,
      ...trace.originWaterSources.map((s) => s.name),
      ...trace.waterSources.map((s) => s.name),
    ];
    return resolveSourceWaterHighlight(originIds, intakeStrings, originNode.primarySource, originCoord, hasSurfaceIntake);
  }, [usOverviewActive, mode, trace, outage]);

  const showTimedToast = useCallback((text: string, pos: { x: number; y: number }) => {
    setMapToast({ text, pos });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setMapToast(null), 4500);
  }, []);

  const handleSelectTraceSystem = useCallback(
    (
      pwsid: string,
      badge: LocationMatchBadge | null = null,
      nearby: NearestSystemHit[] = [],
      zoneCircle: ServedZoneCircle | null = null,
      shouldFly: boolean = true
    ) => {
      tapSeqRef.current++;
      setShowOnboardingHint(false);
      setUsOverviewActive(false);
      setFocusedOutageTownId(null);
      setMapToast(null);
      setLocationMatchBadge(badge);
      setServedZoneCircle(zoneCircle);
      setNearbyUtilities(nearby);
      setCompareMode("graph");
      setMode("trace");
      setActivePwsid(pwsid);
      loadTrace(pwsid, shouldFly);
    },
    [loadTrace]
  );

  // Clicking "All US" cleanly resets to the 18,593-dot US overview map and cancels any in-flight async queries!
  const handleFlyAllUs = useCallback(() => {
    traceSeqRef.current++;
    outageSeqRef.current++;
    tapSeqRef.current++;
    setUsOverviewActive(true);
    setFullReportOpen(false);
    setDrawingBBox(false);
    setMapToast(null);
    setServedZoneCircle(null);
    setLocationMatchBadge(null);
    setNearbyUtilities([]);
    setFocusedOutageTownId(null);
    setHazardBox(null);
    setActivePwsid(null);
    setOutageHubId(null);
    setTrace(null);
    setOutage(null);
    setFlyAllUsToken((n) => n + 1);
  }, []);

  // Clicking the WaterChain brand logo returns cleanly to Tab 1 US Overview (18,593 dots)!
  const handleLogoReset = () => {
    setSearchResetToken((n) => n + 1);
    setMode("trace");
    handleFlyAllUs();
  };

  // Clicking "×" inside Inspector returns cleanly to the current tab's US Overview (with 18,593 US dots!)
  const handleClosePanelToOverview = useCallback(() => {
    tapSeqRef.current++;
    setFullReportOpen(false);
    setDrawingBBox(false);
    setMapToast(null);
    setFocusedOutageTownId(null);
    setSimulatedIntertie(null);
    setPlannerCypherMeta(null);
    setServedZoneCircle(null);
    setLocationMatchBadge(null);
    setNearbyUtilities([]);
    if (modeRef.current === "outage") {
      outageSeqRef.current++;
      setHazardBox(null);
      setOutage(null);
      setOutageHubId(null);
      setOutageCut(false);
      setOutageContextNote(null);
    } else {
      traceSeqRef.current++;
      setActivePwsid(null);
      setTrace(null);
    }
    setUsOverviewActive(true);
    setFlyAllUsToken((n) => n + 1);
  }, []);

  // Switching tabs respects the user's current context cleanly:
  // - Returning to Tab 1 with no town traced restores the 18,593-dot US Overview map!
  // - Entering Tab 2 with no town traced opens the instant US Plant Outage Overview on the 18,593-dot map (NO unsolicited Detroit jump!).
  // - Entering Tab 2 WITH a traced town loads that town's upstream wholesale plant!
  const handleSwitchMode = (nextMode: AppMode) => {
    const prevMode = mode;
    tapSeqRef.current++;
    setShowMobileLegend(false);
    setMode(nextMode);
    setDrawingBBox(false);
    setMapToast(null);
    setFocusedOutageTownId(null);
    setSimulatedIntertie(null);
    setPlannerCypherMeta(null);
    if (nextMode === "trace") {
      if (!activePwsid) {
        setUsOverviewActive(true);
        if (prevMode !== "trace" || !usOverviewActive) {
          setFlyAllUsToken((n) => n + 1);
        }
      } else {
        setUsOverviewActive(false);
      }
    } else if (nextMode === "outage") {
      setHazardBox(null);
      setOutageCut(false);
      setOutageContextNote(null);
      const targetHub = currentOriginHubId || outageHubId;
      if (targetHub) {
        setUsOverviewActive(false);
        setOutageHubId(targetHub);
        loadOutage(targetHub, !outage || outage.hub.id !== targetHub);
      } else {
        setOutage(null);
        setUsOverviewActive(true);
        if (!usOverviewActive) setFlyAllUsToken((n) => n + 1);
      }
    } else if (nextMode === "audit") {
      loadBlindspots();
    }
  };

  const handleSelectOutageHub = useCallback(
    (hubId: string, shouldFly: boolean = true, contextNote: string | null = null) => {
      tapSeqRef.current++;
      setUsOverviewActive(false);
      setMode("outage");
      setFullReportOpen(false);
      setHazardBox(null);
      setOutageCut(false);
      setFocusedOutageTownId(null);
      setSimulatedIntertie(null);
      setPlannerCypherMeta(null);
      setOutageContextNote(contextNote);
      setOutageHubId(hubId);
      loadOutage(hubId, shouldFly);
    },
    [loadOutage]
  );

  // Click or tap ANYWHERE on the clean US map:
  // 100% OFFLINE Graph-Native O(1) Relate Spatial-Tile Index (SpatialTile -> ServiceArea <- WaterSystem)!
  // Respects current mode: Mode 1 traces that place; Mode 2 stays in Tab 2 and inspects that place's plant!
  const handleMapTap = useCallback(
    async (lat: number, lon: number, screenPos: { x: number; y: number }) => {
      const tapSeq = ++tapSeqRef.current;
      setShowOnboardingHint(false);
      setShowMobileLegend(false);
      setMapToast(null);
      relateClient.warmup();
      // If user clicks the map during the first cold second before Relate WASM finishes booting,
      // show instant non-blocking feedback while real Relate SpatialTile resolves!
      if (!relateClient.isReady()) {
        setMapToast({
          text: "Locating nearby water system in Relate WASM...",
          pos: screenPos,
        });
      }
      try {
        const res = await relateClient.nearestSystem(lat, lon, 80);
        if (tapSeq !== tapSeqRef.current) return;
        setMapToast(null);
        if (!res.hits || res.hits.length === 0) {
          showTimedToast(
            "No indexed US water system within 50 mi of this rural spot — try clicking near a town or city.",
            screenPos
          );
          return;
        }

        const dedupedHits: NearestSystemHit[] = [];
        const seenHitIds = new Set<string>();
        for (const h of res.hits) {
          if (!seenHitIds.has(h.id)) {
            seenHitIds.add(h.id);
            dedupedHits.push(h);
          }
        }
        const best = dedupedHits[0];

        // If user is in Tab 2 ("2. If a Plant Fails"), STAY IN TAB 2! Never bounce back to Tab 1!
        if (mode === "outage") {
          setUsOverviewActive(false);
          setFocusedOutageTownId(null);
          setHazardBox(null);
          setOutageCut(false);
          try {
            const tr = await relateClient.trace(best.id);
            if (tapSeq !== tapSeqRef.current) return;
            if (tr.downstreamTotalCount > 0) {
              handleSelectOutageHub(best.id, false, null);
              return;
            }
            const pIdx = tr.verdict.primaryChainIndex;
            const up =
              (pIdx != null && tr.upstreamChains[pIdx]) ||
              tr.upstreamChains[0] ||
              null;
            if (up) {
              handleSelectOutageHub(
                up.upstreamId,
                false,
                `Showing wholesale plant supplying ${best.name} (${best.city || best.state}).`
              );
              return;
            }
            handleSelectOutageHub(best.id, false, null);
          } catch {
            if (tapSeq === tapSeqRef.current) handleSelectOutageHub(best.id, false, null);
          }
          return;
        }

        const placeLbl = best.matchedPlace || best.city || best.name;
        const kindLbl = best.matchKind || "City";
        const zoneCircle: ServedZoneCircle | null =
          best.insideServedZone && best.areaLat != null && best.areaLon != null && best.areaRadiusKm
            ? {
                lat: best.areaLat,
                lon: best.areaLon,
                radiusKm: best.areaRadiusKm,
                name: placeLbl,
                kind: kindLbl,
              }
            : null;

        const badge: LocationMatchBadge = best.insideServedZone
          ? {
              kind: "boundary",
              label: `Matched via 100% Offline Relate Spatial-Tile Index (EPA Served ${kindLbl}: ${placeLbl} · ${res.elapsedMs} ms — approximate city/ZIP zone, not parcel GPS)`,
            }
          : {
              kind: "centroid",
              label: `Matched via 100% Offline Relate Spatial-Tile Index (nearest EPA Served ${kindLbl}: ${placeLbl}, ${best.distanceKm} km · ${res.elapsedMs} ms — not an exact parcel boundary)`,
            };

        handleSelectTraceSystem(best.id, badge, dedupedHits, zoneCircle, true);
      } catch (err: any) {
        showTimedToast(err?.message || "Could not query that location.", screenPos);
      }
    },
    [mode, showTimedToast, handleSelectTraceSystem, handleSelectOutageHub]
  );

  // Switching among nearby utilities PRESERVES the full nearbyUtilities list and avoids yanking the map camera!
  const handleSelectNearbyUtility = useCallback(
    (hit: NearestSystemHit) => {
      const placeLbl = hit.matchedPlace || hit.city || hit.name;
      const kindLbl = hit.matchKind || "City";
      const zoneCircle: ServedZoneCircle | null =
        hit.insideServedZone && hit.areaLat != null && hit.areaLon != null && hit.areaRadiusKm
          ? {
              lat: hit.areaLat,
              lon: hit.areaLon,
              radiusKm: hit.areaRadiusKm,
              name: placeLbl,
              kind: kindLbl,
            }
          : null;
      const badge: LocationMatchBadge = hit.insideServedZone
        ? {
            kind: "boundary",
            label: `Matched via 100% Offline Relate Spatial-Tile Index (EPA Served ${kindLbl}: ${placeLbl} — approximate city/ZIP zone, not parcel GPS)`,
          }
        : {
            kind: "centroid",
            label: `Matched via 100% Offline Relate Spatial-Tile Index (nearest EPA Served ${kindLbl}: ${placeLbl}, ${hit.distanceKm} km — not an exact parcel boundary)`,
          };
      // Smoothly refocus the map on the selected alternative utility and its supply chain (linear ease, reasonable zoom!)
      handleSelectTraceSystem(hit.id, badge, nearbyUtilities, zoneCircle, true);
    },
    [handleSelectTraceSystem, nearbyUtilities]
  );

  const handleFinishDrawBBox = async (minLat: number, minLon: number, maxLat: number, maxLon: number) => {
    setDrawingBBox(false);
    const seq = ++tapSeqRef.current;
    try {
      const res = await relateClient.hazardBox(minLat, minLon, maxLat, maxLon);
      if (seq !== tapSeqRef.current) return;
      setUsOverviewActive(false);
      setHazardBox(res);
      setCameraFitToken((n) => n + 1);
    } catch (err: any) {
      if (seq === tapSeqRef.current) {
        setErrorBanner(err?.message || String(err));
      }
    }
  };

  const handleToggleOutageCut = useCallback(() => {
    setOutageCut((prev) => {
      if (prev) setSimulatedIntertie(null);
      return !prev;
    });
  }, []);

  const handlePlannerQuery = useCallback((cypher: string, elapsedMs: number) => {
    setPlannerCypherMeta({ cypher, elapsedMs });
  }, []);

  const handleLocateMe = useCallback(() => {
    const centerPos = {
      x: Math.round((typeof window !== "undefined" ? window.innerWidth : 1024) * 0.42),
      y: Math.round((typeof window !== "undefined" ? window.innerHeight : 768) * 0.35),
    };
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      showTimedToast("Geolocation is not available in this browser — click the map or type your city/ZIP.", centerPos);
      return;
    }
    const seq = ++tapSeqRef.current;
    setLocating(true);
    setShowOnboardingHint(false);
    relateClient.warmup();
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (seq !== tapSeqRef.current) {
          setLocating(false);
          return;
        }
        setLocating(false);
        void handleMapTap(pos.coords.latitude, pos.coords.longitude, centerPos);
      },
      (err) => {
        setLocating(false);
        if (seq !== tapSeqRef.current) return;
        const msg =
          err.code === err.PERMISSION_DENIED
            ? "Location permission denied — click anywhere on the map or search your city/ZIP instead."
            : "Could not read your device location — click the map or type your city/ZIP.";
        showTimedToast(msg, centerPos);
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 }
    );
  }, [handleMapTap, showTimedToast]);

  const activeCypher =
    mode === "audit"
      ? blindspotCypher || "MATCH (w:WaterSystem) RETURN count(w) AS systems"
      : mode === "outage"
        ? simulatedIntertie?.cypher || plannerCypherMeta?.cypher || hazardBox?.cypher || outage?.cypher || ""
        : trace?.cypher || "";

  const activeElapsedMs =
    mode === "audit"
      ? blindspotMs
      : mode === "outage"
        ? simulatedIntertie?.elapsedMs ?? plannerCypherMeta?.elapsedMs ?? hazardBox?.elapsedMs ?? outage?.elapsedMs ?? 0
        : trace?.elapsedMs ?? 0;

  const activeSummaryOut =
    mode === "audit"
      ? `elapsed_ms: ${blindspotMs} ms · pop=0 blindspots: ${blindspots.length}`
      : mode === "outage"
        ? simulatedIntertie
          ? `elapsed_ms: ${simulatedIntertie.elapsedMs} ms · Q08 simulated +1 tie: ${simulatedIntertie.candidate.id} (${simulatedIntertie.candidate.distanceKm} km) → ${simulatedIntertie.targetId} · rescued: ${simulatedIntertie.rescuedCount} utilities (${simulatedIntertie.rescuedPop.toLocaleString()} pop)`
          : plannerCypherMeta
            ? `elapsed_ms: ${plannerCypherMeta.elapsedMs} ms · Q08 backup intertie scan ready (≤ 35 km)`
            : hazardBox
              ? `elapsed_ms: ${hazardBox.elapsedMs} ms · inBox: ${hazardBox.insideCount} · totalDownstream: ${hazardBox.totalDownstreamCount} · outsideBox: ${hazardBox.outsideCount} (${hazardBox.outsidePop.toLocaleString()} pop)`
              : outage
                ? `elapsed_ms: ${outage.elapsedMs} ms · hub: ${outage.hub.id} · spofTowns: ${outage.spofTowns} (${outage.spofPop.toLocaleString()} pop) · survivingBackup: ${outage.backupTowns}`
                : "Loading..."
        : trace
          ? `elapsed_ms: ${trace.elapsedMs} ms · target: ${trace.target.id} · verdict: ${trace.verdict.tier} (${trace.verdict.subStatus}) · upstream: ${trace.upstreamChains.length} · downstream: ${trace.downstreamTotalCount}`
          : "Loading...";

  const handleSelectSearchHit = useCallback(
    async (hit: SearchHit) => {
      const tapSeq = ++tapSeqRef.current;
      relateClient.warmup();
      if (mode === "outage") {
        setUsOverviewActive(false);
        setFocusedOutageTownId(null);
        try {
          const tr = await relateClient.trace(hit.id);
          if (tapSeq !== tapSeqRef.current) return;
          if (tr.downstreamTotalCount > 0) {
            handleSelectOutageHub(hit.id, true, null);
            return;
          }
          const pIdx = tr.verdict.primaryChainIndex;
          const up =
            (pIdx != null && tr.upstreamChains[pIdx]) ||
            tr.upstreamChains[0] ||
            null;
          if (up) {
            handleSelectOutageHub(
              up.upstreamId,
              true,
              `Showing wholesale plant supplying ${hit.name} (${hit.city || hit.state}).`
            );
            return;
          }
          handleSelectOutageHub(hit.id, true, null);
        } catch {
          if (tapSeq === tapSeqRef.current) handleSelectOutageHub(hit.id, true, null);
        }
        return;
      }
      handleSelectTraceSystem(hit.id, null, [], null, true);
    },
    [mode, handleSelectOutageHub, handleSelectTraceSystem]
  );

  return (
    <div className="shell">
      <Suspense fallback={<div className="map-stage" style={{ background: "#E5EEF4" }} />}>
        <HydraulicMap
          mode={mode}
          compareMode={compareMode}
          trace={trace}
          selectedStationIdx={selectedStationIdx}
          onSelectStation={setSelectedStationIdx}
          outage={outage}
          outageCut={outageCut}
          focusedOutageTownId={focusedOutageTownId}
          simulatedIntertie={simulatedIntertie}
          onFocusOutageTown={setFocusedOutageTownId}
          onToggleOutageCut={handleToggleOutageCut}
          hazardBox={hazardBox}
          drawingBBox={drawingBBox}
          onFinishDrawBBox={handleFinishDrawBBox}
          watershedHighlight={watershedHighlight}
          servedZoneCircle={servedZoneCircle}
          usOverviewActive={usOverviewActive}
          cameraFitToken={cameraFitToken}
          flyToAllUsToken={flyAllUsToken}
          onPickSystemFromMap={(id) => {
            if (mode === "outage") {
              setFocusedOutageTownId(id);
            } else {
              handleSelectTraceSystem(id, null, [], null, true);
            }
          }}
          onMapTap={handleMapTap}
          onBaseMapStatus={setBaseMapStatus}
          retryTilesToken={retryTilesToken}
          paused={fullReportOpen || mode === "audit"}
        />
      </Suspense>

      {/* Unified Top HUD Container — ALWAYS visible with ONE consistent Expand/Minimize button in the exact same slot */}
      <div className={`hud-top-area ${fullReportOpen || mode === "audit" ? "hud-fullscreen-bar" : ""}`}>
        <header className="top-bar">
          <div className="top-left">
            <button
              type="button"
              className="brand-pill"
              onClick={handleLogoReset}
              title="Return to US Map Overview"
            >
              <BrandDropIcon size={18} />
              <span className="brand-name">WaterChain</span>
              <span className="brand-sub">US EPA SDWA · Relate Graph</span>
            </button>
          </div>

          <div className="top-right-controls">
            <nav className="mode-pills" aria-label="WaterChain views">
              <button className={mode === "trace" ? "active" : ""} onClick={() => handleSwitchMode("trace")}>
                <span className="tab-full-lbl">1. Check My Tap</span>
                <span className="tab-short-lbl">1. Tap</span>
              </button>
              <button className={mode === "outage" ? "active" : ""} onClick={() => handleSwitchMode("outage")}>
                <span className="tab-full-lbl">2. If a Plant Fails</span>
                <span className="tab-short-lbl">2. Plant</span>
              </button>
              <button className={mode === "audit" ? "active" : ""} onClick={() => handleSwitchMode("audit")}>
                <span className="tab-full-lbl">3. National Audit &amp; Proof</span>
                <span className="tab-short-lbl">3. Audit</span>
              </button>
            </nav>
          </div>
        </header>

        {mode !== "audit" && !fullReportOpen && (
          <div className="search-stack">
              <SearchBox
                resetToken={searchResetToken}
                onSelectHit={handleSelectSearchHit}
                onFlyAllUs={handleFlyAllUs}
                onLocateMe={handleLocateMe}
                locating={locating}
              />

              {mode === "trace" && (
                <div className="case-chips">
                  {SHOWCASE_CASES.map((c) => (
                    <button
                      key={c.id}
                      className={`case-chip ${activePwsid === c.id ? "active" : ""}`}
                      onClick={() => handleSelectTraceSystem(c.id, null, [], null)}
                    >
                      <span className="dot" style={{ background: c.dot }} />
                      {c.label}
                    </button>
                  ))}
                </div>
              )}

              {showOnboardingHint && mode === "trace" && (
                <div className="map-onboarding-hint">
                  <span>Click or tap anywhere on the US map to trace that place&apos;s drinking water</span>
                  <button
                    type="button"
                    className="hint-dismiss"
                    onClick={() => setShowOnboardingHint(false)}
                    aria-label="Dismiss hint"
                  >
                    ×
                  </button>
                </div>
              )}

              {baseMapStatus === "offline_fallback" && (
                <div className="map-status-pill">
                  <span>Local US vector map active (remote tiles unreachable)</span>
                  <button onClick={() => setRetryTilesToken((n) => n + 1)}>Retry</button>
                </div>
              )}

              {errorBanner && (
                <div className="caveat-box" style={{ background: "var(--alert-soft)", color: "var(--alert)" }}>
                  {errorBanner}
                </div>
              )}
          </div>
        )}
      </div>

      {/* Inline Map Toast when tapping remote rural spot >50 mi from any wholesale-linked utility */}
      {mapToast && !fullReportOpen && (
        <div
          className="map-toast"
          style={{
            left: Math.max(14, Math.min(mapToast.pos.x - 130, window.innerWidth - 310)),
            top: Math.max(96, Math.min(mapToast.pos.y - 52, window.innerHeight - 120)),
          }}
        >
          <span>{mapToast.text}</span>
          <button type="button" className="hint-dismiss" onClick={() => setMapToast(null)} aria-label="Close notice">
            ×
          </button>
        </div>
      )}

      {/* Mobile-only compact `i` Map Key button right beside the bottom-left +/- zoom controls */}
      {mode !== "audit" && !fullReportOpen && (
        <div className="mobile-legend-anchor">
          <button
            type="button"
            className={`mobile-legend-btn ${showMobileLegend ? "active" : ""}`}
            onClick={() => setShowMobileLegend((v) => !v)}
            aria-label="Map color key"
            aria-expanded={showMobileLegend}
            title="Map color key"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9.5" />
              <line x1="12" y1="11" x2="12" y2="16.5" />
              <circle cx="12" cy="7.5" r="0.8" fill="currentColor" stroke="none" />
            </svg>
          </button>
          {showMobileLegend && (
            <div className="mobile-legend-popover" role="dialog" aria-label="Map color key">
              <div className="mobile-legend-head">
                <strong>{usOverviewActive ? "Map Color Key" : "Route Color Key"}</strong>
                <button
                  type="button"
                  className="hint-dismiss"
                  onClick={() => setShowMobileLegend(false)}
                  aria-label="Close map color key"
                  style={{ color: "var(--ink-2)" }}
                >
                  ×
                </button>
              </div>
              {usOverviewActive ? (
                <div className="mobile-legend-items">
                  <div><span className="dot" style={{ background: "var(--alert)" }} /> <strong>Red</strong> · Open or hidden upstream violation</div>
                  <div><span className="dot" style={{ background: "var(--amber)" }} /> <strong>Amber</strong> · Resolved, PFAS &gt; MCL, or mixed</div>
                  <div><span className="dot" style={{ background: "var(--safe)" }} /> <strong>Green</strong> · Verified re-treatment</div>
                  <div><span className="dot" style={{ background: "var(--water)" }} /> <strong>Blue</strong> · Clean water (2022–2026)</div>
                </div>
              ) : (
                <div className="mobile-legend-items">
                  <div><span className="dot" style={{ background: "var(--alert)" }} /> <strong>Red</strong> · Violation or cut off</div>
                  <div><span className="dot" style={{ background: "var(--amber)" }} /> <strong>Amber</strong> · Caution or relay</div>
                  <div><span className="dot" style={{ background: "var(--safe)" }} /> <strong>Green</strong> · Re-treated or backup</div>
                  <div><span className="dot" style={{ background: "var(--water)" }} /> <strong>Blue</strong> · Clean water or source river</div>
                </div>
              )}
              <div className="mobile-legend-note">
                Verified EPA links (schematic arcs, not buried pipe GPS).
              </div>
            </div>
          )}
        </div>
      )}

      {/* Compact Single-Line Bottom-Left Legend + Schematic Tooltip */}
      {mode !== "audit" && !fullReportOpen && (
        <div className="bottom-left">
          {mode === "trace" && (
            <div className="compare-bar">
              <button
                className={compareMode === "flat" ? "active flat" : ""}
                onClick={() => setCompareMode("flat")}
              >
                Flat EPA
              </button>
              <button
                className={compareMode === "graph" ? "active graph" : ""}
                onClick={() => setCompareMode("graph")}
              >
                Relate Graph
              </button>
            </div>
          )}
          <div className="slim-legend-row">
            {usOverviewActive ? (
              <>
                <span className="leg-item">
                  <span className="dot" style={{ background: "var(--alert)" }} />
                  Violation / Upstream
                </span>
                <span className="leg-item">
                  <span className="dot" style={{ background: "var(--amber)" }} />
                  Resolved / PFAS
                </span>
                <span className="leg-item">
                  <span className="dot" style={{ background: "var(--safe)" }} />
                  Re-Treated
                </span>
                <span className="leg-item">
                  <span className="dot" style={{ background: "var(--water)" }} />
                  Clean Water
                </span>
              </>
            ) : (
              <>
                <span className="leg-item">
                  <span className="dot" style={{ background: "var(--alert)" }} />
                  Violation / Cut
                </span>
                <span className="leg-item">
                  <span className="dot" style={{ background: "var(--amber)" }} />
                  Caution / Relay
                </span>
                <span className="leg-item">
                  <span className="dot" style={{ background: "var(--safe)" }} />
                  Re-Treated / Backup
                </span>
                <span className="leg-item">
                  <span className="dot" style={{ background: "var(--water)" }} />
                  Clean / River
                </span>
              </>
            )}
            <button
              type="button"
              className="schematic-tip-btn"
              title="Verified EPA supply links (schematic route between real towns, not buried pipe GPS)"
              onClick={() => setShowSchematicTip((v) => !v)}
            >
              i · Schematic
            </button>
            {showSchematicTip && (
              <div className="schematic-popover">
                Verified EPA supply links (schematic route between real towns, not buried pipe GPS). Click or tap anywhere on the map to trace that place.
              </div>
            )}
          </div>
        </div>
      )}

      {/* Right Editorial Inspector Card (Desktop) / Collapsible Sheet (Mobile) / Full-Screen 2-Col Report —
          on initial load opens US Overview card (no specific city route pre-selected yet!) */}
      {mode !== "audit" && (
        <InspectorCard
          mode={mode}
          trace={trace}
          activePwsid={activePwsid}
          selectedStationIdx={selectedStationIdx}
          onSelectStation={setSelectedStationIdx}
          outage={outage}
          outageCut={outageCut}
          focusedOutageTownId={focusedOutageTownId}
          outageContextNote={outageContextNote}
          simulatedIntertie={simulatedIntertie}
          onSimulateIntertie={setSimulatedIntertie}
          onPlannerQuery={handlePlannerQuery}
          onFocusOutageTown={setFocusedOutageTownId}
          onToggleOutageCut={handleToggleOutageCut}
          onSelectOutageHub={(hid) => handleSelectOutageHub(hid, true, null)}
          hazardBox={hazardBox}
          drawingBBox={drawingBBox}
          onToggleDrawBBox={() => {
            setFullReportOpen(false);
            setDrawingBBox((v) => !v);
          }}
          onClearHazardBox={() => {
            tapSeqRef.current++;
            setHazardBox(null);
            setFocusedOutageTownId(null);
            setDrawingBBox(false);
            if (!outageHubId) {
              setUsOverviewActive(true);
              setFlyAllUsToken((n) => n + 1);
            }
          }}
          onInspectSystem={(pwsid) => handleSelectTraceSystem(pwsid, null, [], null, true)}
          onSelectNearbyUtility={handleSelectNearbyUtility}
          watershedHighlight={watershedHighlight}
          locationMatchBadge={locationMatchBadge}
          nearbyUtilities={nearbyUtilities}
          sheetExpanded={sheetExpanded}
          onToggleSheet={() => setSheetExpanded((v) => !v)}
          fullReportOpen={fullReportOpen}
          onToggleFullReport={() => setFullReportOpen((v) => !v)}
          onCloseFullReport={() => setFullReportOpen(false)}
          onLogoReset={handleClosePanelToOverview}
        />
      )}

      {/* View 3: National Audit & Proof (code-split via React.lazy so initial phone bundle stays lean) */}
      {mode === "audit" && (
        <Suspense
          fallback={
            <section className="audit-overlay">
              <div className="audit-inner">
                <p className="hero-lead">Loading National Audit &amp; Scientific Benchmark...</p>
              </div>
            </section>
          }
        >
          <AuditView
            blindspots={blindspots}
            elapsedMs={blindspotMs}
            onInspectOnMap={(pwsid) => handleSelectTraceSystem(pwsid, null, [], null)}
            onSimulateWholesaler={(hid) => handleSelectOutageHub(hid)}
          />
        </Suspense>
      )}

      {/* Collapsible Live Relate WASM Cypher 25 Drawer */}
      <CypherDrawer
        cypher={activeCypher}
        elapsedMs={activeElapsedMs}
        summaryOutput={activeSummaryOut}
        workerStatus={workerStatus}
      />
    </div>
  );
};
