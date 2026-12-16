"""Tests for Plan 22 Wave C1 fallback query providers.

Covers Wikipedia (keyless), Brave and Mojeek (keyed) providers, plus their
registration in the query cascade, routing order, model types and cache TTLs.
"""

import importlib
from unittest.mock import patch

import httpx
import pytest
import respx

from scripts.models import ProviderType, ResolvedResult
from scripts.providers import _clear_rate_limits, _is_rate_limited
from scripts.providers.errors import ProviderErrorKind, clear_failures, peek_failure

BRAVE_URL = "https://api.search.brave.com/res/v1/web/search"
MOJEEK_URL = "https://api.mojeek.com/search"
WIKIPEDIA_URL = "https://en.wikipedia.org/w/api.php"

BRAVE_RESPONSE = {
    "web": {
        "results": [
            {
                "title": "Python asyncio",
                "url": "https://docs.python.org/3/library/asyncio.html",
                "description": "Asyncio documentation for Python. " * 5,
            },
            {
                "title": "Asyncio guide",
                "url": "https://example.com/asyncio",
                "description": "A practical asyncio guide. " * 5,
            },
        ]
    }
}

MOJEEK_RESPONSE = {
    "response": {
        "status": "OK",
        "results": [
            {
                "title": "Python asyncio",
                "url": "https://docs.python.org/3/library/asyncio.html",
                "desc": "Asyncio docs for Python. " * 5,
            },
            {
                "title": "Async guide",
                "url": "https://example.com/async",
                "desc": "Async guide text. " * 5,
            },
        ],
    }
}

WIKIPEDIA_RESPONSE = {
    "query": {
        "search": [
            {
                "title": "Asyncio",
                "snippet": '<span class="searchmatch">Asyncio</span> is a Python &amp; concurrency library.',
            },
            {
                "title": "Python (programming language)",
                "snippet": "Python is a <b>high-level</b> programming language.",
            },
        ]
    }
}


@pytest.fixture(autouse=True)
def _clean_provider_state(monkeypatch):
    clear_failures()
    _clear_rate_limits()
    monkeypatch.delenv("BRAVE_API_KEY", raising=False)
    monkeypatch.delenv("MOJEEK_API_KEY", raising=False)


