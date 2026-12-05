"""Regression tests for typed no-result outcomes in routing memory."""

from scripts.routing_memory import RoutingMemory
from scripts.routing_outcomes import NO_RESULT_OUTCOMES, normalize_stats


def test_all_provider_no_result_kinds_are_known_outcomes():
    assert "no_result:auth" in NO_RESULT_OUTCOMES
    assert "no_result:transient" in NO_RESULT_OUTCOMES


def test_routing_memory_preserves_typed_no_result_outcome():
    memory = RoutingMemory()
    memory.record(
        "example.com",
        "jina",
        False,
        125,
        0.0,
        outcome="no_result:auth",
    )

    outcomes = memory.domain_stats["example.com"]["jina"]["outcomes"]
    assert outcomes["no_result:auth"] == 1
    assert outcomes["unknown"] == 0
    assert memory.domain_stats["example.com"]["jina"]["failure"] == 0


def test_normalize_stats_keeps_typed_no_result_outcomes():
    stats = normalize_stats(
        {
            "outcomes": {
                "no_result:transient": 2,
                "no_result:thin_content": 1,
            }
        }
    )

    assert stats["outcomes"]["no_result:transient"] == 2
    assert stats["outcomes"]["no_result:thin_content"] == 1
