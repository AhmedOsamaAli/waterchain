"""Build compact public-domain EPA UCMR 5 PFAS cache (`data/epa_ucmr5_pfas.json`) from `.cache/ucmr5.zip`.

Source: US EPA Fifth Unregulated Contaminant Monitoring Rule (UCMR 5, July 2026)
URL:    https://www.epa.gov/system/files/other-files/2023-08/ucmr5-occurrence-data.zip
License: Public Domain (US Federal Work, $0, zero API key).

Compares measured PFAS concentrations against EPA's April 2024 Final National
Primary Drinking Water Regulation MCLs (compliance effective 2029):
  - PFOA:    4.0 ppt (0.004 ug/L)
  - PFOS:    4.0 ppt (0.004 ug/L)
  - PFHxS:  10.0 ppt (0.010 ug/L)
  - PFNA:   10.0 ppt (0.010 ug/L)
  - HFPO-DA (GenX): 10.0 ppt (0.010 ug/L)
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import urllib.request
import zipfile
from pathlib import Path
from typing import Any, Dict

REPO_ROOT = Path(__file__).resolve().parents[1]
UCMR5_URL = "https://www.epa.gov/system/files/other-files/2023-08/ucmr5-occurrence-data.zip"
UCMR5_ZIP = REPO_ROOT / ".cache" / "ucmr5.zip"
OUT_JSON = REPO_ROOT / "data" / "epa_ucmr5_pfas.json"

# EPA April 2024 Final PFAS MCLs in ug/L (1 ug/L = 1,000 ppt)
PFAS_MCLS_UGL: Dict[str, float] = {
    "PFOA": 0.004,
    "PFOS": 0.004,
    "PFHxS": 0.010,
    "PFNA": 0.010,
    "HFPO-DA": 0.010,
}


def ensure_ucmr5_zip(*, force_refresh: bool = False) -> Path:
    UCMR5_ZIP.parent.mkdir(parents=True, exist_ok=True)
    if force_refresh or not UCMR5_ZIP.exists():
        req = urllib.request.Request(UCMR5_URL, headers={"User-Agent": "WaterChain/1.0"})
        with urllib.request.urlopen(req, timeout=120) as resp:
            tmp = UCMR5_ZIP.with_suffix(".zip.tmp")
            tmp.write_bytes(resp.read())
            tmp.replace(UCMR5_ZIP)
    return UCMR5_ZIP


def build_ucmr5_cache(*, force_refresh: bool = False) -> Dict[str, Any]:
    zp = ensure_ucmr5_zip(force_refresh=force_refresh)
    sha = hashlib.sha256(zp.read_bytes()).hexdigest()

    # Track per PWSID: tested flag, max detected ppt per PFAS chemical, latest date
    per_pws: Dict[str, Dict[str, Any]] = {}
    with zipfile.ZipFile(zp) as zf:
        with zf.open("UCMR5_All.txt") as f:
            rdr = csv.DictReader(io.TextIOWrapper(f, encoding="utf-8", errors="replace"), delimiter="\t")
            for row in rdr:
                pid = (row.get("PWSID") or "").strip().upper()
                if not pid:
                    continue
                rec = per_pws.get(pid)
                if rec is None:
                    rec = {"chems": {}, "above": {}}
                    per_pws[pid] = rec
                if (row.get("AnalyticalResultsSign") or "").strip() != "=":
                    continue
                val_s = (row.get("AnalyticalResultValue") or "").strip()
                cont = (row.get("Contaminant") or "").strip()
                if not val_s or not cont or cont.lower() == "lithium":
                    continue
                try:
                    val_ugl = float(val_s)
                except ValueError:
                    continue
                ppt = round(val_ugl * 1000.0, 1)
                dt = (row.get("CollectionDate") or "").strip()
                prev = rec["chems"].get(cont)
                if prev is None or ppt > prev[0]:
                    rec["chems"][cont] = (ppt, dt)
                mcl = PFAS_MCLS_UGL.get(cont)
                if mcl is not None and val_ugl > mcl:
                    prev_a = rec["above"].get(cont)
                    if prev_a is None or ppt > prev_a[0]:
                        rec["above"][cont] = (ppt, dt)

    compact: Dict[str, Any] = {}
    tested_only = []
    above_cnt = 0
    detect_cnt = 0
    for pid, rec in sorted(per_pws.items()):
        chems = rec["chems"]
        above = rec["above"]
        if not chems:
            tested_only.append(pid)
            continue
        detect_cnt += 1
        is_above = len(above) > 0
        if is_above:
            above_cnt += 1
        src_map = above if is_above else chems
        ranked = sorted(src_map.items(), key=lambda x: -x[1][0])
        top_name, (top_ppt, top_dt) = ranked[0]
        parts = []
        for cname, (cppt, _) in ranked[:3]:
            mcl_ugl = PFAS_MCLS_UGL.get(cname)
            if mcl_ugl is not None:
                parts.append(f"{cname} {cppt} ppt (2024 EPA MCL: {mcl_ugl * 1000:.0f} ppt)")
            else:
                parts.append(f"{cname} {cppt} ppt")
        compact[pid] = {
            "a": 1 if is_above else 0,
            "m": top_ppt,
            "c": top_name,
            "d": top_dt,
            "s": "; ".join(parts),
        }

    bundle = {
        "sourceUrl": UCMR5_URL,
        "ucmr5ZipSha256": sha,
        "totalPwsidsTested": len(per_pws),
        "totalPwsidsWithPfasDetection": detect_cnt,
        "totalPwsidsAbove2024Mcl": above_cnt,
        "testedNoDetectPwsids": tested_only,
        "detectionsByPwsid": compact,
    }
    OUT_JSON.write_text(json.dumps(bundle, separators=(",", ":")), encoding="utf-8")
    print(
        f"Wrote {OUT_JSON} ({OUT_JSON.stat().st_size / 1024:.1f} KB): "
        f"tested={len(per_pws):,}, detected={detect_cnt:,}, above2024Mcl={above_cnt:,}"
    )
    return bundle


if __name__ == "__main__":
    import argparse

    ap = argparse.ArgumentParser(description="Build EPA UCMR 5 PFAS offline cache.")
    ap.add_argument("--refresh", action="store_true", help="Force re-download of ucmr5-occurrence-data.zip from EPA.")
    args = ap.parse_args()
    build_ucmr5_cache(force_refresh=args.refresh)
