"""Tests for typed provider failures (Plan 22 B14) and bounded retry (A12/F9)."""

import httpx

from scripts.providers.errors import (
    ProviderErrorKind,
    RetryableProviderError,
    classify_exception,
    classify_http_status,
    clear_failures,
    fail,
    peek_failure,
    pop_failure,
    retry_transient,
)


def setup_function(_):
    clear_failures()


def test_classify_http_status():
    assert classify_http_status("jina", 429).kind == ProviderErrorKind.RATE_LIMITED
    assert classify_http_status("jina", 429).retryable is True
    assert classify_http_status("jina", 401).kind == ProviderErrorKind.AUTH
    assert classify_http_status("jina", 402).kind == ProviderErrorKind.QUOTA
    assert classify_http_status("jina", 404).kind == ProviderErrorKind.NOT_FOUND
    assert classify_http_status("jina", 503).kind == ProviderErrorKind.TRANSIENT
    assert classify_http_status("jina", 503).retryable is True


def test_classify_exception_timeout_is_transient():
    failure = classify_exception("jina", TimeoutError("timed out"))
    assert failure.kind == ProviderErrorKind.TRANSIENT
    assert failure.retryable is True


def test_record_and_pop_failure():
    fail("serper", ProviderErrorKind.NO_KEY, "no API key")
    assert peek_failure("serper") is not None
    assert peek_failure("serper").kind == ProviderErrorKind.NO_KEY
    popped = pop_failure("serper")
    assert popped.kind == ProviderErrorKind.NO_KEY
    assert pop_failure("serper") is None


def test_retry_transient_retries_then_succeeds(monkeypatch):
    monkeypatch.setattr("scripts.providers.errors.time.sleep", lambda _: None)
    calls = {"n": 0}

    def _flaky():
        calls["n"] += 1
        if calls["n"] < 3:
            raise httpx.ConnectError("network down")
        return "ok"

    assert retry_transient("jina", _flaky) == "ok"
    assert calls["n"] == 3


def test_retry_transient_does_not_retry_auth():
    calls = {"n": 0}

    def _auth():
        calls["n"] += 1
        raise httpx.HTTPStatusError(
            "401 Unauthorized", request=None, response=None
        )  # type: ignore[arg-type]

    # HTTPStatusError without a response still classifies (unknown/auth path);
    # key assertion: only one attempt for non-retryable failures.
    class _AuthError(Exception):
        pass

    def _auth2():
        calls["n"] += 1
        raise _AuthError("401 Unauthorized - invalid api key")

    clear_failures()
    calls["n"] = 0
    assert retry_transient("jina", _auth2) is None
    assert calls["n"] == 1
    assert pop_failure("jina").kind == ProviderErrorKind.AUTH


def test_retry_transient_retries_typed_http_failures(monkeypatch):
    monkeypatch.setattr("scripts.providers.errors.time.sleep", lambda _: None)
    calls = {"n": 0}

    def _flaky_status():
        calls["n"] += 1
        if calls["n"] < 3:
            raise RetryableProviderError(classify_http_status("jina", 503))
        return "ok"

    assert retry_transient("jina", _flaky_status) == "ok"
    assert calls["n"] == 3
    assert peek_failure("jina") is None


def test_retry_transient_preserves_final_http_failure(monkeypatch):
    monkeypatch.setattr("scripts.providers.errors.time.sleep", lambda _: None)
    calls = {"n": 0}

    def _always_unavailable():
        calls["n"] += 1
        raise RetryableProviderError(classify_http_status("jina", 503))

    assert retry_transient("jina", _always_unavailable) is None
    assert calls["n"] == 3
    failure = pop_failure("jina")
    assert failure.kind == ProviderErrorKind.TRANSIENT


def test_retry_transient_keeps_last_failure_when_next_attempt_returns_none(monkeypatch):
    monkeypatch.setattr("scripts.providers.errors.time.sleep", lambda _: None)
    calls = {"n": 0}

    def _flaky_then_empty():
        calls["n"] += 1
        if calls["n"] == 1:
            raise RetryableProviderError(classify_http_status("jina", 503))
        return None

    assert retry_transient("jina", _flaky_then_empty) is None
    assert calls["n"] == 2
    failure = pop_failure("jina")
    assert failure.kind == ProviderErrorKind.TRANSIENT
