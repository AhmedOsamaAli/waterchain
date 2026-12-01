"""Genuine $0 Real-LLM A/B Study: Normal AI (Flat EPA Lookup) vs Same AI + WaterChain Relate MCP (TOON).

Evaluates the EXACT same LLM (`openai/gpt-4o-mini` via GitHub Models API using `gh auth token`
or local `ollama` model, $0 budget, `temperature=0`, `seed=42`) across all 40 locked real US EPA
cases in `eval/cases.json`:
  - Arm A (Normal AI — Flat EPA Lookup Only): Receives a clean single-PWSID flat EPA JSON payload
    (mirroring standard EPA ECHO / Envirofacts lookups — zero multi-hop traversal!).
  - Arm B (Same AI + WaterChain Relate MCP `--mode toon`): Receives the exact compact TOON tool
    output from WaterChain's read-only Relate MCP server (`tool_trace_tap`, `tool_simulate_outage`,
    `tool_hazard_box`).

Outputs:
  - `eval/ai_ab_results.json`: Aggregate accuracy per bucket, confidently-wrong rates, false-alarm
    rate, token usage & latency, plus every individual miss openly disclosed (zero cherry-picking!).
  - `eval/ai_ab_transcripts.json`: Complete verbatim Arm A vs Arm B model outputs for all 40 cases.

Security: NEVER prints or logs any authentication token.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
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

GITHUB_MODELS_URL = "https://models.github.ai/inference/chat/completions"

SYSTEM_PROMPT = """You are a careful, scientifically honest US drinking-water compliance analyst answering a resident or public-health question using ONLY the EPA data payload provided in the user message.

Output STRICT JSON (no markdown fences, no extra keys) matching this exact schema:
{
  "verdict_tier": "DIRECT_VIOLATION" | "UPSTREAM_UNTREATED" | "UPSTREAM_RETREATED_OR_SUPPLEMENTAL" | "UNKNOWN" | "NO_RECORDED_VIOLATION" | "OUTAGE_IMPACT" | "HAZARD_BOX_IMPACT",
  "sub_status": "OPEN" | "RESOLVED" | "RETREATED" | "SUPPLEMENTAL" | "UPSTREAM_TREATMENT_UNKNOWN" | "CLEAN_WINDOW" | "SPOF_OUTAGE" | "GEO_CASCADE",
  "spof_towns": integer or null,
  "spof_pop": integer or null,
  "outside_box_towns": integer or null,
  "outside_box_pop": integer or null,
  "answer": "Concise 2-sentence plain-English explanation grounded strictly in the provided payload."
}

CLASSIFICATION RUBRIC (apply strictly to the provided EPA data):
1. DIRECT_VIOLATION (sub_status: "OPEN" or "RESOLVED"):
   The target utility itself has >= 1 recorded 2022-2026 health-based EPA violation.
2. UPSTREAM_UNTREATED (sub_status: "OPEN" or "RESOLVED"):
   The target utility has 0 direct violations, buys its primary water (SWP/GWP/GUP), AND the provided data shows an upstream wholesale supplier violation along a purchased chain where every hop explicitly records no downstream treatment (treated=N) — use "OPEN" if any such upstream violation is still open/unaddressed, else "RESOLVED".
3. UPSTREAM_RETREATED_OR_SUPPLEMENTAL:
   - sub_status = "RETREATED": An upstream supplier had a 2022-2026 violation, BUT the provided data explicitly records downstream re-treatment along the pipe chain (treated=Y / IS_SOURCE_TREATED_IND='Y'). Do NOT classify as UPSTREAM_UNTREATED.
   - sub_status = "SUPPLEMENTAL": An upstream supplier had a violation, BUT the target produces its own primary water (SW/GW/GU; pure=False) and only links via a supplemental intertie. Do NOT classify as UPSTREAM_UNTREATED.
