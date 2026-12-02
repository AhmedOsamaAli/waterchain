"""Cross-platform Relate v1.5.0 runner for WaterChain.

Prefers in-process PyO3 `relate-db` (v1.5.0, thread-owned read-only connections
with ~2-10 ms warm query latency) and automatically falls back to the `relate`
CLI binary when `relate-db` is unavailable or when non-JSON output formats
(`--mode toon`, `relate import`) are requested.

Always opens committed `.rl` stores strictly read-only (`read_only=True` /
`--read-only`) for read operations so SHA-256 checksums are never mutated.
"""

from __future__ import annotations

import atexit
import json
import os
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

try:
    import relate as _relate_py  # type: ignore
except ImportError:
    _relate_py = None

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB_PATH = REPO_ROOT / "data" / "waterchain_us.rl"

_tls = threading.local()
_all_ro_conns: List[Any] = []
_all_ro_lock = threading.Lock()


def has_inprocess_relate() -> bool:
    return _relate_py is not None


def _get_thread_ro_cache() -> Dict[Tuple[str, int, int], Any]:
    cache = getattr(_tls, "ro_conns", None)
    if cache is None:
        cache = {}
        _tls.ro_conns = cache
    return cache


def close_cached_connections(db_path: Path | str | None = None) -> None:
    """Close thread-local cached read-only PyO3 connections (safe on Windows temp cleanup)."""
    cache = _get_thread_ro_cache()
    target_str = str(Path(db_path).resolve()) if db_path and str(db_path) != ":memory:" else None
    to_remove = [k for k in cache if target_str is None or k[0] == target_str]
    for k in to_remove:
        conn = cache.pop(k, None)
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass


def _close_all_on_exit() -> None:
    with _all_ro_lock:
        for conn in _all_ro_conns:
            try:
                conn.close()
            except Exception:
                pass
        _all_ro_conns.clear()


atexit.register(_close_all_on_exit)


def _get_inprocess_connection(db_path: Path | str, read_only: bool):
    if _relate_py is None:
        return None
    db_str = str(db_path)
    if db_str == ":memory:" or not read_only:
        return _relate_py.connect(db_str, read_only=read_only)

    p = Path(db_str).resolve()
    st = p.stat()
    key = (str(p), st.st_mtime_ns, st.st_size)
    cache = _get_thread_ro_cache()
    conn = cache.get(key)
    if conn is not None and not getattr(conn, "closed", False):
        return conn

    close_cached_connections(p)
    conn = _relate_py.connect(str(p), read_only=True)
    cache[key] = conn
    with _all_ro_lock:
        _all_ro_conns.append(conn)
    return conn


def _normalize_py_value(val: Any) -> Any:
    if val is None or isinstance(val, (bool, int, float, str)):
        return val
    if isinstance(val, dict):
        return {str(k): _normalize_py_value(v) for k, v in val.items()}
    if isinstance(val, (list, tuple)):
        return [_normalize_py_value(v) for v in val]
    if hasattr(val, "keys") and callable(getattr(val, "keys")):
        return {str(k): _normalize_py_value(val[k]) for k in val.keys()}
    if hasattr(val, "latitude") and hasattr(val, "longitude"):
        return {"latitude": float(val.latitude), "longitude": float(val.longitude)}
    return str(val)


def find_relate_binary() -> str:
    """Locate the `relate` binary (env override -> repo .cache -> PATH)."""
    env_bin = os.environ.get("RELATE_BIN")
    if env_bin and Path(env_bin).exists():
        return env_bin

    candidates = [
        REPO_ROOT / ".cache" / "relate.exe",
        REPO_ROOT / ".cache" / "relate",
    ]
    for c in candidates:
        if c.exists():
            return str(c)

    which = shutil.which("relate")
    if which:
        return which

    raise FileNotFoundError(
        "Relate CLI binary not found. Install Relate v1.5.0 on PATH, set RELATE_BIN, "
        "or place relate.exe in .cache/."
    )


