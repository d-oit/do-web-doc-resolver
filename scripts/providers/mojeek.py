"""Mojeek Search API provider implementation.

Mojeek's independent index is available through its documented Search API.
The API needs a key (``MOJEEK_API_KEY``) and is billed pay-as-you-go, so the
provider is treated as paid by the routing budget.
"""

import logging
import os

import httpx

from scripts.constants import DEFAULT_TIMEOUT, MAX_CHARS, MOJEEK_RESULTS
from scripts.models import ResolvedResult
from scripts.providers.errors import (
    ProviderErrorKind,
    classify_exception,
    classify_http_status,
    fail,
    record_failure,
)
from scripts.utils import _get_from_cache, _save_to_cache, get_session

logger = logging.getLogger(__name__)

MOJEEK_SEARCH_URL = "https://api.mojeek.com/search"


def _build_content(query: str, data: dict) -> str | None:
    payload = data.get("response") or {}
    status = str(payload.get("status", "OK"))
    if status.upper() != "OK":
        kind = (
            ProviderErrorKind.RATE_LIMITED
            if "limit" in status.lower()
            else ProviderErrorKind.UNKNOWN
        )
        fail("mojeek", kind, f"API status: {status}", log_level=logging.WARNING)
        return None
    results = payload.get("results") or []
    if not results:
        fail(
            "mojeek",
            ProviderErrorKind.NOT_FOUND,
            f"no results for query: {query}",
            log_level=logging.WARNING,
        )
        return None
    parts = []
    for r in results:
        title = (r.get("title") or "").strip()
        url = (r.get("url") or "").strip()
        description = (r.get("desc") or "").strip()
        if not title or not description:
            continue
        if url:
            parts.append(f"## {title}\n\n{description}\n\n[{url}]({url})")
        else:
            parts.append(f"## {title}\n\n{description}")
    if not parts:
        fail(
            "mojeek",
            ProviderErrorKind.THIN_CONTENT,
            f"no usable snippets for query: {query}",
            log_level=logging.WARNING,
        )
        return None
    return "\n\n---\n\n".join(parts)


def _handle_status(query: str, status: int) -> None:
    from scripts.providers import _set_rate_limit

    failure = classify_http_status("mojeek", status, f"HTTP {status} for query: {query}")
    record_failure(failure)
    if failure.kind == ProviderErrorKind.RATE_LIMITED:
        logger.warning("Mojeek rate limited — setting 1hr cooldown")
        _set_rate_limit("mojeek", 3600)
    elif failure.kind == ProviderErrorKind.AUTH:
        logger.warning("Mojeek auth error: HTTP %s — API key may be invalid", status)
    else:
        logger.warning("Mojeek HTTP %s for query: %s", status, query)


def resolve_with_mojeek(query: str, max_chars: int = MAX_CHARS) -> ResolvedResult | None:
    """Search via the Mojeek Search API (requires MOJEEK_API_KEY)."""
    cached = _get_from_cache(query, "mojeek")
    if cached:
        return ResolvedResult(**cached)
    api_key = os.getenv("MOJEEK_API_KEY")
    if not api_key:
        fail("mojeek", ProviderErrorKind.NO_KEY, "no API key")
        return None
    from scripts.providers import _is_rate_limited

    if _is_rate_limited("mojeek"):
        fail("mojeek", ProviderErrorKind.RATE_LIMITED, "cooldown active")
        return None
    try:
        response = get_session().get(
            MOJEEK_SEARCH_URL,
            headers={"Accept": "application/json"},
            params={
                "q": query,
                "api_key": api_key,
                "fmt": "json",
                "t": MOJEEK_RESULTS,
            },
            timeout=DEFAULT_TIMEOUT,
        )
        if response.status_code != 200:
            _handle_status(query, response.status_code)
            return None
        content = _build_content(query, response.json())
        if not content:
            return None
        result = ResolvedResult(source="mojeek", content=content[:max_chars], query=query)
        _save_to_cache(query, "mojeek", result.to_dict())
        return result
    except (httpx.RequestError, OSError, TimeoutError, ValueError) as e:
        record_failure(classify_exception("mojeek", e))
        logger.warning("Mojeek resolution failed: %s: %s", type(e).__name__, e)
        return None