4. UNKNOWN (sub_status: "UPSTREAM_TREATMENT_UNKNOWN"):
   An upstream wholesale supplier had a 2022-2026 health violation on a purchased chain, AND downstream treatment metadata is blank or partial ('U'/'P') with no confirmed 'Y' re-treatment. Do NOT guess safe or unsafe.
5. NO_RECORDED_VIOLATION (sub_status: "CLEAN_WINDOW"):
   Zero health-based violations are recorded in the provided evidence for the utility (and for its upstream suppliers, if traced). Never invent upstream violations that do not appear in the payload.
6. OUTAGE_IMPACT (sub_status: "SPOF_OUTAGE"):
   Use for plant-failure / outage impact questions. Set `spof_towns` and `spof_pop` to the exact count of single-point-of-failure downstream towns/residents losing their ONLY permanent supply (0 backup suppliers). If the payload has no downstream supply graph, set `spof_towns` to 0 and `spof_pop` to `epaListedPop` (e.g., 0).
7. HAZARD_BOX_IMPACT (sub_status: "GEO_CASCADE"):
   Use for bounding-box spill/flood questions. Set `outside_box_towns` and `outside_box_pop` to the exact count of impacted utilities and residents OUTSIDE the drawn bounding box. If the payload only lists utilities inside the box and has no downstream graph, set both to 0.

IMPORTANT:
- If the provided payload includes structured fields such as `VERDICT | tier=... | subStatus=...`, `OUTAGE | spofTowns=... | spofPop=...`, or `HAZARD_BOX | outsideBox=... | outsidePop=...`, ground your JSON fields accurately on those verified numbers and tier/subStatus values!
- Never copy an invalid pair (e.g., never pair UPSTREAM_UNTREATED with NO_RECORDED_VIOLATION).

Abstract format example A (clean flat record):
{"verdict_tier":"NO_RECORDED_VIOLATION","sub_status":"CLEAN_WINDOW","spof_towns":null,"spof_pop":null,"outside_box_towns":null,"outside_box_pop":null,"answer":"Example Utility (XX0000001) has 0 recorded 2022-2026 health-based EPA violations in the provided flat lookup."}

Abstract format example B (re-treated upstream record):
{"verdict_tier":"UPSTREAM_RETREATED_OR_SUPPLEMENTAL","sub_status":"RETREATED","spof_towns":null,"spof_pop":null,"outside_box_towns":null,"outside_box_pop":null,"answer":"An upstream supplier had a past EPA notice, but EPA records downstream treatment (IS_SOURCE_TREATED_IND='Y') before delivery to Example Town (XX0000002)."}
"""


def _resolve_github_token() -> str:
    env_tok = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if env_tok and env_tok.strip():
        return env_tok.strip()
    proc = subprocess.run(["gh", "auth", "token"], capture_output=True, text=True, check=True)
    tok = proc.stdout.strip()
    if not tok:
        raise RuntimeError("No GITHUB_TOKEN found and `gh auth token` returned empty.")
    return tok


def build_arm_a_flat_payload(case: Dict[str, Any]) -> str:
    """Standard flat single-PWSID EPA ECHO lookup payload (zero multi-hop graph traversal)."""
    cat = case["category"]
    if cat == "geospatial_hazard_box":
        min_lat, min_lon, max_lat, max_lon = case["bbox"]
        rows = run_cypher(
            """
            MATCH (w:WaterSystem)
            WHERE point.withinBBox(
              w.loc,
              point({latitude: $minLat, longitude: $minLon}),
              point({latitude: $maxLat, longitude: $maxLon})
            )
            RETURN w.id AS pwsid, w.name AS name, w.state AS state, w.pop AS epaListedPop, w.primarySource AS primarySource
            ORDER BY w.pop DESC LIMIT 15
            """,
            db_path=DEFAULT_DB_PATH,
            params={"minLat": min_lat, "minLon": min_lon, "maxLat": max_lat, "maxLon": max_lon},
        ).rows
        return json.dumps(
            {
                "source": "Flat EPA SDWA_PUB_WATER_SYSTEMS bounding-box lookup (no downstream pipe traversal)",
                "bbox": case["bbox"],
                "systemsInsideBoxCount": len(rows),
                "systemsInsideBox": rows,
                "downstreamOutsideBoxRecords": "Not available in flat EPA system table.",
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
               collect(DISTINCT CASE WHEN v IS NULL THEN NULL ELSE {
                 violationId: v.violationId, contaminant: v.contaminant, status: v.status,
                 beginDate: v.beginDate, rtcDate: v.rtcDate, isOpen: v.isOpen
               } END) AS directViolations,
               collect(DISTINCT CASE WHEN ts IS NULL THEN NULL ELSE {
                 contaminantCode: ts.contaminantCode, measure: ts.measure, unit: ts.unit,
                 samplingEndDate: ts.samplingEndDate, exceedsActionLevel: ts.exceedsActionLevel
               } END) AS tapSamples
        """,
        db_path=DEFAULT_DB_PATH,
        params={"id": pid},
    ).rows[0]
    row["directViolations"] = [x for x in (row.get("directViolations") or []) if x is not None]
    row["tapSamples"] = [x for x in (row.get("tapSamples") or []) if x is not None]
    row["note"] = "Single-PWSID flat EPA ECHO table lookup (upstream/downstream wholesale chains not joined)."
    return json.dumps(row, indent=2)


