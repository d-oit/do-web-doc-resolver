"""CLI profile enforcement: explicit provider choices must obey free mode."""

import sys
from unittest.mock import patch

import pytest

from scripts import cli
from scripts.models import ProviderType, ResolvedResult

FIXTURE = ResolvedResult(
    source="exa", content="fixture content", url="https://example.com", score=0.9
).to_dict()


def _run(monkeypatch, argv):
    monkeypatch.setattr(sys, "argv", ["cli.py", *argv])
    cli.main()


def test_free_profile_rejects_paid_forced_provider(monkeypatch, capsys):
    with (
        patch.object(cli, "resolve_direct") as direct,
        pytest.raises(SystemExit) as exc,
    ):
        _run(monkeypatch, ["async docs", "--profile", "free", "--provider", "exa"])

    assert exc.value.code == 2
    direct.assert_not_called()
    assert "--profile free cannot use paid provider: exa" in capsys.readouterr().err


def test_free_profile_rejects_paid_forced_url_provider(monkeypatch, capsys):
    with (
        patch.object(cli, "resolve_direct") as direct,
        pytest.raises(SystemExit) as exc,
    ):
        _run(
            monkeypatch,
            ["https://example.com", "--profile", "free", "--provider", "firecrawl"],
        )

    assert exc.value.code == 2
    direct.assert_not_called()
    assert "--profile free cannot use paid provider: firecrawl" in capsys.readouterr().err


def test_free_profile_filters_paid_entries_from_order(monkeypatch):
    with patch.object(cli, "resolve_with_order", return_value=FIXTURE) as ordered:
        _run(
            monkeypatch,
            [
                "async docs",
                "--profile",
                "free",
                "--providers-order",
                "exa,exa_mcp,tavily",
            ],
        )

    order = ordered.call_args.args[1]
    assert order == [ProviderType.EXA_MCP]


def test_free_profile_rejects_paid_only_order(monkeypatch, capsys):
    with (
        patch.object(cli, "resolve_with_order") as ordered,
        pytest.raises(SystemExit) as exc,
    ):
        _run(monkeypatch, ["async docs", "--profile", "free", "--providers-order", "exa,tavily"])

    assert exc.value.code == 2
    ordered.assert_not_called()
    assert "--profile free requires at least one free provider" in capsys.readouterr().err


def test_invalid_order_token_reports_parser_error(monkeypatch, capsys):
    with (
        patch.object(cli, "resolve_with_order") as ordered,
        pytest.raises(SystemExit) as exc,
    ):
        _run(monkeypatch, ["async docs", "--providers-order", "exa,not_a_provider"])

    assert exc.value.code == 2
    ordered.assert_not_called()
    assert "not_a_provider" in capsys.readouterr().err


def test_balanced_profile_keeps_explicit_paid_provider(monkeypatch, capsys):
    with patch.object(cli, "resolve_direct", return_value=FIXTURE) as direct:
        _run(monkeypatch, ["async docs", "--profile", "balanced", "--provider", "exa"])

    direct.assert_called_once()
    out = capsys.readouterr().out
    assert "fixture content" in out


def test_automatic_query_branch_honours_skip_and_json(monkeypatch, capsys):
    final = {"source": "exa_mcp", "content": "final answer"}
    partial = {"source": "partial", "content": "..."}
    with patch.object(cli, "resolve_query_stream", return_value=iter([partial, final])) as stream:
        _run(
            monkeypatch,
            ["async docs", "--profile", "free", "--skip", "tavily", "--skip", "exa", "--json"],
        )

    assert stream.call_args.args[2] == {"tavily", "exa"}
    out = capsys.readouterr().out
    assert '"final answer"' in out
    assert "partial" not in out


def test_automatic_url_branch_collects_async_stream(monkeypatch, capsys):
    results = [
        {"source": "partial", "content": "..."},
        {"source": "jina", "content": "url answer"},
    ]

    async def fake_stream(url, max_chars, profile, skip_providers=None):
        assert skip_providers == {"firecrawl"}
        for res in results:
            yield res

    with patch.object(cli, "resolve_url_stream_async", fake_stream):
        _run(
            monkeypatch,
            ["https://example.com", "--profile", "free", "--skip", "firecrawl", "--json"],
        )

    out = capsys.readouterr().out
    assert '"url answer"' in out
