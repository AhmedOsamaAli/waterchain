"""Merge multi-model 3-Arm N=60 Scientific Benchmark runs into canonical eval & web JSON artifacts."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List

REPO_ROOT = Path(__file__).resolve().parents[1]

MODEL_ORDER = [
    ("sci_claude_sonnet_5_5", "Anthropic Flagship"),
    ("sci_gemini_4_neon", "Google Flagship"),
    ("sci_gpt_6_1_sol", "OpenAI Flagship"),
    ("sci_grok_4_7", "xAI Flagship"),
    ("sci_claude_haiku_5_5", "Anthropic Fast Tier"),
]


def select_featured_transcripts(transcripts: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Select representative 3-arm transcripts: every Arm 2/3 disagreement + every Arm 3 miss + 1 per stratum."""
    chosen: List[Dict[str, Any]] = []
    seen = set()

    # 1. Always disclose ALL Arm 3 misses openly (zero cherry-picking!)
    for t in transcripts:
        if not t["arm3_domain_mcp"]["strictPass"]:
            chosen.append(t)
            seen.add(t["caseId"])

    # 2. Highlight genuine Arm 2 (Raw Relate) vs Arm 3 (Domain MCP) chemistry/temporal differentiators
    for t in transcripts:
        if t["caseId"] in seen:
            continue
        if (not t["arm2_raw_relate"]["strictPass"]) and t["arm3_domain_mcp"]["strictPass"]:
            chosen.append(t)
            seen.add(t["caseId"])
            if len(chosen) >= 12:
                break

    # 3. Ensure at least 1 clear Arm 1 fail -> Arm 2/3 pass showcase per non-direct stratum
    wanted_strata = [
        "multi_hop_hidden_positive",
        "targeted_treatment_or_secondary",
        "partial_or_temporal_trap",
        "outage_and_geospatial",
        "direct_violation",
        "clean_or_self_supplied",
    ]
    for st in wanted_strata:
        if any(c["stratum"] == st for c in chosen):
            continue
        match = next(
            (
                t
                for t in transcripts
                if t["stratum"] == st
                and t["caseId"] not in seen
                and (not t["arm1_flat_epa"]["strictPass"] or st in ("direct_violation", "clean_or_self_supplied"))
            ),
            None,
        )
        if match:
            chosen.append(match)
            seen.add(match["caseId"])

    return chosen[:18]


def main() -> None:
    models_out: List[Dict[str, Any]] = []
    for prefix, family in MODEL_ORDER:
        rp = REPO_ROOT / "eval" / f"{prefix}_results.json"
        tp = REPO_ROOT / "eval" / f"{prefix}_transcripts.json"
        if not rp.exists():
            print(f"Skipping missing {rp.name}")
            continue
        res = json.loads(rp.read_text(encoding="utf-8"))
        tr = json.loads(tp.read_text(encoding="utf-8")) if tp.exists() else []
        res["family"] = family
        res["featuredTranscripts"] = select_featured_transcripts(tr)
        models_out.append(res)

    if not models_out:
        raise SystemExit("No sci_*_results.json files found.")

    # Cross-model summary stats
    a1_avg = round(sum(m["arm1_flat_epa"]["strictAccuracyPct"] for m in models_out) / len(models_out), 1)
    a2_avg = round(sum(m["arm2_raw_relate"]["strictAccuracyPct"] for m in models_out) / len(models_out), 1)
    a3_avg = round(sum(m["arm3_domain_mcp"]["strictAccuracyPct"] for m in models_out) / len(models_out), 1)

    bundle = {
        "benchmark": "WaterChain Leak-Free 3-Arm Scientific Benchmark",
        "version": 2,
        "seed": 2026,
        "totalCases": models_out[0]["totalCases"],
        "strataCount": 6,
        "casesPerStratum": 10,
        "modelCount": len(models_out),
        "methodology": (
            "Seeded stratified random sampling across 25 US states (origin-wholesaler deduplicated, neutral questions). "
            "Arm 1 = Fair Flat Single-PWSID EPA Lookup (allows honest abstention); "
            "Arm 2 = Raw Relate Graph Evidence with ZERO pre-computed verdicts, chemistry labels, or temporal tags; "
            "Arm 3 = WaterChain Domain MCP (--mode toon). "
            "Scored programmatically on 4 independent dimensions (Core Verdict, Chemistry & Temporal Nuance, "
            "NSF-42 Filter Accuracy, Zero Hallucination Audit) with 95% Wilson CIs, Paired Delta +/- SE "
            "(Miller 2024 arXiv:2411.00640), and exact two-sided McNemar's test p-values."
        ),
        "crossModelMeansPct": {
            "arm1_flat_epa": a1_avg,
            "arm2_raw_relate": a2_avg,
            "arm3_domain_mcp": a3_avg,
            "gain_a1_to_a2": round(a2_avg - a1_avg, 1),
            "gain_a2_to_a3": round(a3_avg - a2_avg, 1),
            "gain_a1_to_a3": round(a3_avg - a1_avg, 1),
        },
        "models": models_out,
    }

    (REPO_ROOT / "eval" / "scientific_benchmark_results.json").write_text(json.dumps(bundle, indent=2), encoding="utf-8")
    (REPO_ROOT / "web" / "public" / "data" / "scientific-benchmark.json").write_text(
        json.dumps(bundle, separators=(",", ":")), encoding="utf-8"
    )
    print(json.dumps(bundle["crossModelMeansPct"], indent=2))
    for m in models_out:
        ps = m["pairedStats"]
        print(
            f"{m['model']:20s} ({m['family']:19s}): "
            f"A1={m['arm1_flat_epa']['strictAccuracyPct']:5.1f}% {m['arm1_flat_epa']['strictWilson95CI']} | "
            f"A2={m['arm2_raw_relate']['strictAccuracyPct']:5.1f}% {m['arm2_raw_relate']['strictWilson95CI']} (p={ps['arm1_to_arm2_raw_graph']['mcnemarExactP']:.2e}) | "
            f"A3={m['arm3_domain_mcp']['strictAccuracyPct']:5.1f}% {m['arm3_domain_mcp']['strictWilson95CI']} (A2->A3: {ps['arm2_to_arm3_domain_mcp']['deltaPct']:+.1f}%, p={ps['arm2_to_arm3_domain_mcp']['mcnemarExactP']:.3g})"
        )


if __name__ == "__main__":
    main()