@dataclass
class QueryResult:
    rows: List[Dict[str, Any]]
    elapsed_ms: float
    raw_output: str
    timings: Dict[str, Any]
    backend: str = "inprocess_pyo3"


def _format_param_value(val: Any) -> str:
    if isinstance(val, bool):
        return "true" if val else "false"
    if isinstance(val, (int, float)):
        return str(val)
    if isinstance(val, str):
        return json.dumps(val)
    return json.dumps(val)


def _split_cypher_statements(script: str) -> List[str]:
    """Split semicolon-delimited Cypher scripts cleanly outside quotes, backticks, // and /* */ comments."""
    stmts: List[str] = []
    buf: List[str] = []
    i = 0
    n = len(script)
    while i < n:
        ch = script[i]
        # Single-line // comment (terminated by any newline/line-separator)
        if ch == "/" and i + 1 < n and script[i + 1] == "/":
            i += 2
            while i < n and script[i] not in "\r\n\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029":
                i += 1
            continue
        # Block /* ... */ comment
        if ch == "/" and i + 1 < n and script[i + 1] == "*":
            end = script.find("*/", i + 2)
            i = n if end == -1 else end + 2
            continue
        # Single- or double-quoted string literal (respecting backslash escapes)
        if ch in ("'", '"'):
            quote = ch
            buf.append(ch)
            i += 1
            while i < n:
                c = script[i]
                buf.append(c)
                if c == "\\" and i + 1 < n:
                    i += 1
                    buf.append(script[i])
                elif c == quote:
                    i += 1
                    break
                i += 1
            continue
        # Backtick-quoted identifier (respecting doubled `` escapes)
        if ch == "`":
            buf.append(ch)
            i += 1
            while i < n:
                c = script[i]
                buf.append(c)
                if c == "`":
                    if i + 1 < n and script[i + 1] == "`":
                        i += 1
                        buf.append(script[i])
                    else:
                        i += 1
                        break
                i += 1
            continue
        if ch == ";":
            s = "".join(buf).strip()
            if s:
                stmts.append(s)
            buf = []
            i += 1
            continue
        buf.append(ch)
        i += 1
    tail = "".join(buf).strip()
    if tail:
        stmts.append(tail)
    return stmts


