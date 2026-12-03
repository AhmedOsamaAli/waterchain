import type {
  BlindspotRow,
  HazardBoxResult,
  NearestSystemHit,
  OutageResult,
  PlannerCandidatesResult,
  SearchHit,
  TraceResult,
  WorkerStatus,
} from "../types";

type StatusListener = (s: WorkerStatus) => void;

class RelateWasmClient {
  private worker: Worker | null = null;
  private reqId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private statusListeners = new Set<StatusListener>();
  private latestStatus: WorkerStatus = {
    stage: "booting",
    progressPct: 0,
    systemsLoaded: 0,
    message: "Preparing Relate WASM...",
  };
  private readyResolve!: () => void;
  private readyReject!: (e: Error) => void;
  private readySettled = false;
  public readonly readyPromise: Promise<void>;

  constructor() {
    this.readyPromise = new Promise<void>((res, rej) => {
      this.readyResolve = res;
      this.readyReject = rej;
    });
    // Priority 2 fallback: mapPrefetch starts the worker the moment 58 KB us-dots + 460 KB search index
    // finish (~85 ms on desktop, ~2.5s on 4G without starving Search or Tiles); 8s safety fallback.
    if (typeof window !== "undefined") {
      window.setTimeout(() => this.ensureWorkerStarted(), 8000);
    }
  }

  public warmup(): void {
    this.ensureWorkerStarted();
  }

  public isReady(): boolean {
    return this.readySettled && (this.latestStatus.stage === "seed" || this.latestStatus.stage === "full");
  }

  private ensureWorkerStarted(): Worker {
    if (this.worker) return this.worker;
    this.worker = new Worker(new URL("../workers/relate.worker.ts", import.meta.url), {
      type: "module",
    });
    this.worker.onerror = (ev: ErrorEvent) => {
      const err = new Error(ev.message || "Relate WASM worker failed to start");
      if (!this.readySettled) {
        this.readySettled = true;
        this.readyReject(err);
      }
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    };
    this.worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data;
      if (msg?.type === "status") {
        this.latestStatus = msg.status;
        if (!this.readySettled && (msg.status.stage === "seed" || msg.status.stage === "full")) {
          this.readySettled = true;
          this.readyResolve();
        } else if (!this.readySettled && msg.status.stage === "error") {
          this.readySettled = true;
          this.readyReject(new Error(msg.status.message || "Relate WASM boot failed"));
        }
        for (const fn of this.statusListeners) fn(msg.status);
        return;
      }
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new Error(msg.error || "Relate worker error"));
    };
    return this.worker;
  }

  onStatus(fn: StatusListener): () => void {
    this.statusListeners.add(fn);
    fn(this.latestStatus);
    return () => this.statusListeners.delete(fn);
  }

  private call<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
    const w = this.ensureWorkerStarted();
    return this.readyPromise.then(
      () =>
        new Promise<T>((resolve, reject) => {
          const id = this.reqId++;
          this.pending.set(id, { resolve, reject });
          w.postMessage({ id, action, payload });
        })
    );
  }

  trace(pwsid: string): Promise<TraceResult> {
    return this.call<TraceResult>("trace", { pwsid });
  }

  outage(wholesalerId: string): Promise<OutageResult> {
    return this.call<OutageResult>("outage", { wholesalerId });
  }

  plannerCandidates(wholesalerId: string, targetId: string): Promise<PlannerCandidatesResult> {
    return this.call<PlannerCandidatesResult>("plannerCandidates", { wholesalerId, targetId });
  }

  /** Low-priority fire-and-forget state shard prefetch so follow-up clicks/planner run in <20 ms. */
  prefetchStates(pwsids: string[]): void {
    if (!pwsids.length) return;
    void this.call("prefetchStates", { pwsids }).catch(() => {});
  }

  hazardBox(minLat: number, minLon: number, maxLat: number, maxLon: number): Promise<HazardBoxResult> {
    return this.call<HazardBoxResult>("hazardBox", { minLat, minLon, maxLat, maxLon });
  }

  blindspots(): Promise<{ rows: BlindspotRow[]; elapsedMs: number; cypher: string }> {
    return this.call("blindspots");
  }

  search(query: string): Promise<{ hits: SearchHit[]; seedOnly: boolean }> {
    return this.call<{ hits: SearchHit[]; seedOnly: boolean }>("search", { query });
  }

  hasSystem(pwsid: string): Promise<{ exists: boolean }> {
    return this.call("hasSystem", { pwsid });
  }

  nearestSystem(lat: number, lon: number, maxDistanceKm = 80): Promise<{
    hits: NearestSystemHit[];
    elapsedMs: number;
    maxDistanceKm: number;
    tileKeys: string[];
    cypher: string;
  }> {
    return this.call("nearestSystem", { lat, lon, maxDistanceKm });
  }

  getGeoPoints(): Promise<{ geojson: GeoJSON.FeatureCollection; stage: WorkerStatus["stage"] }> {
    return this.call("getGeoPoints");
  }

  runCypher(cypher: string): Promise<{ rows: Record<string, any>[]; elapsedMs: number }> {
    return this.call("runCypher", { cypher });
  }

  hydrateFullStore(): Promise<{ stage: WorkerStatus["stage"]; opfsReadOnly: boolean; systemsLoaded: number }> {
    return this.call("hydrateFullStore");
  }
}

export const relateClient = new RelateWasmClient();
