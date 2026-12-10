#!/usr/bin/env python3
"""Live benchmark for the sandboxed Scrim JS-rendering provider (issue #718).

Runs the ADR-019 benchmark gate: Scrim versus ``mistral_browser`` and
``visual_clip`` over the fixed corpus in
``tests/fixtures/scrim_bench_cases.json``, comparing success (the shared
``score_content`` acceptability gate), latency, and cost. Scrim runs through
``scripts.sandbox.runner`` — the same path the provider uses; no independent
browser invocation exists.

The corpus cache is redirected to a temporary directory so every run measures
fresh fetches. Raw results are written as JSON for committing next to this
script's summary in ``agents-docs/SCRIM_EVALUATION.md``.

Requires: docker (for scrim), MISTRAL_API_KEY (mistral_browser), and the
optional visual-resolver dependencies (visual_clip). A provider that cannot
run records ``skipped`` reasons instead of failing the benchmark.
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

DEFAULT_CORPUS = ROOT / "tests/fixtures/scrim_bench_cases.json"
DEFAULT_OUTPUT = ROOT / "docs/benchmarks/scrim_bench_results.json"

MIN_CHARS_FOR_SCORING = 500  # mirrors scripts.constants.MIN_CHARS


def _install_benchmark_env() -> None:
    """Fresh-cache, scrim-enabled environment; must run before scripts.* imports."""
    import os

    os.environ.setdefault("DO_WDR_SCRIM_ENABLED", "1")
    # Fresh fetches: point the disk cache at a throwaway directory.
    os.environ["WEB_RESOLVER_CACHE_DIR"] = tempfile.mkdtemp(prefix="wdr-bench-cache-")


_install_benchmark_env()

from scripts.constants import MAX_CHARS  # noqa: E402
from scripts.providers.mistral import resolve_with_mistral_browser  # noqa: E402
from scripts.providers.scrim import resolve_with_scrim, scrim_enabled  # noqa: E402
from scripts.providers.visual_clip import resolve_with_visual_clip  # noqa: E402
from scripts.quality import score_content  # noqa: E402

PROVIDERS: dict[str, Any] = {
    "scrim": resolve_with_scrim,
    "mistral_browser": resolve_with_mistral_browser,
    "visual_clip": resolve_with_visual_clip,
}


def provider_availability() -> dict[str, str | None]:
    """Why a provider cannot run in this environment, if it cannot."""
    reasons: dict[str, str | None] = {}
    reasons["scrim"] = None if scrim_enabled() else "DO_WDR_SCRIM_ENABLED not set"
    import shutil

    if reasons["scrim"] is None and shutil.which("docker") is None:
        reasons["scrim"] = "docker CLI unavailable"
    import os

    reasons["mistral_browser"] = None if os.getenv("MISTRAL_API_KEY") else "MISTRAL_API_KEY not set"
    try:
        from scripts.providers.visual_clip import get_visual_resolver

        if not get_visual_resolver().is_available():
            reasons["visual_clip"] = "visual resolver dependencies missing"
    except ImportError:
        reasons["visual_clip"] = "visual resolver import failed"
    return reasons


def run_provider(name: str, url: str, query: str) -> tuple[dict[str, Any], float]:
    """Resolve one URL with one provider; return (record, wall_seconds)."""
    started = time.monotonic()
    try:
        if name == "visual_clip":
            result = PROVIDERS[name](url, MAX_CHARS, query)
        else:
            result = PROVIDERS[name](url, MAX_CHARS)
    except Exception as e:  # a live provider failing must not kill the benchmark
        return {
            "status": "error",
            "error": f"{type(e).__name__}: {e}",
            "content_chars": 0,
            "quality_score": None,
            "acceptable": False,
        }, time.monotonic() - started
    elapsed = time.monotonic() - started
    if result is None:
        return {
            "status": "empty",
            "content_chars": 0,
            "quality_score": None,
            "acceptable": False,
        }, elapsed
    content = result.content or ""
    quality = score_content(content)
    return {
        "status": "ok",
        "content_chars": len(content),
        "quality_score": round(quality.score, 4),
        "acceptable": bool(quality.acceptable),
        "metadata": _compact_metadata(result.metadata),
    }, elapsed


def _compact_metadata(metadata: dict[str, Any] | None) -> dict[str, Any] | None:
    """Cost-relevant metadata only: usage/tokens/model, never page content."""
    if not isinstance(metadata, dict):
        return None
    keys = ("model", "tokens_in", "tokens_out", "usage", "elapsed_ms", "renderer")
    return {k: metadata[k] for k in keys if k in metadata} or None


def run_corpus(corpus: dict[str, Any], providers: list[str]) -> dict[str, Any]:
    availability = provider_availability()
    active = [p for p in providers if not availability.get(p)]
    results: list[dict[str, Any]] = []
    for case in corpus["cases"]:
        url = case["url"]
        query = f"Extract the main documentation content of this page about {url}."
        row: dict[str, Any] = {"url": url, "category": case["category"], "providers": {}}
        for name in active:
            record, elapsed = run_provider(name, url, query)
            record["latency_s"] = round(elapsed, 3)
            row["providers"][name] = record
        for name in providers:
            if availability.get(name):
                row["providers"][name] = {
                    "status": "skipped",
                    "reason": availability[name],
                }
        results.append(row)
        summary = " ".join(
            f"{n}={row['providers'][n]['status']}"
            + (
                f"/{row['providers'][n]['quality_score']}"
                if row["providers"][n].get("quality_score") is not None
                else ""
            )
            for n in providers
        )
        print(f"  {url} -> {summary}", flush=True)
    return {"corpus": corpus.get("description", ""), "results": results}


def summarize(results: list[dict[str, Any]]) -> dict[str, Any]:
    per_provider: dict[str, dict[str, Any]] = {}
    for name in PROVIDERS:
        rows = [r["providers"].get(name, {}) for r in results]
        ok = [r for r in rows if r.get("status") == "ok"]
        acceptable = [r for r in ok if r.get("acceptable")]
        latencies = [r["latency_s"] for r in ok]
        scores = [r["quality_score"] for r in ok if r["quality_score"] is not None]
        by_category = {
            cat: {
                "ok": sum(
                    1
                    for r in results
                    if r["category"] == cat and r["providers"].get(name, {}).get("status") == "ok"
                ),
                "acceptable": sum(
                    1
                    for r in results
                    if r["category"] == cat
                    and r["providers"].get(name, {}).get("acceptable") is True
                ),
                "total": sum(1 for r in results if r["category"] == cat),
            }
            for cat in sorted({r["category"] for r in results})
        }
        per_provider[name] = {
            "resolved": len(ok),
            "acceptable": len(acceptable),
            "acceptable_rate": round(len(acceptable) / len(results), 3) if results else 0.0,
            "mean_quality_score": round(statistics.mean(scores), 4) if scores else None,
            "mean_latency_s": round(statistics.mean(latencies), 3) if latencies else None,
            "p95_latency_s": (
                round(sorted(latencies)[int(0.95 * (len(latencies) - 1))], 3) if latencies else None
            ),
            "by_category": by_category,
        }
    return per_provider


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--corpus", type=Path, default=DEFAULT_CORPUS)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument(
        "--providers",
        default="scrim,mistral_browser,visual_clip",
        help="Comma-separated subset of: " + ",".join(PROVIDERS),
    )
    args = parser.parse_args()

    corpus = json.loads(args.corpus.read_text(encoding="utf-8"))
    providers = [p.strip() for p in args.providers.split(",") if p.strip()]
    unknown = [p for p in providers if p not in PROVIDERS]
    if unknown:
        parser.error(f"unknown providers: {', '.join(unknown)}")

    print(f"Benchmarking {providers} over {len(corpus['cases'])} URLs...", flush=True)
    started = time.monotonic()
    run = run_corpus(corpus, providers)
    report = {
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "wall_clock_s": round(time.monotonic() - started, 1),
        "providers": providers,
        "summary": summarize(run["results"]),
        **run,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print("\nSummary (acceptable / total):", flush=True)
    for name, stats in report["summary"].items():
        print(
            f"  {name}: {stats['acceptable']}/{len(run['results'])} "
            f"(mean score {stats['mean_quality_score']}, "
            f"mean latency {stats['mean_latency_s']}s)"
        )
    print(f"\nRaw results: {args.output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
