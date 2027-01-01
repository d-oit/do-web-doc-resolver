"""Scrim provider tests: opt-in gating, SSRF refusal, sandbox failures, and runner limits.

No docker is required. The provider is exercised with the runner patched, and the runner's own
limits (output cap, deadline, exit code) are exercised against a real child process.
"""

from __future__ import annotations

import sys
import time
from unittest.mock import patch

import pytest

from scripts.providers import scrim as scrim_provider
from scripts.sandbox import runner

URL = "https://example.com/scrim-provider-test"

LONG_OUTPUT = "# Title\n\n" + ("Rendered body text. " * 200)


@pytest.fixture(autouse=True)
def isolated_cache(monkeypatch):
    """Keep cache reads and writes out of the tests' way unless a test opts in."""
    monkeypatch.setattr(scrim_provider, "_get_from_cache", lambda *a, **k: None)
    monkeypatch.setattr(scrim_provider, "_save_to_cache", lambda *a, **k: None)
    monkeypatch.setenv("DO_WDR_SCRIM_ENABLED", "1")
    monkeypatch.setattr(scrim_provider, "MIN_CHARS", 50)


def test_disabled_by_default(monkeypatch):
    monkeypatch.setenv("DO_WDR_SCRIM_ENABLED", "0")
    with patch.object(scrim_provider, "run_scrim") as run:
        assert scrim_provider.resolve_with_scrim(URL) is None
    run.assert_not_called()


def test_private_target_is_refused_before_the_sandbox(monkeypatch):
    monkeypatch.setattr(scrim_provider, "is_safe_url", lambda url: False)
    with patch.object(scrim_provider, "run_scrim") as run:
        assert scrim_provider.resolve_with_scrim("http://169.254.169.254/latest/meta-data/") is None
    run.assert_not_called()


def test_missing_sandbox_is_a_skip():
    with patch.object(
        scrim_provider, "run_scrim", side_effect=runner.SandboxUnavailable("no docker")
    ):
        assert scrim_provider.resolve_with_scrim(URL) is None


def test_sandbox_failure_is_a_skip():
    with patch.object(scrim_provider, "run_scrim", side_effect=RuntimeError("exited 1: blocked")):
        assert scrim_provider.resolve_with_scrim(URL) is None


def test_timeout_is_a_skip():
    with patch.object(scrim_provider, "run_scrim", side_effect=TimeoutError("deadline")):
        assert scrim_provider.resolve_with_scrim(URL) is None


def test_thin_output_is_refused():
    with patch.object(scrim_provider, "run_scrim", return_value="too short"):
        assert scrim_provider.resolve_with_scrim(URL) is None


def test_result_carries_content_and_provenance():
    with patch.object(scrim_provider, "run_scrim", return_value=LONG_OUTPUT) as run:
        result = scrim_provider.resolve_with_scrim(URL)

    assert result is not None
    assert result.source == "scrim"
    assert result.url == URL
    assert result.content == LONG_OUTPUT.strip()
    assert result.metadata["renderer"] == "scrim-sandbox"
    assert isinstance(result.metadata["elapsed_ms"], int)
    args, kwargs = run.call_args
    assert args[0] == ["fetch", URL, "--dump", "markdown"]
    assert kwargs["timeout"] == scrim_provider.SCRIM_TIMEOUT_SECONDS
    assert kwargs["max_output_bytes"] == scrim_provider.SCRIM_MAX_OUTPUT_BYTES


def test_content_is_truncated_to_max_chars():
    with patch.object(scrim_provider, "run_scrim", return_value=LONG_OUTPUT):
        result = scrim_provider.resolve_with_scrim(URL, max_chars=120)

    assert result is not None
    assert len(result.content) == 120


def test_cached_result_skips_the_sandbox(monkeypatch):
    monkeypatch.setattr(
        scrim_provider,
        "_get_from_cache",
        lambda *a, **k: {"source": "scrim", "content": "cached", "url": URL},
    )
    with patch.object(scrim_provider, "run_scrim") as run:
        result = scrim_provider.resolve_with_scrim(URL)

    assert result is not None and result.content == "cached"
    run.assert_not_called()


