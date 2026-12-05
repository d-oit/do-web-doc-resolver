"""Typed provider failures (Plan 22 B14) + bounded retry (A12/F9).

Providers historically returned ``ResolvedResult | None``, discarding *why*
a provider yielded nothing. The cascade therefore could not distinguish
``no_key`` (skip silently) from ``transient`` (retry / trip breaker) or
``auth`` (do not negative-cache). This module adds a lightweight,
backwards-compatible failure record:

- :class:`ProviderErrorKind` — stable machine-readable reason.
- :class:`ProviderFailure` — reason + provider + detail + retry hint.
- :func:`record_failure` / :func:`pop_failure` — thread-safe last-failure
  slot per provider, read by the cascade without changing provider signatures.
- :func:`classify_http_status` / :func:`classify_exception` — shared mapping
  onto :class:`ErrorType` so providers stop re-implementing status checks.
- :func:`retry_transient` — bounded sync retry with exponential backoff for
  idempotent GETs (``DEFAULT_MAX_RETRIES`` from ``scripts.constants``).
"""

from __future__ import annotations

import logging
import threading
import time
from dataclasses import dataclass
from enum import Enum

logger = logging.getLogger(__name__)


class ProviderErrorKind(Enum):
    """Machine-readable provider failure reasons."""

    NO_KEY = "no_key"
    RATE_LIMITED = "rate_limited"
    AUTH = "auth"
    QUOTA = "quota"
    TRANSIENT = "transient"
    NOT_FOUND = "not_found"
    THIN_CONTENT = "thin_content"
    SSRF_BLOCKED = "ssrf_blocked"
    BOT_CHALLENGE = "bot_challenge"
    UNKNOWN = "unknown"


@dataclass(frozen=True)
class ProviderFailure:
    """A single provider failure with retry guidance."""

    provider: str
    kind: ProviderErrorKind
    detail: str = ""
    retryable: bool = False

    def error_type(self):  # -> ErrorType (deferred import to avoid cycle)
        from scripts.models import ErrorType

        return {
            ProviderErrorKind.NO_KEY: ErrorType.UNKNOWN,
            ProviderErrorKind.RATE_LIMITED: ErrorType.RATE_LIMIT,
            ProviderErrorKind.AUTH: ErrorType.AUTH_ERROR,
            ProviderErrorKind.QUOTA: ErrorType.QUOTA_EXHAUSTED,
            ProviderErrorKind.TRANSIENT: ErrorType.NETWORK_ERROR,
            ProviderErrorKind.NOT_FOUND: ErrorType.NOT_FOUND,
            ProviderErrorKind.THIN_CONTENT: ErrorType.INVALID_RESPONSE,
            ProviderErrorKind.SSRF_BLOCKED: ErrorType.SSRF_BLOCKED,
            ProviderErrorKind.BOT_CHALLENGE: ErrorType.BOT_CHALLENGE,
            ProviderErrorKind.UNKNOWN: ErrorType.UNKNOWN,
        }[self.kind]


class RetryableProviderError(Exception):
    """Signal a classified provider failure that is safe to retry."""

    def __init__(self, failure: ProviderFailure) -> None:
        if not failure.retryable:
            raise ValueError("RetryableProviderError requires a retryable failure")
        self.failure = failure
        super().__init__(failure.detail or f"{failure.provider} failed ({failure.kind.value})")


_lock = threading.Lock()
_last_failures: dict[str, ProviderFailure] = {}


def record_failure(failure: ProviderFailure) -> None:
    """Record the most recent failure for *provider* (thread-safe)."""
    with _lock:
        _last_failures[failure.provider] = failure


def pop_failure(provider: str) -> ProviderFailure | None:
    """Return and clear the last recorded failure for *provider*."""
    with _lock:
        return _last_failures.pop(provider, None)


def peek_failure(provider: str) -> ProviderFailure | None:
    """Return the last recorded failure without clearing it."""
    with _lock:
        return _last_failures.get(provider)


def clear_failures() -> None:
    """Clear all recorded failures (tests)."""
    with _lock:
        _last_failures.clear()


def fail(
    provider: str,
    kind: ProviderErrorKind,
    detail: str = "",
    retryable: bool = False,
    log_level: int = logging.DEBUG,
) -> None:
    """Log and record a failure; providers return ``None`` as before."""
    logger.log(log_level, "%s failed (%s): %s", provider, kind.value, detail)
    record_failure(ProviderFailure(provider, kind, detail, retryable))


_HTTP_PHRASES = {
    401: "Unauthorized",
    402: "Quota exceeded",
    403: "Forbidden",
    404: "Not Found",
    429: "Rate limited",
}


