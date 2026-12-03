"""Keyless live EPA Envirofacts sync (`waterchain sync --pwsid <ID>`).

Fetches the latest live violation feed from EPA's public Envirofacts REST API
(`https://data.epa.gov/efservice/VIOLATION/PWSID/{pwsid}/JSON`, zero API key)
and appends an immutable bitemporal `(:CleanupUpdate)` audit node onto a writable
Relate store without overwriting historical EPA baseline records.
"""

from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from waterchain.relate_runner import DEFAULT_DB_PATH, run_cypher

_ISO_TIME_SUFFIX_RE = re.compile(r"[T ]\d{2}:\d{2}.*$")
MAX_ENVIROFACTS_BYTES = 5 * 1024 * 1024  # 5 MiB safety cap on live REST payload


def parse_epa_date(raw: Any) -> Optional[datetime]:
    """Parse EPA Envirofacts dates across ISO (YYYY-MM-DD[ HH:MM:SS]), MM/DD/YYYY, and DD-MON-YY/YYYY."""
    s = str(raw or "").strip()
    if not s:
        return None
    # Strip trailing time/timezone ONLY on ISO timestamps (never split inside month names like '17-OCT-24'!)
    base = _ISO_TIME_SUFFIX_RE.sub("", s).strip()
    for fmt in ("%Y-%m-%d", "%m/%d/%Y", "%d-%b-%y", "%d-%b-%Y", "%Y/%m/%d"):
        try:
            return datetime.strptime(base, fmt)
        except ValueError:
            continue
    return None


def parse_envirofacts_violations(
    rows: List[Dict[str, Any]],
    pwsid: str,
    source_url: str,
    *,
    min_year: int = 2022,
) -> Dict[str, Any]:
    """Parse live EPA Envirofacts VIOLATION JSON rows accurately (compliance_status_code + rtc_date)."""
    pid = pwsid.strip().upper()
    recent_hb: List[Dict[str, Any]] = []
    open_hb: List[Dict[str, Any]] = []

    for r in rows:
        norm = {str(k).lower(): v for k, v in r.items()}
        if str(norm.get("is_health_based_ind") or "").strip().upper() != "Y":
            continue

        bd_raw = (
            norm.get("compl_per_begin_date")
            or norm.get("non_compl_per_begin_date")
            or norm.get("begin_date")
            or ""
        )
        dt = parse_epa_date(bd_raw)
        if dt is not None and dt.year < min_year:
            continue

        # Live Envirofacts uses `compliance_status_code` ('O'/'U'/'A'=open, 'R'=resolved) and `rtc_date`
        # (with fallback to bulk-archive `violation_status` and `calculated_rtc_date`).
        status_code = str(norm.get("compliance_status_code") or "").strip().upper()
        viol_status = str(norm.get("violation_status") or "").strip().lower()
        rtc_raw = str(norm.get("rtc_date") or norm.get("calculated_rtc_date") or "").strip()
        has_rtc = parse_epa_date(rtc_raw) is not None or bool(rtc_raw and rtc_raw.lower() not in ("none", "null"))

        if status_code:
            is_open = status_code in ("O", "U", "A") and not has_rtc
            display_status = (
                "Open"
                if status_code == "O"
                else "Unaddressed"
                if status_code == "U"
                else "Addressed"
                if status_code == "A"
                else "Resolved"
                if status_code == "R"
                else status_code
            )
        else:
            is_open = viol_status in ("open", "unaddressed", "addressed") and not has_rtc
            display_status = str(norm.get("violation_status") or "").strip() or ("Open" if is_open else "Unknown")

        rec = {
            "violationId": str(norm.get("violation_id") or ""),
            "contaminantCode": str(norm.get("contaminant_code") or ""),
            "status": display_status,
            "isOpen": is_open,
            "beginDate": dt.strftime("%Y-%m-%d") if dt else str(bd_raw),
            "rtcDate": (parse_epa_date(rtc_raw).strftime("%Y-%m-%d") if parse_epa_date(rtc_raw) else rtc_raw),
        }
        recent_hb.append(rec)
        if is_open:
            open_hb.append(rec)

    return {
        "pwsid": pid,
        "sourceUrl": source_url,
        "fetchedAtUtc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "totalViolationsReturned": len(rows),
        "recentHealthBasedCount": len(recent_hb),
        "openHealthBasedCount": len(open_hb),
        "sampleRecent": recent_hb[:10],
    }


