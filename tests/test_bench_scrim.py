"""Offline tests for scripts/bench_scrim.py (live runs need docker + network)."""

import importlib.util
import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
CORPUS = ROOT / "tests/fixtures/scrim_bench_cases.json"


def _load_module():
    spec = importlib.util.spec_from_file_location("bench_scrim", ROOT / "scripts/bench_scrim.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_corpus_fixture_is_valid():
    data = json.loads(CORPUS.read_text(encoding="utf-8"))
    assert data["cases"], "corpus must not be empty"
    for case in data["cases"]:
        assert case["url"].startswith("https://"), case["url"]
        assert case["category"] in {"js_heavy", "static_control"}, case["url"]
        assert case.get("note"), case["url"]


def test_summarize_counts_acceptable_and_latency():
    bench = _load_module()
    results = [
        {
            "category": "js_heavy",
            "providers": {
                "scrim": {
                    "status": "ok",
                    "acceptable": True,
                    "quality_score": 0.9,
                    "latency_s": 2.0,
                }
            },
        },
        {
            "category": "static_control",
            "providers": {
                "scrim": {
                    "status": "ok",
                    "acceptable": False,
                    "quality_score": 0.4,
                    "latency_s": 4.0,
                }
            },
        },
        {"category": "static_control", "providers": {"scrim": {"status": "empty"}}},
    ]
    summary = bench.summarize(results)
    scrim = summary["scrim"]
    assert scrim["resolved"] == 2
    assert scrim["acceptable"] == 1
    assert scrim["acceptable_rate"] == 0.333
    assert scrim["mean_quality_score"] == 0.65
    assert scrim["mean_latency_s"] == 3.0
    assert scrim["by_category"]["js_heavy"] == {"ok": 1, "acceptable": 1, "total": 1}
    assert scrim["by_category"]["static_control"] == {"ok": 1, "acceptable": 0, "total": 2}


def test_run_provider_records_errors_and_empty():
    bench = _load_module()

    def boom(url, max_chars):
        raise RuntimeError("sandbox exploded")

    original = bench.PROVIDERS["scrim"]
    bench.PROVIDERS["scrim"] = boom
    try:
        record, _ = bench.run_provider("scrim", "https://example.com", "q")
    finally:
        bench.PROVIDERS["scrim"] = original
    assert record["status"] == "error"
    assert "sandbox exploded" in record["error"]


def test_compact_metadata_drops_page_content():
    bench = _load_module()
    compact = bench._compact_metadata({"model": "m", "tokens_out": 5, "elapsed_ms": 9})
    assert compact == {"model": "m", "tokens_out": 5, "elapsed_ms": 9}
    assert bench._compact_metadata({"content": "secret"}) is None


@pytest.mark.parametrize("provider", ["scrim", "mistral_browser", "visual_clip"])
def test_provider_registry_covers_providers(provider):
    bench = _load_module()
    assert provider in bench.PROVIDERS