def _status_detail(status: int, detail: str = "") -> str:
    """Build a log detail that always carries the legacy ``"CODE Phrase"``.

    Pre-typed-failure logs read ``"429 Rate limited"`` / ``"401 Unauthorized"``
    / ``"403 Forbidden"`` and the test-suite plus operators grep for those
    strings. Callers pass exception text (``"Exception: ..."``) which drops
    the code, so prefix it here instead of touching every call site.
    """
    phrase = _HTTP_PHRASES.get(status, f"HTTP {status}")
    legacy = f"{status} {phrase}"
    if not detail:
        return legacy
    if legacy in detail or f"HTTP {status}" in detail:
        return detail
    return f"{legacy} \u2014 {detail}"


def classify_http_status(provider: str, status: int, detail: str = "") -> ProviderFailure:
    """Map an HTTP status to a typed failure (shared across providers)."""
    if status == 429:
        return ProviderFailure(
            provider,
            ProviderErrorKind.RATE_LIMITED,
            _status_detail(status, detail),
            True,
        )
    if status in (401, 403):
        return ProviderFailure(
            provider, ProviderErrorKind.AUTH, _status_detail(status, detail), False
        )
    if status == 402:
        return ProviderFailure(
            provider, ProviderErrorKind.QUOTA, _status_detail(status, detail), False
        )
    if status == 404:
        return ProviderFailure(
            provider, ProviderErrorKind.NOT_FOUND, _status_detail(status, detail), False
        )
    if 500 <= status <= 599:
        return ProviderFailure(
            provider, ProviderErrorKind.TRANSIENT, _status_detail(status, detail), True
        )
    return ProviderFailure(
        provider, ProviderErrorKind.UNKNOWN, _status_detail(status, detail), False
    )


def classify_exception(provider: str, error: Exception) -> ProviderFailure:
    """Map an exception to a typed failure via the shared error detector."""
    from scripts.models import ErrorType
    from scripts.utils import _detect_error_type

    err_type = _detect_error_type(error)
    mapping = {
        ErrorType.RATE_LIMIT: (ProviderErrorKind.RATE_LIMITED, True),
        ErrorType.AUTH_ERROR: (ProviderErrorKind.AUTH, False),
        ErrorType.QUOTA_EXHAUSTED: (ProviderErrorKind.QUOTA, False),
        ErrorType.TIMEOUT: (ProviderErrorKind.TRANSIENT, True),
        ErrorType.NETWORK_ERROR: (ProviderErrorKind.TRANSIENT, True),
        ErrorType.NOT_FOUND: (ProviderErrorKind.NOT_FOUND, False),
        ErrorType.SSRF_BLOCKED: (ProviderErrorKind.SSRF_BLOCKED, False),
        ErrorType.BOT_CHALLENGE: (ProviderErrorKind.BOT_CHALLENGE, False),
    }
    kind, retryable = mapping.get(err_type, (ProviderErrorKind.UNKNOWN, False))
    return ProviderFailure(provider, kind, f"{type(error).__name__}: {error}", retryable)


def retry_transient(provider: str, func, *, log_level: int = logging.DEBUG):
    """Run an idempotent operation with bounded retries and exponential backoff.

    Providers may raise a typed retry signal for retryable HTTP statuses, or
    raise a transport exception that can be classified here. Non-retryable
    failures are retained for the cascade and returned immediately.
    """
    from scripts.constants import DEFAULT_MAX_RETRIES, DEFAULT_RETRY_DELAY_SECONDS

    # A previous invocation must not leak its failure into this attempt.
    pop_failure(provider)
    last: ProviderFailure | None = None
    for attempt in range(1, DEFAULT_MAX_RETRIES + 1):
        try:
            result = func()
        except RetryableProviderError as e:
            failure = e.failure
        except Exception as e:  # noqa: BLE001 — classified, not swallowed
            failure = classify_exception(provider, e)
        else:
            if result is not None:
                pop_failure(provider)
                return result
            # Non-retryable provider states are recorded by the provider itself.
            return None

        last = failure
        # Keep the latest diagnostic available to the cascade even when a
        # later attempt returns None without recording a replacement failure.
        record_failure(failure)
        if not failure.retryable or attempt == DEFAULT_MAX_RETRIES:
            logger.log(
                log_level,
                "%s attempt %d/%d failed (%s): %s",
                provider,
                attempt,
                DEFAULT_MAX_RETRIES,
                failure.kind.value,
                failure.detail,
            )
            return None

        delay = DEFAULT_RETRY_DELAY_SECONDS * (2 ** (attempt - 1))
        logger.log(
            log_level,
            "%s %s failure, retry %d/%d in %.1fs",
            provider,
            failure.kind.value,
            attempt,
            DEFAULT_MAX_RETRIES,
            delay,
        )
        time.sleep(delay)

    if last is not None:
        record_failure(last)
    return None
