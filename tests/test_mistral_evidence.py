"""Retrieval evidence tests for the Mistral adapters (no live API keys)."""

import asyncio
import hashlib
import sys
from types import ModuleType, SimpleNamespace

import pytest

from scripts.providers import mistral as mistral_module
from scripts.providers.mistral import (
    collect_conversation_evidence,
    resolve_with_mistral_browser,
    resolve_with_mistral_browser_async,
    resolve_with_mistral_websearch,
    resolve_with_mistral_websearch_async,
)
from scripts.utils.cache import _cache_key


class FakeAgents:
    def __init__(self, state):
        self.state = state

    def create(self, **kwargs):
        self.state["created_agents"].append(kwargs)
        return SimpleNamespace(id="agent-1")

    def delete(self, agent_id):
        self.state["deleted_agents"].append(agent_id)


class FakeConversations:
    def __init__(self, state):
        self.state = state

    def start(self, **kwargs):
        self.state["conversations"].append(kwargs)
        return SimpleNamespace(outputs=self.state["outputs"])


@pytest.fixture
def fake_mistral(monkeypatch):
    state = {
        "outputs": [],
        "created_agents": [],
        "deleted_agents": [],
        "conversations": [],
        "saved": [],
    }

    class FakeMistral:
        def __init__(self, api_key):
            self.api_key = api_key
            self.beta = SimpleNamespace(
                agents=FakeAgents(state),
                conversations=FakeConversations(state),
            )

    mistral_pkg = ModuleType("mistralai")
    mistral_client = ModuleType("mistralai.client")
    mistral_client.Mistral = FakeMistral
    monkeypatch.setitem(sys.modules, "mistralai", mistral_pkg)
    monkeypatch.setitem(sys.modules, "mistralai.client", mistral_client)

    monkeypatch.setenv("MISTRAL_API_KEY", "test_key")
    monkeypatch.setattr(mistral_module, "_get_from_cache", lambda *a, **k: None)
    monkeypatch.setattr(
        mistral_module,
        "_save_to_cache",
        lambda input_str, source, result, ttl=None: state["saved"].append(
            (input_str, source, result)
        ),
    )
    monkeypatch.setattr("scripts.providers._is_rate_limited", lambda *a, **k: False)
    monkeypatch.setattr("scripts.providers._set_rate_limit", lambda *a, **k: None)
    return state


NO_EVIDENCE_OUTPUTS = [
    {
        "type": "message.output",
        "content": [
            {
                "type": "text",
                "text": (
                    "Plausible generated answer with no retrieved context. "
                    "See [Docs](https://docs.example.org/guide). " + "x" * 80
                ),
            }
        ],
    }
]

SEARCH_FIXTURE_OUTPUTS = [
    {"type": "tool.execution", "name": "web_search"},
    {
        "type": "message.output",
        "content": [
            {"type": "text", "text": "Grounded answer about the documentation guide."},
            {
                "type": "tool_reference",
                "tool": "web_search",
                "title": "Example Docs",
                "url": "https://docs.example.org/guide",
            },
        ],
    },
]

PAGE_FIXTURE_OUTPUTS = [
    {"type": "tool.execution", "name": "web_search"},
    {
        "type": "message.output",
        "content": [
            {"type": "text", "text": "Extracted page content from the requested URL."},
            {
                "type": "tool_reference",
                "tool": "web_search",
                "title": "Requested page",
                "url": "https://docs.example.org/guide/",
            },
        ],
    },
]


def test_generated_links_are_not_retrieval_evidence():
    evidence = collect_conversation_evidence(NO_EVIDENCE_OUTPUTS)
    assert evidence["text"]
    assert evidence["references"] == []
    assert evidence["search_executed"] is False


def test_search_completion_without_evidence_is_rejected_and_not_cached(fake_mistral):
    fake_mistral["outputs"] = NO_EVIDENCE_OUTPUTS

    result = resolve_with_mistral_websearch("test query")

    assert result is None
    assert fake_mistral["saved"] == []
    assert fake_mistral["created_agents"][0]["tools"] == [{"type": "web_search"}]
    assert fake_mistral["deleted_agents"] == ["agent-1"]


def test_search_with_source_metadata_preserves_attribution(fake_mistral):
    fake_mistral["outputs"] = SEARCH_FIXTURE_OUTPUTS

    result = resolve_with_mistral_websearch("test query")

    assert result is not None
    assert "Grounded answer about the documentation guide." in result.content
    assert "[Example Docs](https://docs.example.org/guide)" in result.content
    assert result.validated_links == ["https://docs.example.org/guide"]
    assert result.metadata["references"][0]["title"] == "Example Docs"
    assert len(fake_mistral["saved"]) == 1


def test_browser_rejects_evidence_for_an_unrelated_page(fake_mistral):
    fake_mistral["outputs"] = SEARCH_FIXTURE_OUTPUTS

    result = resolve_with_mistral_browser("https://docs.example.org/other")

    assert result is None
    assert fake_mistral["saved"] == []


def test_browser_accepts_matching_page_evidence(fake_mistral):
    fake_mistral["outputs"] = PAGE_FIXTURE_OUTPUTS

    result = resolve_with_mistral_browser("https://docs.example.org/guide")

    assert result is not None
    assert "Extracted page content from the requested URL." in result.content
    assert result.url == "https://docs.example.org/guide"
    assert result.validated_links == ["https://docs.example.org/guide/"]
    assert len(fake_mistral["saved"]) == 1


def test_async_search_rejects_completion_without_evidence(fake_mistral):
    fake_mistral["outputs"] = NO_EVIDENCE_OUTPUTS

    result = asyncio.run(resolve_with_mistral_websearch_async("async query"))

    assert result is None
    assert fake_mistral["saved"] == []


def test_async_browser_rejects_unrelated_page_evidence(fake_mistral):
    fake_mistral["outputs"] = SEARCH_FIXTURE_OUTPUTS

    result = asyncio.run(resolve_with_mistral_browser_async("https://docs.example.org/other"))

    assert result is None
    assert fake_mistral["saved"] == []


def test_mistral_cache_keys_are_versioned():
    from scripts.utils.urls import normalize_query

    legacy = hashlib.sha256(
        f"mistral_websearch:{normalize_query('test query')}".encode()
    ).hexdigest()
    current = _cache_key("test query", "mistral_websearch")
    assert current != legacy

    other_source = hashlib.sha256(f"exa:{normalize_query('test query')}".encode()).hexdigest()
    assert _cache_key("test query", "exa") == other_source


def test_non_search_tool_references_are_rejected(fake_mistral):
    fake_mistral["outputs"] = [
        {"type": "tool.execution", "name": "web_search"},
        {
            "type": "message.output",
            "content": [
                {"type": "text", "text": "Answer text."},
                {
                    "type": "tool_reference",
                    "tool": "document_library",
                    "title": "Doc",
                    "url": "https://docs.example.org/guide",
                },
            ],
        },
    ]

    result = resolve_with_mistral_websearch("non search ref query")

    assert result is None
    assert fake_mistral["saved"] == []


def test_missing_api_key_skips_candidate(monkeypatch):
    monkeypatch.delenv("MISTRAL_API_KEY", raising=False)
    monkeypatch.setattr(mistral_module, "_get_from_cache", lambda *a, **k: None)
    assert resolve_with_mistral_websearch("no key query") is None
    assert resolve_with_mistral_browser("https://docs.example.org/guide") is None