def test_successful_result_is_cached():
    saved: dict[str, object] = {}
    with (
        patch.object(scrim_provider, "run_scrim", return_value=LONG_OUTPUT),
        patch.object(
            scrim_provider,
            "_save_to_cache",
            lambda url, provider, payload: saved.update(
                url=url, provider=provider, payload=payload
            ),
        ),
    ):
        assert scrim_provider.resolve_with_scrim(URL) is not None

    assert saved["url"] == URL
    assert saved["provider"] == "scrim"
    assert saved["payload"]["content"] == LONG_OUTPUT.strip()


# --- runner ---------------------------------------------------------------------------


def test_compose_argv_never_uses_a_shell():
    argv = runner.compose_argv(["scrim", "fetch", URL, "--dump", "markdown"])

    assert argv[:7] == [
        "docker",
        "compose",
        "-f",
        str(runner.COMPOSE_FILE),
        "run",
        "--rm",
        "-T",
    ]
    assert argv[7:] == [runner.SERVICE, "scrim", "fetch", URL, "--dump", "markdown"]
    assert all(";" not in part for part in argv)


def test_missing_docker_is_reported():
    with patch.object(runner.shutil, "which", return_value=None):
        with pytest.raises(runner.SandboxUnavailable):
            runner.run_scrim(["scrim", "--version"], timeout=5, max_output_bytes=1000)


def test_stdout_is_returned():
    out = runner.run_scrim(
        [],
        timeout=30,
        max_output_bytes=1000,
        command=[sys.executable, "-c", "import sys; sys.stdout.write('rendered')"],
    )

    assert out == "rendered"


def test_output_over_the_cap_fails_instead_of_truncating():
    with pytest.raises(RuntimeError, match="exceeds"):
        runner.run_scrim(
            [],
            timeout=30,
            max_output_bytes=1024,
            command=[sys.executable, "-c", "import sys; sys.stdout.write('a' * 200000)"],
        )


def test_deadline_kills_the_sandbox():
    start = time.monotonic()
    with pytest.raises(TimeoutError):
        runner.run_scrim(
            [],
            timeout=1,
            max_output_bytes=1024,
            command=[sys.executable, "-c", "import time; time.sleep(60)"],
        )

    assert time.monotonic() - start < 20


def test_pipe_held_open_by_another_process_fails():
    # The child exits but a grandchild keeps the write end of stdout, so the reader never reaches
    # EOF and whatever it has is incomplete.
    with pytest.raises(RuntimeError, match="left its output pipe open"):
        runner.run_scrim(
            [],
            timeout=30,
            max_output_bytes=1024,
            command=[
                sys.executable,
                "-c",
                "import subprocess, sys; subprocess.Popen(['sleep', '8']); sys.stdout.write('part')",
            ],
        )


def test_nonzero_exit_reports_stderr():
    with pytest.raises(RuntimeError, match="blocked.example"):
        runner.run_scrim(
            [],
            timeout=30,
            max_output_bytes=1024,
            command=[
                sys.executable,
                "-c",
                "import sys; sys.stderr.write('blocked.example is not allowed'); sys.exit(3)",
            ],
        )


def test_only_docker_variables_reach_the_child(monkeypatch):
    captured: dict[str, object] = {}

    class Process:
        def __init__(self, *args, **kwargs):
            captured.update(kwargs)
            raise runner.SandboxUnavailable("stop before spawning")

    monkeypatch.setenv("SCRIM_HOST_SECRET", "leak-me")
    with patch.object(runner.subprocess, "Popen", Process):
        with pytest.raises(runner.SandboxUnavailable):
            runner.run_scrim([], timeout=5, max_output_bytes=10, command=["docker", "version"])

    env = captured["env"]
    assert "SCRIM_HOST_SECRET" not in env
    assert set(env) <= set(runner.DOCKER_ENV)


# --- scrim_search (free web search, no LLM/API key) -----------------------------------


DDG_HTML = """
<html><body>
  <a rel="nofollow" class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fdocs.python.org%2F3%2Flibrary%2Fasyncio.html&rut=abc">asyncio docs</a>
  <a class="result__snippet" href="https://docs.python.org/3/library/asyncio.html">Asynchronous I/O in Python with asyncio, covering event loops, coroutines, tasks, streams, queues and subprocesses in detail.</a>
  <a rel="nofollow" class="result-link" href="https://realpython.com/async-io-python/">Real Python</a>
  <td class="result-snippet">Hands-on walkthrough of Python async syntax and concurrency patterns with runnable examples.</td>
</body></html>
"""