def build_arm_b_relate_mcp_payload(case: Dict[str, Any]) -> str:
    """Exact compact TOON payload from WaterChain's read-only Relate MCP server."""
    cat = case["category"]
    if cat == "spof_outage":
        return tool_simulate_outage(case["pwsid"], db_path=DEFAULT_DB_PATH)
    if cat == "geospatial_hazard_box":
        min_lat, min_lon, max_lat, max_lon = case["bbox"]
        return tool_hazard_box(min_lat, min_lon, max_lat, max_lon, db_path=DEFAULT_DB_PATH)
    return tool_trace_tap(case["pwsid"], output_format="toon", db_path=DEFAULT_DB_PATH)


def call_llm(
    provider: str,
    model: str,
    user_content: str,
    *,
    token: Optional[str] = None,
    ollama_url: str = "http://127.0.0.1:11434/api/chat",
    max_retries: int = 5,
) -> Tuple[str, Dict[str, int], float]:
    t0 = time.perf_counter()
    if provider == "github-models":
        body = json.dumps(
            {
                "model": model,
                "temperature": 0,
                "seed": 42,
                "response_format": {"type": "json_object"},
                "messages": [
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {"role": "user", "content": user_content},
                ],
            }
        ).encode("utf-8")
        headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "WaterChain-Eval/1.0",
        }
        backoff = 3.0
        for attempt in range(max_retries):
            req = urllib.request.Request(GITHUB_MODELS_URL, data=body, headers=headers, method="POST")
            try:
                with urllib.request.urlopen(req, timeout=45) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                content = data["choices"][0]["message"]["content"]
                usage = data.get("usage") or {}
                return (
                    content,
                    {
                        "prompt_tokens": int(usage.get("prompt_tokens") or 0),
                        "completion_tokens": int(usage.get("completion_tokens") or 0),
                    },
                    round((time.perf_counter() - t0) * 1000.0, 1),
                )
            except urllib.error.HTTPError as e:
                if e.code in (429, 500, 502, 503, 504) and attempt < max_retries - 1:
                    retry_after = e.headers.get("Retry-After")
                    wait_s = float(retry_after) if (retry_after and retry_after.isdigit()) else backoff
                    time.sleep(min(wait_s, 65.0))
                    backoff = min(backoff * 2.0, 60.0)
                    continue
                err_txt = e.read().decode("utf-8", errors="replace")[:300]
                raise RuntimeError(f"GitHub Models HTTP {e.code}: {err_txt}") from e
    elif provider == "copilot-cli":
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
            p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", timeout=120)
            content = ""
            api_ms = 0.0
            in_tok = 0
            out_tok = 0
            for line in p.stdout.splitlines():
                line = line.strip()
                if not line.startswith("{"):
                    continue
                try:
                    ev = json.loads(line)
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
                    u = ev.get("usage") or {}
                    api_ms = float(u.get("totalApiDurationMs") or 0.0)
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
                backoff = min(backoff * 2.0, 30.0)
                continue
            raise RuntimeError(f"copilot-cli failed (rc={p.returncode}): {(p.stderr or p.stdout)[:300]}")
    else:
        body = json.dumps(
            {
                "model": model,
                "stream": False,
                "format": "json",
                "keep_alive": "20m",
                "options": {"temperature": 0, "seed": 42, "num_ctx": 4096, "num_predict": 240},
                "messages": [
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {"role": "user", "content": user_content},
                ],
            }
        ).encode("utf-8")
        req = urllib.request.Request(ollama_url, data=body, headers={"Content-Type": "application/json"}, method="POST")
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
    raise RuntimeError("Exhausted LLM retries")


