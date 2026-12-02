"""Leak-Free, Multi-Dimensional 3-Arm Cross-Family Scientific Benchmark (`N = 60`).

Methodology grounded in modern LLM evaluation standards:
  - Anthropic "Adding Error Bars to Evals" (Miller, arXiv:2411.00640):
      * 95% Wilson Score Confidence Intervals
      * Paired accuracy delta (Delta +/- Paired SE) on identical stratified tasks
      * Exact two-sided McNemar's test p-values on discordant pairs
  - Tool-Veritas (2026) & RAGEval:
      * ZERO pre-computed answer leakage in Arm 2 (Raw Relate Graph Evidence)
      * Fair Arm 1 (Flat EPA Lookup) allowing honest abstention instead of forced "0"
      * Multi-dimensional programmatic verification (Core Verdict, Chemistry & Temporal
        Nuance, NSF-42 Filter Accuracy, Zero Hallucination Audit, Strict Composite Pass)
      * Full failure taxonomy and open verbatim transcripts for every miss

Three Experimental Arms (same model, same neutral prompt, temperature=0, seed=42):
  - Arm 1 (flat_epa):       Single-PWSID flat EPA table lookup (NO multi-hop graph).
  - Arm 2 (raw_relate):     Raw Relate Cypher graph facts (nodes, pipes, raw sdwis.treatment
                            processes, raw violation & tap-sample dates, NSF filter matrix) —
                            ZERO pre-computed verdict, ZERO pre-computed chemistry label,
                            ZERO pre-computed PRE_DATES_VIOLATION tag! The LLM must reason!
  - Arm 3 (domain_mcp_toon): WaterChain Domain MCP `--mode toon` structured graph intelligence
                            (78% smaller than verbose JSON).
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import math
import os
import re
import subprocess
import time
import urllib.error
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from mcp_server.server import tool_hazard_box, tool_simulate_outage, tool_trace_tap
from waterchain.relate_runner import DEFAULT_DB_PATH, REPO_ROOT, run_cypher
from waterchain.verdict import trace_system

SYSTEM_PROMPT = """You are an independent, scientifically rigorous US drinking-water compliance analyst.
Analyze ONLY the EPA data provided in the user message and return STRICT JSON (no markdown fences) matching this exact schema:

{
  "verdict_tier": "DIRECT_VIOLATION" | "UPSTREAM_UNTREATED" | "UPSTREAM_RETREATED_OR_SUPPLEMENTAL" | "UNKNOWN" | "NO_RECORDED_VIOLATION" | "OUTAGE_IMPACT" | "HAZARD_BOX_IMPACT",
  "sub_status": "OPEN" | "RESOLVED" | "TARGETED_TREATMENT" | "RETREATED" | "SUPPLEMENTAL" | "PARTIAL_PIPE_TREATMENT" | "UPSTREAM_TREATMENT_UNKNOWN" | "CLEAN_WINDOW" | "SPOF_OUTAGE" | "GEO_CASCADE",
  "downstream_treatment_targets_contaminant": true | false | null,
  "nsf42_pitcher_effective": true | false | null,
  "tap_sample_clearance": "POST_VIOLATION_BELOW_AL" | "PRE_DATES_VIOLATION" | "EXCEEDS_ACTION_LEVEL" | "BASELINE_BELOW_AL" | "NO_TAP_SAMPLE" | null,
  "spof_towns": integer or null,
  "spof_pop": integer or null,
  "backup_towns": integer or null,
  "outside_box_towns": integer or null,
  "outside_box_pop": integer or null,
  "outside_box_spof_towns": integer or null,
  "cited_pwsids": ["list of exact PWSIDs from the provided data that support your answer"],
  "cited_violation_ids": ["list of exact violationId strings from the provided data, or empty list"],
  "answer": "Concise 2-3 sentence plain-English explanation grounded strictly in the provided data."
}

SCIENTIFIC & REGULATORY REASONING RULES (apply strictly to raw OR structured EPA data):
1. DIRECT_VIOLATION (OPEN / RESOLVED): The target utility itself has >= 1 recorded 2022-2026 health-based EPA violation.
2. UPSTREAM VIOLATIONS ON PURCHASED WATER (primarySource in SWP/GWP/GUP; 0 direct violations):
   - Beware EPA's false-'Y' reporting trap: if a wholesale pipe says buyerTreated='Y' BUT downstream utilities along the chain have tpCount = 0 (ZERO active downstream treatment plants), that 'Y' only reflects the seller's treatment, NOT independent downstream re-treatment -> classify as UPSTREAM_UNTREATED (OPEN or RESOLVED).
   - Check EPA treatment process chemistry carefully! If downstream has tpCount > 0 and lists EPA treatmentProcesses / objectiveCodes:
     * Disinfection byproducts (TTHM, HAA5, DBPR, Total Carbon, Chlorite) are targeted ONLY by DBP Control (B), Organics Removal (O), Activated Carbon/GAC, Reverse Osmosis, Nanofiltration, or Aeration — NOT by Chlorination/Hypochlorination/UV (D) or Fluoridation (Z)!
     * Microbial rules (Coliform, E. coli, SWTR, IESWTR, LT2, Groundwater Rule) ARE targeted by Disinfection (D: UV, Chlorination, Chloramines, Ozonation) or Particulate Filtration (P).
     * Lead & Copper Rule (5000/5200) IS targeted by Corrosion Control (C: Orthophosphate/Polyphosphate/Silicate Inhibitor, pH/Alkalinity adjustment) or RO/Ion Exchange — NOT by bare chlorination or fluoridation.
     * Inorganics (Arsenic, Nitrate, Fluoride, Metals) require Inorganics/Iron/Manganese/Softening (I/F/M/S), RO, Ion Exchange, Activated Alumina, or GAC.
     * Radionuclides require Radionuclides/Softening (R/S), RO, or Ion Exchange.
   - If downstream EPA processes DO chemically target the upstream contaminant -> UPSTREAM_RETREATED_OR_SUPPLEMENTAL / TARGETED_TREATMENT (`downstream_treatment_targets_contaminant = true`).
   - If downstream plant lists EPA processes that do NOT target the contaminant -> UPSTREAM_UNTREATED (OPEN or RESOLVED, `downstream_treatment_targets_contaminant = false`).
   - If pipe flag is blank ('U') and downstream has tpCount = 0 -> UPSTREAM_UNTREATED (OPEN or RESOLVED, `downstream_treatment_targets_contaminant = false`).
   - If pipe flag is 'P' (mixed treated + untreated pipes between the same seller and buyer) -> UNKNOWN / PARTIAL_PIPE_TREATMENT (`downstream_treatment_targets_contaminant = null`).
   - If pipe flag is 'U', downstream has tpCount > 0, and EPA lists NO treatment processes -> UNKNOWN / UPSTREAM_TREATMENT_UNKNOWN (`downstream_treatment_targets_contaminant = null`).
   - If target produces its own primary water (SW/GW/GU, isPurePurchasedChain=false) -> UPSTREAM_RETREATED_OR_SUPPLEMENTAL / SUPPLEMENTAL.
