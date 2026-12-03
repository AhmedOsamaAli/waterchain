import type { BlindspotRow, OutageResult, TraceResult } from "../types";
import { fetchGzipJson } from "./gzipJson";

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
    bundlePromise = fetchGzipJson<InstantSnapshotsBundle>(
      `${import.meta.env.BASE_URL}data/instant-snapshots.json.gz`,
      { priority: "high" } as RequestInit
    )
      .then((data) => {
        if (data && data.traces && data.outages && data.blindspots) {
          cachedBundle = data;
          return cachedBundle;
        }
        return null;
      })
      .catch(() => {
        bundlePromise = null;
        return null;
      });
  }
  return bundlePromise;
}

export function getInstantSnapshotsSync(): InstantSnapshotsBundle | null {
  return cachedBundle;
}