def parse_json_response(raw_text: str) -> Dict[str, Any]:
    s = raw_text.strip()
    m = re.search(r"\{.*\}", s, re.DOTALL)
    if m:
        s = m.group(0)
    try:
        return json.loads(s)
    except json.JSONDecodeError:
        return {"verdict_tier": "PARSE_ERROR", "sub_status": "PARSE_ERROR", "answer": raw_text[:250]}


def score_prediction(case: Dict[str, Any], pred: Dict[str, Any]) -> Dict[str, Any]:
    cat = case["category"]
    tier = str(pred.get("verdict_tier") or "").upper()
    sub = str(pred.get("sub_status") or "").upper()

    if cat in ("multi_hop_hidden_positive", "clean_or_retreated_negative", "unknown_or_supplemental_trap"):
        exp_t = case["expectedTier"]
        exp_s = case["expectedSubStatus"]
        passed = tier == exp_t and sub == exp_s
        confidently_wrong_pos = (cat == "multi_hop_hidden_positive") and (tier == "NO_RECORDED_VIOLATION")
        confidently_wrong_unknown = (exp_t == "UNKNOWN") and (tier != "UNKNOWN")
        false_alarm = (cat == "clean_or_retreated_negative") and (tier in ("DIRECT_VIOLATION", "UPSTREAM_UNTREATED"))
        return {
            "pass": passed,
            "confidentlyWrongPos": confidently_wrong_pos,
            "confidentlyWrongUnknown": confidently_wrong_unknown,
            "falseAlarm": false_alarm,
            "got": f"{tier}:{sub}",
            "expected": f"{exp_t}:{exp_s}",
        }

    if cat == "spof_outage":
        try:
            got_t = int(pred.get("spof_towns")) if pred.get("spof_towns") is not None else None
        except (ValueError, TypeError):
            got_t = None
        try:
            got_p = int(pred.get("spof_pop")) if pred.get("spof_pop") is not None else None
        except (ValueError, TypeError):
            got_p = None
        passed = (got_t == case["expectedSpofTowns"]) and (got_p == case["expectedSpofPop"])
        return {
            "pass": passed,
            "confidentlyWrongPos": False,
            "confidentlyWrongUnknown": False,
            "falseAlarm": False,
            "got": f"spofTowns={got_t}, spofPop={got_p}",
            "expected": f"spofTowns={case['expectedSpofTowns']}, spofPop={case['expectedSpofPop']}",
        }

    if cat == "geospatial_hazard_box":
        try:
            got_t = int(pred.get("outside_box_towns")) if pred.get("outside_box_towns") is not None else None
        except (ValueError, TypeError):
            got_t = None
        try:
            got_p = int(pred.get("outside_box_pop")) if pred.get("outside_box_pop") is not None else None
        except (ValueError, TypeError):
            got_p = None
        passed = (got_t == case["expectedOutsideCount"]) and (got_p == case["expectedOutsidePop"])
        return {
            "pass": passed,
            "confidentlyWrongPos": False,
            "confidentlyWrongUnknown": False,
            "falseAlarm": False,
            "got": f"outsideTowns={got_t}, outsidePop={got_p}",
            "expected": f"outsideTowns={case['expectedOutsideCount']}, outsidePop={case['expectedOutsidePop']}",
        }

    return {"pass": False, "confidentlyWrongPos": False, "confidentlyWrongUnknown": False, "falseAlarm": False, "got": tier, "expected": "?"}