def run_cypher(
    cypher: str,
    *,
    db_path: Path | str = DEFAULT_DB_PATH,
    params: Optional[Dict[str, Any]] = None,
    read_only: bool = True,
    mode: str = "json",
    max_rows: int = 0,
    timeout: Optional[str] = "30s",
    relate_bin: Optional[str] = None,
    force_cli: bool = False,
) -> QueryResult:
    """Execute one or more Cypher statements against a Relate database."""
    use_inproc = (
        not force_cli
        and _relate_py is not None
        and mode == "json"
        and relate_bin is None
    )
    if use_inproc:
        conn = _get_inprocess_connection(db_path, read_only=read_only)
        if conn is not None:
            owns_conn = (not read_only) or (str(db_path) == ":memory:")
            try:
                stmts = _split_cypher_statements(cypher)
                last_rows: List[Dict[str, Any]] = []
                total_engine_ms = 0.0
                last_timings: Dict[str, Any] = {}
                t_wall0 = time.perf_counter()
                for stmt in stmts:
                    cur = conn.execute(stmt, params or {}) if params else conn.execute(stmt)
                    raw_rows = list(cur)
                    summary = cur.consume()
                    if max_rows and max_rows > 0:
                        raw_rows = raw_rows[:max_rows]
                    last_rows = [_normalize_py_value(r) for r in raw_rows]
                    e_ms = float(getattr(summary, "elapsed_ms", 0.0) or 0.0)
                    total_engine_ms += e_ms
                    last_timings = {
                        "elapsed_ms": e_ms,
                        "parse_ms": float(getattr(summary, "parse_ms", 0.0) or 0.0),
                        "plan_ms": float(getattr(summary, "plan_ms", 0.0) or 0.0),
                        "execute_ms": float(getattr(summary, "execute_ms", 0.0) or 0.0),
                    }
                wall_ms = (time.perf_counter() - t_wall0) * 1000.0
                last_timings["wall_ms"] = round(wall_ms, 3)
                return QueryResult(
                    rows=last_rows,
                    elapsed_ms=round(total_engine_ms or wall_ms, 3),
                    raw_output=json.dumps({"data": last_rows, "timings": last_timings}),
                    timings=last_timings,
                    backend="inprocess_pyo3",
                )
            finally:
                if owns_conn:
                    try:
                        conn.close()
                    except Exception:
                        pass

    binary = relate_bin or find_relate_binary()
    cmd: List[str] = [binary, "query", "--database", str(db_path), "--mode", mode, "--no-agent-mode"]
    if read_only:
        cmd.append("--read-only")
    if max_rows is not None:
        cmd.extend(["--max-rows", str(max_rows)])
    if timeout:
        cmd.extend(["--timeout", timeout])
    if params:
        for k, v in params.items():
            cmd.extend(["--param", f"{k}={_format_param_value(v)}"])

    proc_env = None
    if read_only:
        proc_env = {k: v for k, v in os.environ.items() if k.upper() != "RELATE_LOAD_CSV_DIR"}

    proc = subprocess.run(
        cmd,
        input=cypher,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=proc_env,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"Relate query failed (exit {proc.returncode}):\nSTDERR: {proc.stderr.strip()}\nSTDOUT: {proc.stdout.strip()}"
        )

    raw = proc.stdout.strip()
    if mode != "json":
        return QueryResult(rows=[], elapsed_ms=0.0, raw_output=raw, timings={}, backend="cli")

    last_obj: Dict[str, Any] = {"data": [], "timings": {}}
    total_ms = 0.0
    for line in raw.splitlines():
        line = line.strip()
        if not line:
            continue
        obj = json.loads(line)
        last_obj = obj
        t = obj.get("timings") or {}
        total_ms += float(t.get("elapsed_ms") or 0.0)

    return QueryResult(
        rows=last_obj.get("data") or [],
        elapsed_ms=round(total_ms, 3),
        raw_output=raw,
        timings=last_obj.get("timings") or {},
        backend="cli",
    )


def explain_cypher(
    cypher: str,
    *,
    db_path: Path | str = DEFAULT_DB_PATH,
    params: Optional[Dict[str, Any]] = None,
) -> str:
    """Return the real Relate v1.5.0 EXPLAIN operator plan table for a query."""
    stmts = _split_cypher_statements(cypher)
    if not stmts:
        return ""
    target_stmt = stmts[-1]
    if not target_stmt.upper().startswith("EXPLAIN "):
        target_stmt = "EXPLAIN " + target_stmt
    binary = find_relate_binary()
    cmd: List[str] = [binary, "query", "--database", str(db_path), "--read-only", "--mode", "table", "--no-agent-mode"]
    if params:
        for k, v in params.items():
            cmd.extend(["--param", f"{k}={_format_param_value(v)}"])
    proc = subprocess.run(cmd, input=target_stmt, capture_output=True, text=True, encoding="utf-8", errors="replace", check=False)
    return (proc.stdout + "\n" + proc.stderr).strip()


def run_relate_import(
    db_path: Path,
    nodes: Sequence[tuple[str, Path]],
    relationships: Sequence[tuple[str, Path]],
    *,
    relate_bin: Optional[str] = None,
) -> Dict[str, Any]:
    """Run `relate import` to build a brand-new .rl database in a single streaming pass."""
    close_cached_connections(db_path)
    binary = relate_bin or find_relate_binary()
    if db_path.exists():
        db_path.unlink()

    cmd: List[str] = [binary, "import", "--database", str(db_path), "--json"]
    for label, csv_path in nodes:
        cmd.extend(["--nodes", f"{label}={csv_path}"])
    for rel_type, csv_path in relationships:
        cmd.extend(["--relationships", f"{rel_type}={csv_path}"])

    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"relate import failed (exit {proc.returncode}):\nSTDERR: {proc.stderr}\nSTDOUT: {proc.stdout}"
        )
    return json.loads(proc.stdout.strip() or "{}")