class TestBraveProvider:
    @respx.mock
    def test_successful_search(self, monkeypatch):
        monkeypatch.setenv("BRAVE_API_KEY", "test-brave-key")
        route = respx.get(BRAVE_URL).mock(return_value=httpx.Response(200, json=BRAVE_RESPONSE))
        from scripts.providers.brave import resolve_with_brave

        result = resolve_with_brave("python asyncio")
        assert result is not None
        assert result.source == "brave"
        assert result.query == "python asyncio"
        assert "Python asyncio" in result.content
        assert "[https://docs.python.org/3/library/asyncio.html]" in result.content
        request = route.calls.last.request
        assert request.headers["X-Subscription-Token"] == "test-brave-key"
        assert request.url.params["q"] == "python asyncio"

    @respx.mock
    def test_content_truncation(self, monkeypatch):
        monkeypatch.setenv("BRAVE_API_KEY", "test-brave-key")
        respx.get(BRAVE_URL).mock(return_value=httpx.Response(200, json=BRAVE_RESPONSE))
        from scripts.providers.brave import resolve_with_brave

        result = resolve_with_brave("python asyncio", max_chars=50)
        assert result is not None
        assert len(result.content) <= 50

    def test_missing_key_records_no_key_failure(self):
        from scripts.providers.brave import resolve_with_brave

        assert resolve_with_brave("python asyncio") is None
        failure = peek_failure("brave")
        assert failure is not None
        assert failure.kind == ProviderErrorKind.NO_KEY

    @respx.mock
    def test_rate_limit_sets_cooldown(self, monkeypatch):
        monkeypatch.setenv("BRAVE_API_KEY", "test-brave-key")
        respx.get(BRAVE_URL).mock(return_value=httpx.Response(429, text="Rate limited"))
        from scripts.providers.brave import resolve_with_brave

        assert resolve_with_brave("python asyncio") is None
        assert _is_rate_limited("brave")
        assert peek_failure("brave").kind == ProviderErrorKind.RATE_LIMITED

    @respx.mock
    def test_auth_error(self, monkeypatch):
        monkeypatch.setenv("BRAVE_API_KEY", "bad-key")
        respx.get(BRAVE_URL).mock(return_value=httpx.Response(401, text="Unauthorized"))
        from scripts.providers.brave import resolve_with_brave

        assert resolve_with_brave("python asyncio") is None
        assert peek_failure("brave").kind == ProviderErrorKind.AUTH

    @respx.mock
    def test_server_error_records_transient(self, monkeypatch):
        monkeypatch.setenv("BRAVE_API_KEY", "test-brave-key")
        respx.get(BRAVE_URL).mock(return_value=httpx.Response(503, text="Unavailable"))
        from scripts.providers.brave import resolve_with_brave

        assert resolve_with_brave("python asyncio") is None
        assert peek_failure("brave").kind == ProviderErrorKind.TRANSIENT

    @respx.mock
    def test_timeout(self, monkeypatch):
        monkeypatch.setenv("BRAVE_API_KEY", "test-brave-key")
        respx.get(BRAVE_URL).mock(side_effect=httpx.ReadTimeout("timeout"))
        from scripts.providers.brave import resolve_with_brave

        assert resolve_with_brave("python asyncio") is None
        assert peek_failure("brave").kind == ProviderErrorKind.TRANSIENT

    @respx.mock
    def test_empty_results(self, monkeypatch):
        monkeypatch.setenv("BRAVE_API_KEY", "test-brave-key")
        respx.get(BRAVE_URL).mock(return_value=httpx.Response(200, json={"web": {"results": []}}))
        from scripts.providers.brave import resolve_with_brave

        assert resolve_with_brave("python asyncio") is None
        assert peek_failure("brave").kind == ProviderErrorKind.NOT_FOUND

    @respx.mock
    def test_malformed_json(self, monkeypatch):
        monkeypatch.setenv("BRAVE_API_KEY", "test-brave-key")
        respx.get(BRAVE_URL).mock(return_value=httpx.Response(200, text="not json"))
        from scripts.providers.brave import resolve_with_brave

        assert resolve_with_brave("python asyncio") is None


class TestMojeekProvider:
    @respx.mock
    def test_successful_search(self, monkeypatch):
        monkeypatch.setenv("MOJEEK_API_KEY", "test-mojeek-key")
        route = respx.get(MOJEEK_URL).mock(return_value=httpx.Response(200, json=MOJEEK_RESPONSE))
        from scripts.providers.mojeek import resolve_with_mojeek

        result = resolve_with_mojeek("python asyncio")
        assert result is not None
        assert result.source == "mojeek"
        assert result.query == "python asyncio"
        assert "Python asyncio" in result.content
        request = route.calls.last.request
        assert request.url.params["api_key"] == "test-mojeek-key"
        assert request.url.params["fmt"] == "json"

    @respx.mock
    def test_content_truncation(self, monkeypatch):
        monkeypatch.setenv("MOJEEK_API_KEY", "test-mojeek-key")
        respx.get(MOJEEK_URL).mock(return_value=httpx.Response(200, json=MOJEEK_RESPONSE))
        from scripts.providers.mojeek import resolve_with_mojeek

        result = resolve_with_mojeek("python asyncio", max_chars=50)
        assert result is not None
        assert len(result.content) <= 50

    def test_missing_key_records_no_key_failure(self):
        from scripts.providers.mojeek import resolve_with_mojeek

        assert resolve_with_mojeek("python asyncio") is None
        assert peek_failure("mojeek").kind == ProviderErrorKind.NO_KEY

    @respx.mock
    def test_rate_limit_sets_cooldown(self, monkeypatch):
        monkeypatch.setenv("MOJEEK_API_KEY", "test-mojeek-key")
        respx.get(MOJEEK_URL).mock(return_value=httpx.Response(429, text="Rate limited"))
        from scripts.providers.mojeek import resolve_with_mojeek

        assert resolve_with_mojeek("python asyncio") is None
        assert _is_rate_limited("mojeek")

    @respx.mock
    def test_api_error_status(self, monkeypatch):
        monkeypatch.setenv("MOJEEK_API_KEY", "test-mojeek-key")
        respx.get(MOJEEK_URL).mock(
            return_value=httpx.Response(
                200, json={"response": {"status": "ERROR: Daily Limit Reached"}}
            )
        )
        from scripts.providers.mojeek import resolve_with_mojeek

        assert resolve_with_mojeek("python asyncio") is None
        assert peek_failure("mojeek").kind == ProviderErrorKind.RATE_LIMITED

    @respx.mock
    def test_empty_results(self, monkeypatch):
        monkeypatch.setenv("MOJEEK_API_KEY", "test-mojeek-key")
        respx.get(MOJEEK_URL).mock(
            return_value=httpx.Response(200, json={"response": {"status": "OK", "results": []}})
        )
        from scripts.providers.mojeek import resolve_with_mojeek

        assert resolve_with_mojeek("python asyncio") is None
        assert peek_failure("mojeek").kind == ProviderErrorKind.NOT_FOUND

    @respx.mock
    def test_timeout(self, monkeypatch):
        monkeypatch.setenv("MOJEEK_API_KEY", "test-mojeek-key")
        respx.get(MOJEEK_URL).mock(side_effect=httpx.ReadTimeout("timeout"))
        from scripts.providers.mojeek import resolve_with_mojeek

        assert resolve_with_mojeek("python asyncio") is None