_PWSID_RE = re.compile(r"^[A-Z0-9]{5,12}$")


def fetch_live_epa_violations(pwsid: str, timeout: int = 20) -> Dict[str, Any]:
    """Pull live violation records for `pwsid` from keyless EPA Envirofacts API."""
    pid = pwsid.strip().upper()
    if not _PWSID_RE.match(pid):
        raise ValueError(f"Invalid US EPA PWSID format: '{pwsid}'")
    url = f"https://data.epa.gov/efservice/VIOLATION/PWSID/{pid}/JSON"
    req = urllib.request.Request(url, headers={"User-Agent": "WaterChain/1.0"})
    payload: Any = None
    last_err: Optional[Exception] = None
    for attempt in range(2):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw_bytes = resp.read(MAX_ENVIROFACTS_BYTES + 1)
                if len(raw_bytes) > MAX_ENVIROFACTS_BYTES:
                    raise RuntimeError(
                        f"EPA Envirofacts response for {pid} exceeded {MAX_ENVIROFACTS_BYTES // (1024 * 1024)} MB safety limit."
                    )
                payload = json.loads(raw_bytes.decode("utf-8", errors="replace"))
                last_err = None
                break
        except urllib.error.HTTPError as exc:
            if exc.code == 429:
                raise RuntimeError(f"EPA Envirofacts rate-limited request for {pid} (HTTP 429); retry shortly.") from exc
            raise RuntimeError(f"EPA Envirofacts returned HTTP {exc.code} for {pid}.") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            last_err = exc
            if attempt == 0:
                time.sleep(0.8)
                continue
    if last_err is not None:
        reason = getattr(last_err, "reason", str(last_err))
        raise RuntimeError(f"Unable to reach EPA Envirofacts API for {pid}: {reason}") from last_err

    rows: List[Dict[str, Any]] = payload if isinstance(payload, list) else []
    return parse_envirofacts_violations(rows, pid, url)


def append_cleanup_update(
    pwsid: str,
    live_data: Dict[str, Any],
    *,
    db_path: Path | str = DEFAULT_DB_PATH,
    note: Optional[str] = None,
) -> Dict[str, Any]:
    """Transactionally append a bitemporal (:CleanupUpdate) node onto a writable Relate store."""
    pid = pwsid.strip().upper()
    recorded_at = live_data["fetchedAtUtc"]
    update_id = f"{pid}:SYNC:{recorded_at}"
    summary_note = note or (
        f"Live EPA Envirofacts sync: {live_data['recentHealthBasedCount']} health-based "
        f"violation(s) since 2022 ({live_data['openHealthBasedCount']} open)."
    )

    cypher = """
    MATCH (w:WaterSystem {id: $pwsid})
    CREATE (cu:CleanupUpdate {
      id: $updateId,
      recordedAt: $recordedAt,
      sourceUrl: $sourceUrl,
      totalViolations: $totalViolations,
      recentHealthBasedCount: $recentCount,
      openViolationCount: $openCount,
      note: $note
    })
    CREATE (w)-[:HAS_CLEANUP_UPDATE]->(cu)
    RETURN w.id AS pwsid, cu.id AS updateId, cu.recordedAt AS recordedAt,
           cu.openViolationCount AS openViolationCount, cu.note AS note
    """
    res = run_cypher(
        cypher,
        db_path=db_path,
        read_only=False,
        params={
            "pwsid": pid,
            "updateId": update_id,
            "recordedAt": recorded_at,
            "sourceUrl": live_data["sourceUrl"],
            "totalViolations": int(live_data["totalViolationsReturned"]),
            "recentCount": int(live_data["recentHealthBasedCount"]),
            "openCount": int(live_data["openHealthBasedCount"]),
            "note": summary_note,
        },
    )
    if not res.rows:
        raise ValueError(f"WaterSystem '{pid}' not found in {db_path}; nothing appended.")
    return res.rows[0]
