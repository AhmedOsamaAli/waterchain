import type { BlindspotRow, OutageResult, TraceResult } from "../types";

export interface InstantSnapshotsBundle {
  version: number;
  submissionQuarter: string;
  traces: Record<string, TraceResult>;
  outages: Record<string, OutageResult>;
  blindspots: { rows: BlindspotRow[]; elapsedMs: number; cypher: string };
}

let cachedBundle: InstantSnapshotsBundle | null = null;
let bundlePromise: Promise<InstantSnapshotsBundle | null> | null = null;

export function getInstantSnapshots(): Promise<InstantSnapshotsBundle | null> {
  if (cachedBundle) return Promise.resolve(cachedBundle);
  if (!bundlePromise) {
    bundlePromise = fetch(`${import.meta.env.BASE_URL}data/instant-snapshots.json`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && data.traces && data.outages && data.blindspots) {
          cachedBundle = data as InstantSnapshotsBundle;
          return cachedBundle;
        }
        return null;
      })
      .catch(() => null);
  }
  return bundlePromise;
}

export function getInstantSnapshotsSync(): InstantSnapshotsBundle | null {
  return cachedBundle;
}