class TestWikipediaProvider:
    @respx.mock
    def test_successful_search_without_api_key(self):
        route = respx.get(WIKIPEDIA_URL).mock(
            return_value=httpx.Response(200, json=WIKIPEDIA_RESPONSE)
        )
        from scripts.providers.wikipedia import resolve_with_wikipedia

        result = resolve_with_wikipedia("python asyncio")
        assert result is not None
        assert result.source == "wikipedia"
        assert result.query == "python asyncio"
        assert "## Asyncio" in result.content
        assert "Asyncio is a Python & concurrency library." in result.content
        assert "https://en.wikipedia.org/wiki/Python_%28programming_language%29" in result.content
        request = route.calls.last.request
        assert request.url.params["action"] == "query"
        assert request.url.params["list"] == "search"
        assert request.url.params["srsearch"] == "python asyncio"
        assert request.url.params["format"] == "json"

    @respx.mock
    def test_content_truncation(self):
        respx.get(WIKIPEDIA_URL).mock(return_value=httpx.Response(200, json=WIKIPEDIA_RESPONSE))
        from scripts.providers.wikipedia import resolve_with_wikipedia

        result = resolve_with_wikipedia("python asyncio", max_chars=50)
        assert result is not None
        assert len(result.content) <= 50

    @respx.mock
    def test_empty_results(self):
        respx.get(WIKIPEDIA_URL).mock(
            return_value=httpx.Response(200, json={"query": {"search": []}})
        )
        from scripts.providers.wikipedia import resolve_with_wikipedia

        assert resolve_with_wikipedia("python asyncio") is None
        assert peek_failure("wikipedia").kind == ProviderErrorKind.NOT_FOUND

    @respx.mock
    def test_rate_limit_sets_cooldown(self):
        respx.get(WIKIPEDIA_URL).mock(return_value=httpx.Response(429, text="Rate limited"))
        from scripts.providers.wikipedia import resolve_with_wikipedia

        assert resolve_with_wikipedia("python asyncio") is None
        assert _is_rate_limited("wikipedia")

    @respx.mock
    def test_server_error_records_transient(self):
        respx.get(WIKIPEDIA_URL).mock(return_value=httpx.Response(503, text="Unavailable"))
        from scripts.providers.wikipedia import resolve_with_wikipedia

        assert resolve_with_wikipedia("python asyncio") is None
        assert peek_failure("wikipedia").kind == ProviderErrorKind.TRANSIENT

    @respx.mock
    def test_timeout(self):
        respx.get(WIKIPEDIA_URL).mock(side_effect=httpx.ReadTimeout("timeout"))
        from scripts.providers.wikipedia import resolve_with_wikipedia

        assert resolve_with_wikipedia("python asyncio") is None