def test_scrim_search_parses_ddg_html_and_lite_markup():
    from scripts.providers.scrim_search import format_search_markdown, parse_ddg_html

    results = parse_ddg_html(DDG_HTML)
    assert [r["url"] for r in results] == [
        "https://docs.python.org/3/library/asyncio.html",
        "https://realpython.com/async-io-python/",
    ]
    assert results[0]["title"] == "asyncio docs"
    assert results[0]["snippet"].startswith("Asynchronous I/O in Python with asyncio")
    assert results[1]["snippet"].startswith("Hands-on walkthrough of Python async")

    markdown = format_search_markdown(results)
    assert "## asyncio docs" in markdown
    assert (
        "[https://docs.python.org/3/library/asyncio.html](https://docs.python.org/3/library/asyncio.html)"
        in markdown
    )
    assert "---" in markdown


def test_decode_ddg_url_requires_exact_duckduckgo_host():
    from scripts.providers.scrim_search import _decode_ddg_url

    assert (
        _decode_ddg_url("https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com")
        == "https://example.com"
    )
    assert (
        _decode_ddg_url("https://html.duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com")
        == "https://example.com"
    )
    assert (
        _decode_ddg_url("https://duckduckgo.com.evil.com/l/?uddg=https%3A%2F%2Fexample.com")
        == "https://duckduckgo.com.evil.com/l/?uddg=https%3A%2F%2Fexample.com"
    )
    assert _decode_ddg_url("https://example.com/page") == "https://example.com/page"
    assert _decode_ddg_url("/relative") == ""
    # parse_qs already decodes once; percent escapes in the destination must survive intact.
    assert (
        _decode_ddg_url(
            "https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%2520b%3Fx%3D1%252520y"
        )
        == "https://example.com/a%20b?x=1%2520y"
    )


def test_scrim_search_disabled_by_default(monkeypatch):
    from scripts.providers import scrim_search

    monkeypatch.setenv("DO_WDR_SCRIM_ENABLED", "0")
    with patch.object(scrim_search, "run_scrim") as run:
        assert scrim_search.resolve_with_scrim_search("python asyncio") is None
    run.assert_not_called()


def test_scrim_search_runs_ddg_html_in_sandbox_and_formats_markdown(monkeypatch):
    from scripts.providers import scrim_search

    monkeypatch.setenv("DO_WDR_SCRIM_ENABLED", "1")
    monkeypatch.setattr(scrim_search, "_get_from_cache", lambda *a, **k: None)
    monkeypatch.setattr(scrim_search, "MIN_CHARS", 100)
    saved = {}
    monkeypatch.setattr(
        scrim_search,
        "_save_to_cache",
        lambda key, provider, payload: saved.update(key=key, provider=provider, payload=payload),
    )
    run = patch.object(scrim_search, "run_scrim", return_value=DDG_HTML)
    with run as mock_run:
        result = scrim_search.resolve_with_scrim_search("python asyncio")

    assert result is not None
    assert result.source == "scrim_search"
    assert result.query == "python asyncio"
    assert "## asyncio docs" in result.content
    args, kwargs = mock_run.call_args
    assert args[0][:4] == [
        "fetch",
        "https://html.duckduckgo.com/html/?q=python+asyncio",
        "--dump",
        "html",
    ]
    assert kwargs["timeout"] <= 20.0
    assert kwargs["max_output_bytes"] == scrim_search.SCRIM_MAX_OUTPUT_BYTES
    assert saved["provider"] == "scrim_search"


def test_scrim_search_falls_back_to_lite_when_html_is_empty(monkeypatch):
    from scripts.providers import scrim_search

    monkeypatch.setenv("DO_WDR_SCRIM_ENABLED", "1")
    monkeypatch.setattr(scrim_search, "_get_from_cache", lambda *a, **k: None)
    monkeypatch.setattr(scrim_search, "_save_to_cache", lambda *a, **k: None)
    monkeypatch.setattr(scrim_search, "MIN_CHARS", 100)
    outputs = iter(["<html></html>", DDG_HTML])
    calls = []

    def fake_run(args, **kwargs):
        calls.append(args[1])
        return next(outputs)

    monkeypatch.setattr(scrim_search, "run_scrim", fake_run)
    result = scrim_search.resolve_with_scrim_search("python asyncio")

    assert result is not None
    assert calls == [
        "https://html.duckduckgo.com/html/?q=python+asyncio",
        "https://lite.duckduckgo.com/lite/?q=python+asyncio",
    ]


