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
