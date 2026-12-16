"""Brave Search API provider implementation.

Brave Web Search uses the official API and an API key (``BRAVE_API_KEY``).
The key includes a small monthly free credit allowance; usage beyond it is
billed, so the provider is treated as paid by the routing budget.
"""

import logging
import os

import httpx

from scripts.constants import BRAVE_RESULTS, DEFAULT_TIMEOUT, MAX_CHARS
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

BRAVE_SEARCH_URL = "https://api.search.brave.com/res/v1/web/search"


def _build_content(query: str, data: dict) -> str | None:
    results = (data.get("web") or {}).get("results") or []
    if not results:
        fail(
            "brave",
            ProviderErrorKind.NOT_FOUND,
            f"no web results for query: {query}",
            log_level=logging.WARNING,
        )
        return None
    parts = []
    for r in results:
        title = (r.get("title") or "").strip()
        url = (r.get("url") or "").strip()
        description = (r.get("description") or "").strip()
        if not title or not description:
            continue
        if url:
            parts.append(f"## {title}\n\n{description}\n\n[{url}]({url})")
        else:
            parts.append(f"## {title}\n\n{description}")
    if not parts:
        fail(
            "brave",
            ProviderErrorKind.THIN_CONTENT,
            f"no usable snippets for query: {query}",
            log_level=logging.WARNING,
        )
        return None
    return "\n\n---\n\n".join(parts)


def _handle_status(query: str, status: int) -> None:
    from scripts.providers import _set_rate_limit

    failure = classify_http_status("brave", status, f"HTTP {status} for query: {query}")
    record_failure(failure)
    if failure.kind == ProviderErrorKind.RATE_LIMITED:
        logger.warning("Brave rate limited — setting 1hr cooldown")
        _set_rate_limit("brave", 3600)
    elif failure.kind == ProviderErrorKind.AUTH:
        logger.warning("Brave auth error: HTTP %s — API key may be invalid", status)
    else:
        logger.warning("Brave HTTP %s for query: %s", status, query)


def resolve_with_brave(query: str, max_chars: int = MAX_CHARS) -> ResolvedResult | None:
    """Search via the Brave Web Search API (requires BRAVE_API_KEY)."""
    cached = _get_from_cache(query, "brave")
    if cached:
        return ResolvedResult(**cached)
    api_key = os.getenv("BRAVE_API_KEY")
    if not api_key:
        fail("brave", ProviderErrorKind.NO_KEY, "no API key")
        return None
    from scripts.providers import _is_rate_limited

    if _is_rate_limited("brave"):
        fail("brave", ProviderErrorKind.RATE_LIMITED, "cooldown active")
        return None
    try:
        response = get_session().get(
            BRAVE_SEARCH_URL,
            headers={"X-Subscription-Token": api_key, "Accept": "application/json"},
            params={"q": query, "count": BRAVE_RESULTS},
            timeout=DEFAULT_TIMEOUT,
        )
        if response.status_code != 200:
            _handle_status(query, response.status_code)
            return None
        content = _build_content(query, response.json())
        if not content:
            return None
        result = ResolvedResult(source="brave", content=content[:max_chars], query=query)
        _save_to_cache(query, "brave", result.to_dict())
        return result
    except (httpx.RequestError, OSError, TimeoutError, ValueError) as e:
        record_failure(classify_exception("brave", e))
        logger.warning("Brave resolution failed: %s: %s", type(e).__name__, e)
        return None
