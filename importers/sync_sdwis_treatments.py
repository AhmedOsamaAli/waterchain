"""Incremental keyless refresher for EPA Envirofacts `sdwis.treatment` (`data/epa_sdwis_treatments.json`).

Reads active permanent wholesale buyers directly from `.cache/SDWA.zip` (SDWA_FACILITIES.csv)
and fetches official EPA chemical treatment objective & process records for any buyer PWSID
not yet present in `data/epa_sdwis_treatments.json` (or all buyers when `--refresh-all` is set).
Designed for zero-API-key automated weekly GitHub Actions refreshes.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import csv
import io
import json
import time
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Set

REPO_ROOT = Path(__file__).resolve().parents[1]
SDWA_ZIP = REPO_ROOT / ".cache" / "SDWA.zip"
TREAT_JSON = REPO_ROOT / "data" / "epa_sdwis_treatments.json"


def discover_buyer_pwsids(sdwa_zip: Path) -> Set[str]:
    """Extract all active US utilities receiving permanent wholesale water (`CC`, `P`)."""
    active: Set[str] = set()
    with zipfile.ZipFile(sdwa_zip) as zf:
        with zf.open("SDWA_PUB_WATER_SYSTEMS.csv") as fp:
            rdr = csv.reader(io.TextIOWrapper(fp, encoding="utf-8", errors="replace"))
            hdr = next(rdr)
            i_id, i_act = hdr.index("PWSID"), hdr.index("PWS_ACTIVITY_CODE")
            for row in rdr:
                if row[i_act] == "A":
                    active.add(row[i_id].strip())

        buyers: Set[str] = set()
        with zf.open("SDWA_FACILITIES.csv") as fp:
            rdr = csv.reader(io.TextIOWrapper(fp, encoding="utf-8", errors="replace"))
            hdr = next(rdr)
            i_p = hdr.index("PWSID")
            i_act = hdr.index("FACILITY_ACTIVITY_CODE")
            i_ft = hdr.index("FACILITY_TYPE_CODE")
            i_av = hdr.index("AVAILABILITY_CODE")
            i_sp = hdr.index("SELLER_PWSID")
            for row in rdr:
                if row[i_act] != "A" or row[i_ft].strip() != "CC" or row[i_av].strip().upper() != "P":
                    continue
                buyer = row[i_p].strip()
                seller = row[i_sp].strip()
                if buyer in active and seller in active and buyer != seller:
                    buyers.add(buyer)
    return buyers


def _fetch_batch(batch: List[str]):
    url = f"https://data.epa.gov/efservice/sdwis.treatment/pwsid/in/{','.join(batch)}/JSON"
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "WaterChainRefresh/1.0"})
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))
            return (batch, data if isinstance(data, list) else [], None)
        except Exception as exc:
            time.sleep(1.5 * (attempt + 1))
            last_err = str(exc)
    return (batch, [], last_err)


def sync_sdwis_treatments(
    *,
    sdwa_zip: Path = SDWA_ZIP,
    out_json: Path = TREAT_JSON,
    refresh_all: bool = False,
    workers: int = 6,
) -> Dict[str, Any]:
    existing: Dict[str, Any] = {}
    if out_json.exists() and not refresh_all:
        existing = json.loads(out_json.read_text(encoding="utf-8"))

    by_pwsid: Dict[str, List[Dict[str, str]]] = dict(existing.get("byPwsid") or {})
    checked_set: Set[str] = set(existing.get("checkedPwsids") or by_pwsid.keys())

    all_buyers = discover_buyer_pwsids(sdwa_zip)
    to_fetch = sorted(all_buyers if refresh_all else (all_buyers - checked_set))

    new_hits = 0
    failed = 0
    if to_fetch:
        batches = [to_fetch[i : i + 25] for i in range(0, len(to_fetch), 25)]
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
            for batch, rows, err in ex.map(_fetch_batch, batches):
                if err:
                    failed += 1
                    continue
                checked_set.update(batch)
                grouped: Dict[str, List[Dict[str, str]]] = {}
                for r in rows:
                    pid = (r.get("pwsid") or "").strip().upper()
                    oc = (r.get("treatment_objective_code") or "").strip().upper()
                    pc = (r.get("treatment_process_code") or "").strip().upper()
                    pt = (r.get("comments_text") or "").strip()
                    if pid and (oc or pc):
                        grouped.setdefault(pid, []).append(
                            {"objectiveCode": oc, "processCode": pc, "processText": pt}
                        )
                for pid, items in grouped.items():
                    seen = set()
                    uniq = []
                    for it in items:
                        k = (it["objectiveCode"], it["processCode"])
                        if k not in seen:
                            seen.add(k)
                            uniq.append(it)
                    if uniq:
                        if pid not in by_pwsid:
                            new_hits += 1
                        by_pwsid[pid] = uniq

    total_procs = sum(len(v) for v in by_pwsid.values())
    doc = {
        "source": "US EPA Envirofacts sdwis.treatment (keyless public REST API)",
        "updatedAtUtc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "totalPwsidsWithProcesses": len(by_pwsid),
        "totalUniqueProcesses": total_procs,
        "checkedCount": len(checked_set),
        "byPwsid": dict(sorted(by_pwsid.items())),
    }
    out_json.parent.mkdir(parents=True, exist_ok=True)
    out_json.write_text(json.dumps(doc, separators=(",", ":")), encoding="utf-8")
    summary = {
        "totalBuyersInSdwa": len(all_buyers),
        "queriedThisRun": len(to_fetch),
        "newPwsidsWithProcesses": new_hits,
        "failedBatches": failed,
        "totalPwsidsWithProcesses": len(by_pwsid),
        "totalUniqueProcesses": total_procs,
    }
    print(json.dumps(summary, indent=2))
    return summary


def main() -> None:
    ap = argparse.ArgumentParser(description="Incrementally sync EPA sdwis.treatment chemical processes.")
    ap.add_argument("--refresh-all", action="store_true", help="Re-query all buyer PWSIDs from scratch.")
    ap.add_argument("--workers", type=int, default=6)
    args = ap.parse_args()
    sync_sdwis_treatments(refresh_all=args.refresh_all, workers=args.workers)


if __name__ == "__main__":
    main()