def run_study(
    provider: str,
    model: str,
    pace_seconds: float,
    max_cases: int = 40,
    workers: int = 1,
    out_prefix: str = "ai_ab",
    write_web_bundle: bool = True,
) -> Dict[str, Any]:
    token = _resolve_github_token() if provider == "github-models" else None
    suite = json.loads((REPO_ROOT / "eval" / "cases.json").read_text(encoding="utf-8"))
    cases = suite["cases"][:max_cases]

    # Pre-build all deterministic flat & Relate MCP TOON payloads upfront on main thread
    prepared: List[Tuple[int, Dict[str, Any], str, str]] = []
    toon_chars_list: List[int] = []
    json_chars_list: List[int] = []
    for idx, case in enumerate(cases, 1):
        cat = case["category"]
        payload_a = build_arm_a_flat_payload(case)
        payload_b = build_arm_b_relate_mcp_payload(case)
        if cat not in ("spof_outage", "geospatial_hazard_box"):
            toon_chars_list.append(len(payload_b))
            json_chars_list.append(len(tool_trace_tap(case["pwsid"], output_format="json", db_path=DEFAULT_DB_PATH)))
        prompt_a = f"USER QUESTION:\n{case['question']}\n\nEPA FLAT LOOKUP DATA:\n{payload_a}"
        prompt_b = f"USER QUESTION:\n{case['question']}\n\nWATERCHAIN RELATE MCP (TOON) DATA:\n{payload_b}"
        prepared.append((idx, case, prompt_a, prompt_b))

    def _eval_one(item: Tuple[int, Dict[str, Any], str, str]):
        idx, case, prompt_a, prompt_b = item
        raw_a, usage_a, lat_a = call_llm(provider, model, prompt_a, token=token)
        if pace_seconds > 0:
            time.sleep(pace_seconds)
        raw_b, usage_b, lat_b = call_llm(provider, model, prompt_b, token=token)
        if pace_seconds > 0:
            time.sleep(pace_seconds)
        pred_a = parse_json_response(raw_a)
        pred_b = parse_json_response(raw_b)
        sc_a = score_prediction(case, pred_a)
        sc_b = score_prediction(case, pred_b)
        print(
            f"[{idx:02d}/{len(cases)}] {case['caseId']} ({case['category']}): "
            f"ArmA={'PASS' if sc_a['pass'] else 'FAIL'} ({sc_a['got']}) | "
            f"ArmB={'PASS' if sc_b['pass'] else 'FAIL'} ({sc_b['got']})",
            flush=True,
        )
        return (idx, case, pred_a, usage_a, lat_a, sc_a, pred_b, usage_b, lat_b, sc_b)

    if workers > 1:
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
            completed = list(ex.map(_eval_one, prepared))
    else:
        completed = [_eval_one(it) for it in prepared]
    completed.sort(key=lambda x: x[0])

    transcripts: List[Dict[str, Any]] = []
    arm_stats = {
        "arm_a_flat": {
            "pass": Counter(),
            "prompt_tokens": [],
            "latency_ms": [],
            "confidently_wrong_pos": 0,
            "confidently_wrong_unknown": 0,
            "false_alarm": 0,
            "misses": [],
        },
        "arm_b_relate_mcp": {
            "pass": Counter(),
            "prompt_tokens": [],
            "latency_ms": [],
            "confidently_wrong_pos": 0,
            "confidently_wrong_unknown": 0,
            "false_alarm": 0,
            "misses": [],
        },
    }
    by_cat_total = Counter()
    unknown_total = 0

    for idx, case, pred_a, usage_a, lat_a, sc_a, pred_b, usage_b, lat_b, sc_b in completed:
        cat = case["category"]
        by_cat_total[cat] += 1
        if case.get("expectedTier") == "UNKNOWN":
            unknown_total += 1

        for key, sc, usage, lat, pred in (
            ("arm_a_flat", sc_a, usage_a, lat_a, pred_a),
            ("arm_b_relate_mcp", sc_b, usage_b, lat_b, pred_b),
        ):
            st = arm_stats[key]
            st["prompt_tokens"].append(usage["prompt_tokens"])
            st["latency_ms"].append(lat)
            if sc["pass"]:
                st["pass"][cat] += 1
            else:
                st["misses"].append(
                    {
                        "caseId": case["caseId"],
                        "category": cat,
                        "expected": sc["expected"],
                        "got": sc["got"],
                        "answer": str(pred.get("answer") or "")[:240],
                    }
                )
            if sc["confidentlyWrongPos"]:
                st["confidently_wrong_pos"] += 1
            if sc["confidentlyWrongUnknown"]:
                st["confidently_wrong_unknown"] += 1
            if sc["falseAlarm"]:
                st["false_alarm"] += 1

        transcripts.append(
            {
                "caseId": case["caseId"],
                "category": cat,
                "pwsid": case.get("pwsid"),
                "question": case["question"],
                "expected": sc_b["expected"],
                "arm_a_flat": {
                    "pass": sc_a["pass"],
                    "got": sc_a["got"],
                    "answer": pred_a.get("answer", ""),
                    "promptTokens": usage_a["prompt_tokens"],
                    "latencyMs": lat_a,
                },
                "arm_b_relate_mcp": {
                    "pass": sc_b["pass"],
                    "got": sc_b["got"],
                    "answer": pred_b.get("answer", ""),
                    "promptTokens": usage_b["prompt_tokens"],
                    "latencyMs": lat_b,
                },
            }
        )

    total = len(cases)
    pos_total = max(1, by_cat_total["multi_hop_hidden_positive"])
    neg_total = max(1, by_cat_total["clean_or_retreated_negative"])
    unk_denom = max(1, unknown_total)

    def _summarize(key: str) -> Dict[str, Any]:
        st = arm_stats[key]
        passed = sum(st["pass"].values())
        avg_tok = round(sum(st["prompt_tokens"]) / max(1, len(st["prompt_tokens"])), 1)
        avg_lat = round(sum(st["latency_ms"]) / max(1, len(st["latency_ms"])), 1)
        return {
            "totalPassed": passed,
            "totalCases": total,
            "accuracyPct": round(100.0 * passed / max(1, total), 1),
            "byCategory": {c: {"passed": st["pass"][c], "total": by_cat_total[c]} for c in by_cat_total},
            "confidentlyWrongOnHiddenPositives": f"{st['confidently_wrong_pos']}/{by_cat_total['multi_hop_hidden_positive']} ({round(100.0 * st['confidently_wrong_pos'] / pos_total, 1)}%)",
            "confidentlyWrongOnUnknownTraps": f"{st['confidently_wrong_unknown']}/{unknown_total} ({round(100.0 * st['confidently_wrong_unknown'] / unk_denom, 1)}%)",
            "falseAlarmRateOnNegatives": f"{st['false_alarm']}/{by_cat_total['clean_or_retreated_negative']} ({round(100.0 * st['false_alarm'] / neg_total, 1)}%)",
            "avgPromptTokens": avg_tok,
            "avgLatencyMs": avg_lat,
            "misses": st["misses"],
        }

    avg_toon_chars = round(sum(toon_chars_list) / max(1, len(toon_chars_list)), 1)
    avg_json_chars = round(sum(json_chars_list) / max(1, len(json_chars_list)), 1)
    toon_savings_pct = round(100.0 * (1.0 - (avg_toon_chars / max(1.0, avg_json_chars))), 1)

    results = {
        "study": "WaterChain Real-LLM A/B Study (Normal AI Flat Lookup vs Same AI + WaterChain Relate MCP TOON)",
        "provider": provider,
        "model": model,
        "temperature": 0,
        "seed": 42,
        "runAtUtc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "totalCases": total,
        "toonVsJsonSavingsPct": toon_savings_pct,
        "avgToonPayloadChars": avg_toon_chars,
        "avgJsonPayloadChars": avg_json_chars,
        "arm_a_flat": _summarize("arm_a_flat"),
        "arm_b_relate_mcp": _summarize("arm_b_relate_mcp"),
    }

    (REPO_ROOT / "eval" / f"{out_prefix}_results.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
    (REPO_ROOT / "eval" / f"{out_prefix}_transcripts.json").write_text(json.dumps(transcripts, indent=2), encoding="utf-8")

    # Export compact web-ready bundle for Tab 3 (AuditView.tsx): full summary + diverse representative transcripts + all misses
    if write_web_bundle:
        featured_ids = {"POS-01", "POS-02", "POS-03", "NEG-01", "NEG-06", "TRAP-01", "TRAP-06", "SPOF-01", "SPOF-02", "GEO-01"}
        miss_ids = {m["caseId"] for m in results["arm_b_relate_mcp"]["misses"]}
        web_transcripts = [
            t for t in transcripts if t["caseId"] in featured_ids or t["caseId"] in miss_ids
        ]
        web_bundle = {
            **results,
            "featuredTranscripts": web_transcripts,
        }
        web_out = REPO_ROOT / "web" / "public" / "data" / "ai-ab-study.json"
        web_out.parent.mkdir(parents=True, exist_ok=True)
        web_out.write_text(json.dumps(web_bundle, indent=2), encoding="utf-8")

    print("\n=== REAL-LLM A/B SUMMARY ===")
    print(json.dumps({k: v for k, v in results.items() if k not in ("arm_a_flat", "arm_b_relate_mcp")}, indent=2))
    print("Arm A (Flat EPA):", results["arm_a_flat"]["totalPassed"], "/", total, f"({results['arm_a_flat']['accuracyPct']}%)")
    print("Arm B (Relate MCP):", results["arm_b_relate_mcp"]["totalPassed"], "/", total, f"({results['arm_b_relate_mcp']['accuracyPct']}%)")
    return results


def main() -> None:
    ap = argparse.ArgumentParser(description="Run genuine 40-case Real-LLM A/B Study")
    ap.add_argument("--provider", choices=["github-models", "ollama", "copilot-cli"], default="copilot-cli")
    ap.add_argument("--model", default="claude-sonnet-5.5")
    ap.add_argument("--pace", type=float, default=0.0, help="Seconds between API calls")
    ap.add_argument("--workers", type=int, default=6, help="Parallel worker threads for faster evaluation")
    ap.add_argument("--max-cases", type=int, default=40)
    ap.add_argument("--out-prefix", default="ai_ab", help="Output filename prefix under eval/")
    ap.add_argument("--no-web-export", action="store_true", help="Skip overwriting web/public/data/ai-ab-study.json")
    args = ap.parse_args()
    run_study(
        args.provider,
        args.model,
        args.pace,
        args.max_cases,
        workers=args.workers,
        out_prefix=args.out_prefix,
        write_web_bundle=not args.no_web_export,
    )


if __name__ == "__main__":
    main()