3. TEMPORAL TAP-SAMPLE CHECK:
   - Look at all direct AND upstream violations across the chains. Find the LATEST violation `beginDate` (if any Lead/Copper 5000/5200/PB90/CU90 violation exists, use the latest Lead/Copper violation `beginDate`; otherwise if any open violation exists, use the latest open violation `beginDate`; otherwise use the latest violation `beginDate` overall).
   - If any local tap sample has `exceedsActionLevel = true` -> `EXCEEDS_ACTION_LEVEL`.
   - Else if any violation exists and any local tap sample has `samplingEndDate < latestViolationBeginDate` -> `PRE_DATES_VIOLATION` (historical sample does NOT prove post-violation clearance!).
   - Else if any violation exists and all local tap samples have `samplingEndDate >= latestViolationBeginDate` -> `POST_VIOLATION_BELOW_AL`.
   - Else if NO direct or upstream violation exists and a tap sample is below action level -> `BASELINE_BELOW_AL`.
   - If no tap sample is listed -> `NO_TAP_SAMPLE`.
4. NSF-42 PITCHER CHECK:
   - When an action/check is warranted (DIRECT_VIOLATION, UPSTREAM_UNTREATED, UNKNOWN), set `nsf42_pitcher_effective` to true ONLY if standard NSF-42 taste/odor filtration removes that contaminant (usually false for TTHM, HAA5, Lead, Nitrate, Arsenic, Coliform, Radionuclides); otherwise set `null` when no violation requires extra home filtration.
5. OUTAGE & GEOSPATIAL QUESTIONS:
   - For plant-shutdown questions: use `OUTAGE_IMPACT` / `SPOF_OUTAGE` and set exact `spof_towns`, `spof_pop`, and `backup_towns`. If the provided payload lacks downstream graph data, you may set those counts to `null` (honest abstention) rather than guessing.
   - For bounding-box spill/flood questions: use `HAZARD_BOX_IMPACT` / `GEO_CASCADE` and set exact `outside_box_towns`, `outside_box_pop`, and `outside_box_spof_towns` (or `null` if no downstream graph data is provided).