def test_scrim_search_missing_sandbox_is_a_skip(monkeypatch):
    from scripts.providers import scrim_search

    monkeypatch.setenv("DO_WDR_SCRIM_ENABLED", "1")
    monkeypatch.setattr(scrim_search, "_get_from_cache", lambda *a, **k: None)
    with patch.object(
        scrim_search, "run_scrim", side_effect=runner.SandboxUnavailable("no docker")
    ):
        assert scrim_search.resolve_with_scrim_search("python asyncio") is None


def test_scrim_search_cached_result_skips_the_sandbox(monkeypatch):
    from scripts.providers import scrim_search

    monkeypatch.setenv("DO_WDR_SCRIM_ENABLED", "1")
    monkeypatch.setattr(
        scrim_search,
        "_get_from_cache",
        lambda *a, **k: {"source": "scrim_search", "content": "cached", "query": "q"},
    )
    with patch.object(scrim_search, "run_scrim") as run:
        result = scrim_search.resolve_with_scrim_search("q")
    assert result is not None and result.content == "cached"
    run.assert_not_called()


def test_scrim_search_is_free_and_registered():
    from scripts.constants import PROVIDER_TIERS, scrim_enabled
    from scripts.models import FetchTier, ProviderType

    assert ProviderType.SCRIM_SEARCH.value == "scrim_search"
    assert not ProviderType.SCRIM.is_paid()
    assert not ProviderType.SCRIM_SEARCH.is_paid()
    assert PROVIDER_TIERS["scrim"] == FetchTier.FREE_SEARCH
    assert PROVIDER_TIERS["scrim_search"] == FetchTier.FREE_SEARCH
    assert scrim_enabled() in (True, False)


def test_routing_adds_scrim_only_when_enabled(monkeypatch):
    import importlib

    import scripts.routing as routing

    monkeypatch.setenv("DO_WDR_SCRIM_ENABLED", "0")
    monkeypatch.setattr(
        routing, "plan_provider_order", importlib.reload(routing).plan_provider_order
    )
    assert "scrim_search" not in routing.plan_provider_order(target="python asyncio", is_url=False)
    assert "scrim" not in routing.plan_provider_order(target="https://example.com", is_url=True)

    monkeypatch.setenv("DO_WDR_SCRIM_ENABLED", "1")
    query_order = routing.plan_provider_order(target="python asyncio", is_url=False)
    url_order = routing.plan_provider_order(target="https://example.com", is_url=True)
    assert query_order[0] == "scrim_search"
    assert "scrim" in url_order
    assert url_order.index("scrim") < url_order.index("mistral_browser")


def test_mistral_websearch_is_opt_in(monkeypatch):
    import importlib

    import scripts.routing as routing

    monkeypatch.setattr(
        routing, "plan_provider_order", importlib.reload(routing).plan_provider_order
    )
    monkeypatch.delenv("DO_WDR_MISTRAL_ENABLED", raising=False)
    assert "mistral_websearch" not in routing.plan_provider_order(
        target="python asyncio", is_url=False
    )

    monkeypatch.setenv("DO_WDR_MISTRAL_ENABLED", "1")
    assert "mistral_websearch" in routing.plan_provider_order(target="python asyncio", is_url=False)


def test_direct_fetch_uses_client_kwarg():
    from unittest.mock import MagicMock

    from scripts.utils import fetch_llms_txt, fetch_url_content

    response = MagicMock()
    response.status_code = 200
    response.text = (
        "<html><body><h1>Example Domain</h1><p>" + ("Body text. " * 60) + "</p></body></html>"
    )
    response.headers = {"Content-Type": "text/html"}
    response.url = "https://example.com"
    response.history = []

    with (
        patch("scripts.utils.validate_url") as validate,
        patch("scripts.utils._safe_request", return_value=response) as safe_request,
        patch("scripts.utils.get_session"),
    ):
        validate.return_value = MagicMock(is_valid=True, final_url="https://example.com")
        result = fetch_url_content("https://example.com")
        assert result is not None
        assert result.source == "direct_fetch"
        _, kwargs = safe_request.call_args
        assert kwargs["client"] is not None
        assert "session" not in kwargs
        assert "verify" not in kwargs

        fetch_llms_txt("https://example.com")
        _, kwargs = safe_request.call_args
        assert kwargs["client"] is not None
        assert "session" not in kwargs