class TestProviderRegistration:
    def test_query_routing_order_includes_new_providers(self):
        import scripts.routing as routing

        reloaded = importlib.reload(routing)
        order = reloaded.plan_provider_order(target="python asyncio", is_url=False)
        assert "wikipedia" in order
        assert "brave" in order
        assert "mojeek" in order
        # Wikipedia is the keyless fallback and runs before unstable DuckDuckGo.
        assert order.index("wikipedia") < order.index("duckduckgo")
        assert order.index("exa_mcp") < order.index("brave") < order.index("wikipedia")

    def test_skip_providers_respected_for_new_providers(self):
        import scripts.routing as routing

        reloaded = importlib.reload(routing)
        order = reloaded.plan_provider_order(
            target="python asyncio", is_url=False, skip_providers={"wikipedia", "brave"}
        )
        assert "wikipedia" not in order
        assert "brave" not in order
        assert "mojeek" in order

    @patch("scripts._query_resolve._store_in_semantic_cache", return_value=False)
    @patch("scripts._query_resolve._check_semantic_cache", return_value=None)
    @patch("scripts._query_resolve.cascade_stream")
    def test_query_cascade_map_wires_new_providers(self, mock_cascade, mock_check, mock_store):
        from scripts._query_resolve import resolve_query_stream

        mock_cascade.return_value = iter([{"source": "none", "query": "q", "content": "Failed"}])
        with patch(
            "scripts.routing.plan_provider_order",
            return_value=["exa_mcp", "brave", "mojeek", "wikipedia", "duckduckgo"],
        ):
            list(resolve_query_stream("python asyncio"))
        kwargs = mock_cascade.call_args.kwargs
        cascade_map = kwargs["cascade_map"]
        assert cascade_map["brave"][0] is ProviderType.BRAVE
        assert cascade_map["mojeek"][0] is ProviderType.MOJEEK
        assert cascade_map["wikipedia"][0] is ProviderType.WIKIPEDIA
        assert kwargs["eligible"] == ["exa_mcp", "brave", "mojeek", "wikipedia", "duckduckgo"]

    @patch("scripts.resolve.resolve_with_brave")
    def test_resolve_direct_brave(self, mock_resolver):
        from scripts.resolve import resolve_direct

        mock_resolver.return_value = ResolvedResult(source="brave", content="brave result")
        assert resolve_direct("q", ProviderType.BRAVE)["source"] == "brave"

    @patch("scripts.resolve.resolve_with_mojeek")
    def test_resolve_direct_mojeek(self, mock_resolver):
        from scripts.resolve import resolve_direct

        mock_resolver.return_value = ResolvedResult(source="mojeek", content="mojeek result")
        assert resolve_direct("q", ProviderType.MOJEEK)["source"] == "mojeek"

    @patch("scripts.resolve.resolve_with_wikipedia")
    def test_resolve_direct_wikipedia(self, mock_resolver):
        from scripts.resolve import resolve_direct

        mock_resolver.return_value = ResolvedResult(source="wikipedia", content="wiki result")
        assert resolve_direct("q", ProviderType.WIKIPEDIA)["source"] == "wikipedia"

    def test_provider_types_are_registered_and_classified(self):
        assert ProviderType.BRAVE.is_paid()
        assert ProviderType.MOJEEK.is_paid()
        assert not ProviderType.WIKIPEDIA.is_paid()
        assert ProviderType.WIKIPEDIA.is_fast()

    def test_provider_cache_ttls(self):
        from scripts.utils.cache import get_ttl

        assert get_ttl("brave", {}) == 7200
        assert get_ttl("mojeek", {}) == 7200
        assert get_ttl("wikipedia", {}) == 3600