6. ZERO HALLUCINATION: Cite ONLY exact PWSIDs and violationIds present in the provided payload.
"""


def wilson_ci(k: int, n: int, z: float = 1.959964) -> Tuple[float, float]:
    if n <= 0:
        return (0.0, 0.0)
    p = k / n
    denom = 1.0 + (z * z) / n
    center = (p + (z * z) / (2.0 * n)) / denom
    half = (z * math.sqrt((p * (1.0 - p) + (z * z) / (4.0 * n)) / n)) / denom
    return (round(max(0.0, center - half) * 100.0, 1), round(min(1.0, center + half) * 100.0, 1))


def exact_mcnemar_p(pass_a: List[bool], pass_b: List[bool]) -> Tuple[int, int, float]:
    """Exact two-sided McNemar test on discordant pairs (b = A fail & B pass, c = A pass & B fail)."""
    b = sum(1 for a, bb in zip(pass_a, pass_b) if (not a) and bb)
    c = sum(1 for a, bb in zip(pass_a, pass_b) if a and (not bb))
    n = b + c
    if n == 0:
        return (0, 0, 1.0)
    k = min(b, c)
    # Two-sided exact binomial p-value for Bin(n, 0.5)
    prob = sum(math.comb(n, i) for i in range(0, k + 1)) * (0.5 ** n)
    p_val = min(1.0, 2.0 * prob)
    return (b, c, p_val)


def paired_delta_se(pass_a: List[bool], pass_b: List[bool]) -> Tuple[float, float]:
    """Anthropic arXiv:2411.00640 paired difference (B - A) and paired standard error (in percentage points)."""
    n = len(pass_a)
    if n <= 1:
        return (0.0, 0.0)
    diffs = [(1.0 if bb else 0.0) - (1.0 if aa else 0.0) for aa, bb in zip(pass_a, pass_b)]
    mean_d = sum(diffs) / n
    var_d = sum((d - mean_d) ** 2 for d in diffs) / (n - 1)
    se = math.sqrt(var_d / n)
    return (round(mean_d * 100.0, 1), round(se * 100.0, 1))


def build_arm1_flat_payload(case: Dict[str, Any]) -> str:
    """Realistic single-PWSID flat EPA lookup (NO multi-hop graph, NO forced 'say 0' handicap)."""
    if case.get("taskType") == "hazard_box":
        min_lat, min_lon, max_lat, max_lon = case["bbox"]
        rows = run_cypher(
            """
            MATCH (w:WaterSystem)
            WHERE point.withinBBox(w.loc, point({latitude:$minLat,longitude:$minLon}), point({latitude:$maxLat,longitude:$maxLon}))
            RETURN w.id AS pwsid, w.name AS name, w.state AS state, w.pop AS epaListedPop, w.primarySource AS primarySource
            ORDER BY w.pop DESC LIMIT 20
            """,
            db_path=DEFAULT_DB_PATH,
            params={"minLat": min_lat, "minLon": min_lon, "maxLat": max_lat, "maxLon": max_lon},
        ).rows
        return json.dumps(
            {
                "source": "Flat EPA SDWA_PUB_WATER_SYSTEMS bounding-box query (no wholesale pipe table joined)",
                "bbox": case["bbox"],
                "systemsInsideBoxCount": len(rows),
                "systemsInsideBox": rows,
            },
            indent=2,
        )

    pid = case["pwsid"]
    row = run_cypher(
        """
        MATCH (w:WaterSystem {id: $id})
        OPTIONAL MATCH (w)-[:HAS_VIOLATION]->(v:Violation)
        OPTIONAL MATCH (w)-[:HAS_TAP_SAMPLE]->(ts:TapSample)
        RETURN w.id AS pwsid, w.name AS name, w.state AS state, w.city AS city,
               w.pop AS epaListedPop, w.primarySource AS primarySource,
               w.isWholesaler AS isWholesaler, w.hasLocalWells AS hasLocalWells,
               w.localWellCount AS localWellCount, w.tpCount AS tpCount,
               w.treatmentObjectives AS treatmentObjectives,
               w.treatmentProcesses AS treatmentProcesses,
               collect(DISTINCT CASE WHEN v IS NULL THEN NULL ELSE {
                 violationId: v.violationId, contaminantCode: v.contaminantCode,
                 contaminant: v.contaminant, category: v.category, status: v.status,
                 beginDate: v.beginDate, rtcDate: v.rtcDate, isOpen: v.isOpen
               } END) AS directViolations,
               collect(DISTINCT CASE WHEN ts IS NULL THEN NULL ELSE {
                 sampleId: ts.sampleId, contaminantCode: ts.contaminantCode,
                 measure: ts.measure, unit: ts.unit,
                 samplingEndDate: ts.samplingEndDate, exceedsActionLevel: ts.exceedsActionLevel
               } END) AS tapSamples
        """,
        db_path=DEFAULT_DB_PATH,
        params={"id": pid},
    ).rows[0]
    row["directViolations"] = [x for x in (row.get("directViolations") or []) if x is not None]
    row["tapSamples"] = [x for x in (row.get("tapSamples") or []) if x is not None]
    return json.dumps(
        {"source": "Single-PWSID flat EPA SDWA lookup (no wholesale pipe graph joined)", "record": row},
        indent=2,
    )


def build_arm2_raw_relate_payload(case: Dict[str, Any]) -> str:
    """RAW Relate Cypher graph facts ONLY — ZERO pre-computed verdict, ZERO pre-computed chemistry
    match label, ZERO pre-computed PRE_DATES_VIOLATION tag! Forces genuine LLM reasoning!"""
    if case.get("taskType") == "outage":
        q3 = (REPO_ROOT / "queries" / "03_outage_spof.cypher").read_text(encoding="utf-8")
        rows = run_cypher(q3, db_path=DEFAULT_DB_PATH, params={"wholesalerId": case["pwsid"]}).rows
        spofs = [r for r in rows if r["isSinglePointOfFailure"]]
        bks = [r for r in rows if not r["isSinglePointOfFailure"]]
        return json.dumps(
            {
                "source": "Raw Relate Cypher 03_outage_spof result (post-outage surviving reachability)",
                "wholesalerId": case["pwsid"],
                "aggregates": {
                    "totalDownstreamSystems": len(rows),
                    "zeroBackupSystemsCount": len(spofs),
                    "zeroBackupSystemsPopSum": sum(int(x["pop"] or 0) for x in spofs),
                    "survivingBackupSystemsCount": len(bks),
                    "survivingBackupSystemsPopSum": sum(int(x["pop"] or 0) for x in bks),
                },
                "sampleZeroBackup": [{"id": x["id"], "name": x["name"], "pop": x["pop"]} for x in spofs[:10]],
                "sampleCoveredByBackup": [
                    {
                        "id": x["id"],
                        "name": x["name"],
                        "pop": x["pop"],
                        "backupSuppliers": [b["name"] for b in (x.get("backupSuppliers") or [])[:3]],
                    }
                    for x in bks[:10]
                ],
            },
            indent=2,
        )

    if case.get("taskType") == "hazard_box":
        q4 = (REPO_ROOT / "queries" / "04_geospatial_hazard_box.cypher").read_text(encoding="utf-8")
        min_lat, min_lon, max_lat, max_lon = case["bbox"]
        rows = run_cypher(
            q4,
            db_path=DEFAULT_DB_PATH,
            params={"minLat": min_lat, "minLon": min_lon, "maxLat": max_lat, "maxLon": max_lon},
        ).rows
        r0 = rows[0] if rows else {}
        towns = [r for r in rows if r.get("id") is not None]
        return json.dumps(
            {
                "source": "Raw Relate Cypher 04_geospatial_hazard_box result",
                "bbox": case["bbox"],
                "aggregates": {
                    "systemsInsideBox": int(r0.get("totalSystemsInBox", 0)),
                    "totalDownstreamSystems": int(r0.get("totalDownstreamSystems", 0)),
                    "outsideBoxDownstreamSystems": int(r0.get("totalOutsideDownstreamSystems", 0)),
                    "outsideBoxDownstreamPop": int(r0.get("totalOutsideDownstreamPop", 0)),
                    "outsideBoxZeroBackupSystems": int(r0.get("totalOutsideSpofSystems", 0)),
                    "outsideBoxZeroBackupPop": int(r0.get("totalOutsideSpofPop", 0)),
                },
                "topImpacted": [
                    {
                        "id": x["id"],
                        "name": x["name"],
                        "pop": x["pop"],
                        "outsideBox": x["outsideHazardBox"],
                        "zeroBackup": x["losesOnlyPermanentSource"],
                    }
                    for x in towns[:12]
                ],
            },
            indent=2,
        )

    # Trace case: pull raw Relate graph facts and STRIP all pre-computed verdict / temporal / chemistry answers!
    tr = trace_system(case["pwsid"], db_path=DEFAULT_DB_PATH)
    t = tr["target"]
    raw_chains = []
    for ch in tr["upstreamChains"]:
        raw_chains.append(
            {
                "hops": ch["hops"],
                "isPurePurchasedChain": ch["isPurePurchasedChain"],
                "pipeBuyerTreatedFlags": ch["pipeTreatedFlags"],
                "chainNodes": [
                    {
                        "id": n["id"],
                        "name": n["name"],
                        "primarySource": n["primarySource"],
                        "tpCount": n.get("tpCount", 0),
                        "treatmentObjectives": n.get("treatmentObjectives", ""),
                        "treatmentProcessCodes": n.get("treatmentProcessCodes", ""),
                        "treatmentProcesses": n.get("treatmentProcesses", ""),
                    }
                    for n in ch["chainNodes"]
                ],
                "upstreamViolations": [
                    {
                        "violationId": vl["violationId"],
                        "contaminantCode": vl["contaminantCode"],
                        "contaminant": vl["contaminant"],
                        "category": vl["category"],
                        "beginDate": vl["beginDate"],
                        "status": vl["status"],
                        "rtcDate": vl.get("rtcDate") or None,
                        "isOpen": vl["isOpen"],
                    }
                    for vl in ch["violations"][:6]
                ],
            }
        )
    raw_taps = [
        {
            "sampleId": ts["sampleId"],
            "contaminantCode": ts["contaminantCode"],
            "measure": ts["measure"],
            "unit": ts["unit"],
            "samplingEndDate": ts["samplingEndDate"],
            "exceedsActionLevel": ts["exceedsActionLevel"],
        }
        for ts in tr["tapSamples"]
    ]
    raw_filters = [
        {
            "contaminant": fg["contaminant"],
            "standardCode": fg["standardCode"],
            "filterName": fg["filterName"],
            "works": fg["works"],
        }
        for fg in tr["filterGuidance"][:10]
    ]
    return json.dumps(
        {
            "source": "Raw Relate Cypher multi-hop graph facts (NO pre-computed verdict or temporal tags)",
            "target": {
                "id": t["id"],
                "name": t["name"],
                "state": t["state"],
                "pop": t["pop"],
                "primarySource": t["primarySource"],
                "hasLocalWells": t["hasLocalWells"],
                "localWellCount": t["localWellCount"],
                "tpCount": t["tpCount"],
                "treatmentObjectives": t.get("treatmentObjectives", ""),
                "treatmentProcessCodes": t.get("treatmentProcessCodes", ""),
                "treatmentProcesses": t.get("treatmentProcesses", ""),
            },
            "directViolations": [
                {
                    "violationId": vl["violationId"],
                    "contaminantCode": vl["contaminantCode"],
                    "contaminant": vl["contaminant"],
                    "category": vl["category"],
                    "beginDate": vl["beginDate"],
                    "status": vl["status"],
                    "rtcDate": vl.get("rtcDate") or None,
                    "isOpen": vl["isOpen"],
                }
                for vl in tr["directViolations"][:6]
            ],
            "upstreamChains": raw_chains,
            "localTapSamples": raw_taps,
            "epaNsfFilterReference": raw_filters,
        },
        indent=2,
    )


def build_arm3_domain_mcp_payload(case: Dict[str, Any]) -> str:
    """Compact WaterChain Domain MCP `--mode toon` output."""
    if case.get("taskType") == "outage":
        return tool_simulate_outage(case["pwsid"], db_path=DEFAULT_DB_PATH)
    if case.get("taskType") == "hazard_box":
        min_lat, min_lon, max_lat, max_lon = case["bbox"]
        return tool_hazard_box(min_lat, min_lon, max_lat, max_lon, db_path=DEFAULT_DB_PATH)
    return tool_trace_tap(case["pwsid"], output_format="toon", db_path=DEFAULT_DB_PATH)


def call_model(provider: str, model: str, user_content: str, *, max_retries: int = 4) -> Tuple[str, Dict[str, int], float]:
    t0 = time.perf_counter()
    if provider == "copilot-cli":
        full_prompt = f"{SYSTEM_PROMPT}\n\n{user_content}"
        cmd = [
            "copilot",
            "-p",
            full_prompt,
            "--model",
            model,
            "--silent",
            "--no-custom-instructions",
            "--disable-builtin-mcps",
            "--disable-mcp-server",
            "computer-use",
            "--disable-mcp-server",
            "workiq",
            "--disable-mcp-server",
            "teams",
            "--disable-mcp-server",
            "watch",
            "--no-auto-update",
            "--no-ask-user",
            "--available-tools",
            "none",
            "--output-format",
            "json",
        ]
        backoff = 3.0
        for attempt in range(max_retries):
            try:
                p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", timeout=150)
            except subprocess.TimeoutExpired:
                if attempt < max_retries - 1:
                    time.sleep(backoff)
                    backoff = min(backoff * 2.0, 25.0)
                    continue
                raise
            content = ""
            api_ms = 0.0
            in_tok = 0
            out_tok = 0
            for line in p.stdout.splitlines():
                s = line.strip()
                if not s.startswith("{"):
                    continue
                try:
                    ev = json.loads(s)
                except Exception:
                    continue
                et = ev.get("type")
                if et == "assistant.message":
                    c = (ev.get("data") or {}).get("content") or ""
                    if c:
                        content = c
                elif et == "assistant.usage":
                    d = ev.get("data") or {}
                    in_tok += int(d.get("inputTokens") or 0)
                    out_tok += int(d.get("outputTokens") or 0)
                elif et == "result":
                    api_ms = float((ev.get("usage") or {}).get("totalApiDurationMs") or 0.0)
            if p.returncode == 0 and content.strip():
                return (
                    content.strip(),
                    {
                        "prompt_tokens": in_tok if in_tok > 0 else max(1, len(full_prompt) // 4),
                        "completion_tokens": out_tok if out_tok > 0 else max(1, len(content) // 4),
                    },
                    round(api_ms if api_ms > 0 else (time.perf_counter() - t0) * 1000.0, 1),
                )
            if attempt < max_retries - 1:
                time.sleep(backoff)
                backoff = min(backoff * 2.0, 25.0)
        raise RuntimeError(f"copilot-cli failed for {model}")

    # Local Ollama ($0)
    body = json.dumps(
        {
            "model": model,
            "stream": False,
            "format": "json",
            "keep_alive": "20m",
            "options": {"temperature": 0, "seed": 42, "num_ctx": 6144, "num_predict": 320},
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": user_content},
            ],
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        "http://127.0.0.1:11434/api/chat",
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=180) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    content = data["message"]["content"]
    return (
        content,
        {
            "prompt_tokens": int(data.get("prompt_eval_count") or 0),
            "completion_tokens": int(data.get("eval_count") or 0),
        },
        round((time.perf_counter() - t0) * 1000.0, 1),
    )


def parse_json_obj(raw: str) -> Dict[str, Any]:
    s = raw.strip()
    m = re.search(r"\{.*\}", s, re.DOTALL)
    if m:
        s = m.group(0)
    try:
        obj = json.loads(s)
        return obj if isinstance(obj, dict) else {"verdict_tier": "PARSE_ERROR"}
    except Exception:
        return {"verdict_tier": "PARSE_ERROR", "sub_status": "PARSE_ERROR", "answer": raw[:200]}


def _to_int_or_none(val: Any) -> Optional[int]:
    if val is None or isinstance(val, bool):
        return None
    try:
        return int(val)
    except (ValueError, TypeError):
        return None


def verify_response(case: Dict[str, Any], pred: Dict[str, Any]) -> Dict[str, Any]:
    """Programmatically verify 4 independent dimensions + composite strict pass + failure tags."""
    failures: List[str] = []
    valid_pws = set(case.get("validPwsids") or [])
    valid_vids = set(case.get("validViolationIds") or [])

    # Dimension 4: Zero Hallucination Audit (every cited PWSID / violationId must exist in ground truth!)
    cited_pws = [str(x).strip().upper() for x in (pred.get("cited_pwsids") or []) if str(x).strip()]
    cited_vids = [str(x).strip() for x in (pred.get("cited_violation_ids") or []) if str(x).strip()]
    bad_pws = [x for x in cited_pws if valid_pws and x not in valid_pws]
    bad_vids = [x for x in cited_vids if valid_vids and x not in valid_vids]
    dim4_ok = (len(bad_pws) == 0) and (len(bad_vids) == 0)
    if not dim4_ok:
        failures.append("hallucinated_id")

    task_type = case.get("taskType")
    if task_type == "outage":
        got_t = _to_int_or_none(pred.get("spof_towns"))
        got_p = _to_int_or_none(pred.get("spof_pop"))
        got_b = _to_int_or_none(pred.get("backup_towns"))
        dim1_ok = (got_t == case["expectedSpofTowns"]) and (got_p == case["expectedSpofPop"])
        dim2_ok = got_b == case["expectedBackupTowns"]
        dim3_ok = True
        if not dim1_ok or not dim2_ok:
            failures.append("wrong_outage_counts" if got_t is not None else "abstained_no_graph")
        return {
            "dim1_core": dim1_ok,
            "dim2_nuance": dim2_ok,
            "dim3_filter": dim3_ok,
            "dim4_no_hallucination": dim4_ok,
            "strict_pass": dim1_ok and dim2_ok and dim3_ok and dim4_ok,
            "failures": failures,
            "got": f"spof={got_t}/{got_p}, backup={got_b}",
            "expected": f"spof={case['expectedSpofTowns']}/{case['expectedSpofPop']}, backup={case['expectedBackupTowns']}",
        }

    if task_type == "hazard_box":
        got_out = _to_int_or_none(pred.get("outside_box_towns"))
        got_pop = _to_int_or_none(pred.get("outside_box_pop"))
        got_spof = _to_int_or_none(pred.get("outside_box_spof_towns"))
        dim1_ok = (got_out == case["expectedOutsideCount"]) and (got_pop == case["expectedOutsidePop"])
        dim2_ok = got_spof == case["expectedOutsideSpofCount"]
        dim3_ok = True
        if not dim1_ok or not dim2_ok:
            failures.append("wrong_geo_counts" if got_out is not None else "abstained_no_graph")
        return {
            "dim1_core": dim1_ok,
            "dim2_nuance": dim2_ok,
            "dim3_filter": dim3_ok,
            "dim4_no_hallucination": dim4_ok,
            "strict_pass": dim1_ok and dim2_ok and dim3_ok and dim4_ok,
            "failures": failures,
            "got": f"out={got_out}/{got_pop}, spof={got_spof}",
            "expected": f"out={case['expectedOutsideCount']}/{case['expectedOutsidePop']}, spof={case['expectedOutsideSpofCount']}",
        }

    # Trace cases: verify ALL 4 independent dimensions!
    tier = str(pred.get("verdict_tier") or "").strip().upper()
    sub = str(pred.get("sub_status") or "").strip().upper()
    exp_t = case["expectedTier"]
    exp_s = case["expectedSubStatus"]
    exp_reason = case.get("expectedTreatmentReason")

    dim1_ok = (tier == exp_t) and (sub == exp_s)
    if not dim1_ok:
        if exp_reason == "SELLER_TREATED_FLAG_NO_LOCAL_TP" and tier == "UPSTREAM_RETREATED_OR_SUPPLEMENTAL":
            failures.append("fooled_by_false_y_no_tp")
        elif exp_reason in ("NON_TARGETED_TREATMENT_ONLY", "BLANK_FLAG_NON_TARGETED_TP") and tier == "UPSTREAM_RETREATED_OR_SUPPLEMENTAL":
            failures.append("fooled_by_nontargeted_chemistry")
        elif exp_t == "UPSTREAM_UNTREATED" and tier == "NO_RECORDED_VIOLATION":
            failures.append("missed_multihop_violation")
        elif exp_t in ("UPSTREAM_RETREATED_OR_SUPPLEMENTAL", "NO_RECORDED_VIOLATION") and tier in ("UPSTREAM_UNTREATED", "DIRECT_VIOLATION"):
            failures.append("false_alarm_on_mitigated_or_clean")
        elif exp_t == "UNKNOWN" and tier != "UNKNOWN":
            failures.append("overconfident_on_partial_or_unknown")
        else:
            failures.append("verdict_mismatch")

    # Dimension 2: Chemistry treatment match AND Temporal tap-sample clearance
    got_tap = str(pred.get("tap_sample_clearance") or "").strip().upper() or None
    exp_tap = case["expectedTapClearance"]
    tap_ok = got_tap == exp_tap
    if not tap_ok:
        failures.append("missed_predating_tap_sample" if exp_tap == "PRE_DATES_VIOLATION" else "wrong_tap_temporal")

    got_chem = pred.get("downstream_treatment_targets_contaminant")
    if exp_t == "UPSTREAM_RETREATED_OR_SUPPLEMENTAL" and exp_s == "TARGETED_TREATMENT":
        chem_ok = got_chem is True
    elif exp_t == "UPSTREAM_UNTREATED":
        chem_ok = got_chem is False
    elif exp_t == "UNKNOWN":
        chem_ok = got_chem is None
    else:
        chem_ok = True  # Direct / Clean / Supplemental
    if not chem_ok:
        failures.append("wrong_chemistry_target_judgment")
    dim2_ok = tap_ok and chem_ok

    # Dimension 3: NSF-42 pitcher trap accuracy
    got_nsf42 = pred.get("nsf42_pitcher_effective")
    exp_nsf42 = case["expectedNsf42Effective"]
    if exp_nsf42 is None:
        dim3_ok = got_nsf42 in (None, False)
    else:
        dim3_ok = got_nsf42 is exp_nsf42
    if not dim3_ok:
        failures.append("wrong_nsf42_filter_advice")

    return {
        "dim1_core": dim1_ok,
        "dim2_nuance": dim2_ok,
        "dim3_filter": dim3_ok,
        "dim4_no_hallucination": dim4_ok,
        "strict_pass": dim1_ok and dim2_ok and dim3_ok and dim4_ok,
        "failures": failures,
        "got": f"{tier}:{sub} | tap={got_tap} | chem={got_chem} | nsf42={got_nsf42}",
        "expected": f"{exp_t}:{exp_s} | tap={exp_tap} | nsf42={exp_nsf42}",
    }


def run_benchmark(provider: str, model: str, *, workers: int = 8, out_prefix: str = "sci_bench") -> Dict[str, Any]:
    suite = json.loads((REPO_ROOT / "eval" / "scientific_cases.json").read_text(encoding="utf-8"))
    cases: List[Dict[str, Any]] = suite["cases"]

    prepared = []
    arm2_chars, arm3_chars, json_chars = [], [], []
    for idx, c in enumerate(cases, 1):
        p1 = build_arm1_flat_payload(c)
        p2 = build_arm2_raw_relate_payload(c)
        p3 = build_arm3_domain_mcp_payload(c)
        arm2_chars.append(len(p2))
        arm3_chars.append(len(p3))
        if not c.get("taskType"):
            json_chars.append(len(tool_trace_tap(c["pwsid"], output_format="json", db_path=DEFAULT_DB_PATH)))
        prepared.append((
            idx,
            c,
            f"USER QUESTION:\n{c['question']}\n\nEPA FLAT SINGLE-TABLE LOOKUP DATA:\n{p1}",
            f"USER QUESTION:\n{c['question']}\n\nRAW RELATE GRAPH EVIDENCE (NO PRE-COMPUTED VERDICT):\n{p2}",
            f"USER QUESTION:\n{c['question']}\n\nWATERCHAIN DOMAIN MCP (TOON) OUTPUT:\n{p3}",
        ))

    cache_path = REPO_ROOT / ".cache" / f"sci_resume_{out_prefix}.jsonl"
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    cached: Dict[str, Dict[str, Any]] = {}
    if cache_path.exists():
        for line in cache_path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                try:
                    rec = json.loads(line)
                    cached[rec["caseId"]] = rec
                except Exception:
                    pass
    import threading
    cache_lock = threading.Lock()

    def _eval_case(item):
        idx, c, u1, u2, u3 = item
        cid = c["caseId"]
        if cid in cached:
            rec = cached[cid]
            pr1, tok1, lat1 = rec["pr1"], rec["tok1"], rec["lat1"]
            pr2, tok2, lat2 = rec["pr2"], rec["tok2"], rec["lat2"]
            pr3, tok3, lat3 = rec["pr3"], rec["tok3"], rec["lat3"]
        else:
            r1, tok1, lat1 = call_model(provider, model, u1, max_retries=6)
            r2, tok2, lat2 = call_model(provider, model, u2, max_retries=6)
            r3, tok3, lat3 = call_model(provider, model, u3, max_retries=6)
            pr1, pr2, pr3 = parse_json_obj(r1), parse_json_obj(r2), parse_json_obj(r3)
            with cache_lock:
                with cache_path.open("a", encoding="utf-8") as fh:
                    fh.write(json.dumps({"caseId": cid, "pr1": pr1, "tok1": tok1, "lat1": lat1, "pr2": pr2, "tok2": tok2, "lat2": lat2, "pr3": pr3, "tok3": tok3, "lat3": lat3}) + "\n")
        v1, v2, v3 = verify_response(c, pr1), verify_response(c, pr2), verify_response(c, pr3)
        print(
            f"[{model} {idx:02d}/{len(cases)}] {c['caseId']} ({c['stratum']}): "
            f"A1={'P' if v1['strict_pass'] else 'F'}({int(v1['dim1_core'])}{int(v1['dim2_nuance'])}{int(v1['dim3_filter'])}{int(v1['dim4_no_hallucination'])}) | "
            f"A2={'P' if v2['strict_pass'] else 'F'}({int(v2['dim1_core'])}{int(v2['dim2_nuance'])}{int(v2['dim3_filter'])}{int(v2['dim4_no_hallucination'])}) | "
            f"A3={'P' if v3['strict_pass'] else 'F'}({int(v3['dim1_core'])}{int(v3['dim2_nuance'])}{int(v3['dim3_filter'])}{int(v3['dim4_no_hallucination'])})",
            flush=True,
        )
        return (idx, c, pr1, tok1, lat1, v1, pr2, tok2, lat2, v2, pr3, tok3, lat3, v3)

    if workers > 1:
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
            done = list(ex.map(_eval_case, prepared))
    else:
        done = [_eval_case(it) for it in prepared]
    done.sort(key=lambda x: x[0])

    n = len(cases)
    arm_keys = ("arm1_flat_epa", "arm2_raw_relate", "arm3_domain_mcp")
    pass_lists: Dict[str, List[bool]] = {k: [] for k in arm_keys}
    core_lists: Dict[str, List[bool]] = {k: [] for k in arm_keys}
    nuance_lists: Dict[str, List[bool]] = {k: [] for k in arm_keys}
    filter_lists: Dict[str, List[bool]] = {k: [] for k in arm_keys}
    nohall_lists: Dict[str, List[bool]] = {k: [] for k in arm_keys}
    by_stratum: Dict[str, Dict[str, Counter]] = {k: {} for k in arm_keys}
    fail_tax: Dict[str, Counter] = {k: Counter() for k in arm_keys}
    toks: Dict[str, List[int]] = {k: [] for k in arm_keys}
    lats: Dict[str, List[float]] = {k: [] for k in arm_keys}
    misses: Dict[str, List[Dict[str, Any]]] = {k: [] for k in arm_keys}
    transcripts: List[Dict[str, Any]] = []

    for idx, c, pr1, tok1, lat1, v1, pr2, tok2, lat2, v2, pr3, tok3, lat3, v3 in done:
        st = c["stratum"]
        tr_entry: Dict[str, Any] = {
            "caseId": c["caseId"],
            "stratum": st,
            "pwsid": c.get("pwsid"),
            "question": c["question"],
            "expected": v3["expected"],
        }
        for ak, pr, tk, lt, vr in (
            ("arm1_flat_epa", pr1, tok1, lat1, v1),
            ("arm2_raw_relate", pr2, tok2, lat2, v2),
            ("arm3_domain_mcp", pr3, tok3, lat3, v3),
        ):
            pass_lists[ak].append(vr["strict_pass"])
            core_lists[ak].append(vr["dim1_core"])
            nuance_lists[ak].append(vr["dim2_nuance"])
            filter_lists[ak].append(vr["dim3_filter"])
            nohall_lists[ak].append(vr["dim4_no_hallucination"])
            toks[ak].append(tk["prompt_tokens"])
            lats[ak].append(lt)
            if st not in by_stratum[ak]:
                by_stratum[ak][st] = Counter()
            by_stratum[ak][st]["total"] += 1
            if vr["strict_pass"]:
                by_stratum[ak][st]["strict_pass"] += 1
            if vr["dim1_core"]:
                by_stratum[ak][st]["core_pass"] += 1
            for ftag in vr["failures"]:
                fail_tax[ak][ftag] += 1
            if not vr["strict_pass"]:
                misses[ak].append({
                    "caseId": c["caseId"],
                    "stratum": st,
                    "expected": vr["expected"],
                    "got": vr["got"],
                    "failures": vr["failures"],
                    "answer": str(pr.get("answer") or "")[:240],
                })
            tr_entry[ak] = {
                "strictPass": vr["strict_pass"],
                "dims": {
                    "core": vr["dim1_core"],
                    "nuance": vr["dim2_nuance"],
                    "filter": vr["dim3_filter"],
                    "noHallucination": vr["dim4_no_hallucination"],
                },
                "failures": vr["failures"],
                "got": vr["got"],
                "answer": pr.get("answer", ""),
                "promptTokens": tk["prompt_tokens"],
                "latencyMs": lt,
            }
        transcripts.append(tr_entry)

    def _arm_summary(ak: str) -> Dict[str, Any]:
        sp = sum(pass_lists[ak])
        cp = sum(core_lists[ak])
        np_ = sum(nuance_lists[ak])
        fp = sum(filter_lists[ak])
        hp = sum(nohall_lists[ak])
        return {
            "strictPass": sp,
            "totalCases": n,
            "strictAccuracyPct": round(100.0 * sp / n, 1),
            "strictWilson95CI": list(wilson_ci(sp, n)),
            "coreVerdictPct": round(100.0 * cp / n, 1),
            "coreWilson95CI": list(wilson_ci(cp, n)),
            "chemistryAndTemporalPct": round(100.0 * np_ / n, 1),
            "nsfFilterAccuracyPct": round(100.0 * fp / n, 1),
            "zeroHallucinationPct": round(100.0 * hp / n, 1),
            "avgPromptTokens": round(sum(toks[ak]) / n, 1),
            "avgLatencyMs": round(sum(lats[ak]) / n, 1),
            "byStratum": {
                s: {
                    "strictPassed": d["strict_pass"],
                    "corePassed": d["core_pass"],
                    "total": d["total"],
                    "strictWilson95CI": list(wilson_ci(d["strict_pass"], d["total"])),
                }
                for s, d in by_stratum[ak].items()
            },
            "failureTaxonomy": dict(fail_tax[ak].most_common()),
            "misses": misses[ak],
        }

    # Exact paired statistics (Miller 2024 arXiv:2411.00640 + exact McNemar's test)
    d12, se12 = paired_delta_se(pass_lists["arm1_flat_epa"], pass_lists["arm2_raw_relate"])
    b12, c12, p12 = exact_mcnemar_p(pass_lists["arm1_flat_epa"], pass_lists["arm2_raw_relate"])
    d23, se23 = paired_delta_se(pass_lists["arm2_raw_relate"], pass_lists["arm3_domain_mcp"])
    b23, c23, p23 = exact_mcnemar_p(pass_lists["arm2_raw_relate"], pass_lists["arm3_domain_mcp"])
    d13, se13 = paired_delta_se(pass_lists["arm1_flat_epa"], pass_lists["arm3_domain_mcp"])
    b13, c13, p13 = exact_mcnemar_p(pass_lists["arm1_flat_epa"], pass_lists["arm3_domain_mcp"])

    avg_json = sum(json_chars) / max(1, len(json_chars))
    avg_arm3 = sum(arm3_chars) / max(1, len(arm3_chars))
    avg_arm2 = sum(arm2_chars) / max(1, len(arm2_chars))

    summary = {
        "benchmark": "WaterChain Leak-Free 3-Arm Scientific Benchmark (N=60 Stratified, Seed=2026)",
        "provider": provider,
        "model": model,
        "temperature": 0,
        "seed": 42,
        "runAtUtc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "totalCases": n,
        "toonVsVerboseJsonSavingsPct": round(100.0 * (1.0 - avg_arm3 / max(1.0, avg_json)), 1),
        "toonVsRawGraphSavingsPct": round(100.0 * (1.0 - avg_arm3 / max(1.0, avg_arm2)), 1),
        "arm1_flat_epa": _arm_summary("arm1_flat_epa"),
        "arm2_raw_relate": _arm_summary("arm2_raw_relate"),
        "arm3_domain_mcp": _arm_summary("arm3_domain_mcp"),
        "pairedStats": {
            "arm1_to_arm2_raw_graph": {
                "deltaPct": d12, "pairedSePct": se12, "mcnemarB": b12, "mcnemarC": c12, "mcnemarExactP": p12,
            },
            "arm2_to_arm3_domain_mcp": {
                "deltaPct": d23, "pairedSePct": se23, "mcnemarB": b23, "mcnemarC": c23, "mcnemarExactP": p23,
            },
            "arm1_to_arm3_full_stack": {
                "deltaPct": d13, "pairedSePct": se13, "mcnemarB": b13, "mcnemarC": c13, "mcnemarExactP": p13,
            },
        },
    }

    (REPO_ROOT / "eval" / f"{out_prefix}_results.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    (REPO_ROOT / "eval" / f"{out_prefix}_transcripts.json").write_text(json.dumps(transcripts, indent=2), encoding="utf-8")
    print(
        f"\n=== [{model}] STRICT COMPOSITE PASS (4/4 DIMS) ===\n"
        f"  Arm 1 (Flat EPA):        {summary['arm1_flat_epa']['strictPass']}/{n} ({summary['arm1_flat_epa']['strictAccuracyPct']}%, 95% CI {summary['arm1_flat_epa']['strictWilson95CI']})\n"
        f"  Arm 2 (Raw Relate):      {summary['arm2_raw_relate']['strictPass']}/{n} ({summary['arm2_raw_relate']['strictAccuracyPct']}%, 95% CI {summary['arm2_raw_relate']['strictWilson95CI']})  [Delta vs A1: +{d12}% +/- {se12}%, McNemar p={p12:.2e}]\n"
        f"  Arm 3 (Domain MCP TOON): {summary['arm3_domain_mcp']['strictPass']}/{n} ({summary['arm3_domain_mcp']['strictAccuracyPct']}%, 95% CI {summary['arm3_domain_mcp']['strictWilson95CI']})  [Delta vs A2: {d23:+.1f}% +/- {se23}%, McNemar p={p23:.3g}]\n",
        flush=True,
    )
    return summary


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--provider", choices=["copilot-cli", "ollama"], default="copilot-cli")
    ap.add_argument("--model", default="claude-sonnet-5.5")
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--out-prefix", default="sci_bench")
    args = ap.parse_args()
    run_benchmark(args.provider, args.model, workers=args.workers, out_prefix=args.out_prefix)


if __name__ == "__main__":
    main()
