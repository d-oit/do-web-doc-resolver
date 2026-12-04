"""Serper provider implementation."""

import logging
import os

import httpx

from scripts.constants import DEFAULT_TIMEOUT, MAX_CHARS
from scripts.models import ResolvedResult
from scripts.providers.errors import (
    ProviderErrorKind,
    classify_exception,
    classify_http_status,
    fail,
    record_failure,
)
from scripts.utils import _get_from_cache, _save_to_cache, get_session
from scripts.utils.async_http import get_async_client

logger = logging.getLogger(__name__)


def _build_content(query: str, data: dict) -> str | None:
    organic = data.get("organic", [])
    if not organic:
        fail(
            "serper",
            ProviderErrorKind.NOT_FOUND,
            f"no organic results for query: {query}",
            log_level=logging.WARNING,
        )
        return None
    parts = []
    for r in organic:
        title = r.get("title", "")
        link = r.get("link", "")
        snippet = r.get("snippet", "")
        if title and snippet:
            parts.append(f"## {title}\n\n{snippet}\n\n[{link}]({link})")
    if not parts:
        fail(
            "serper",
            ProviderErrorKind.THIN_CONTENT,
            f"no usable snippets for query: {query}",
            log_level=logging.WARNING,
        )
        return None
    return "\n\n---\n\n".join(parts)


def _handle_status(query: str, status: int) -> None:
    from scripts.providers import _set_rate_limit

    failure = classify_http_status("serper", status, f"HTTP {status} for query: {query}")
    record_failure(failure)
    if failure.kind == ProviderErrorKind.RATE_LIMITED:
        logger.warning("Serper rate limited — setting 1hr cooldown")
        _set_rate_limit("serper", 3600)
    elif failure.kind == ProviderErrorKind.AUTH:
        logger.warning("Serper auth error: HTTP %s — API key may be invalid", status)
    else:
        logger.warning("Serper HTTP %s for query: %s", status, query)


async def resolve_with_serper_async(
    query: str, max_chars: int = MAX_CHARS
) -> ResolvedResult | None:
    """Async version of Serper resolver using httpx."""
    cached = _get_from_cache(query, "serper")
    if cached:
        return ResolvedResult(**cached)
    api_key = os.getenv("SERPER_API_KEY")
    if not api_key:
        fail("serper", ProviderErrorKind.NO_KEY, "no API key")
        return None
    from scripts.providers import _is_rate_limited

    if _is_rate_limited("serper"):
        fail("serper", ProviderErrorKind.RATE_LIMITED, "cooldown active")
        return None
    try:
        client = await get_async_client()
        response = await client.post(
            "https://google.serper.dev/search",
            headers={
                "X-API-KEY": api_key,
                "Content-Type": "application/json",
            },
            json={"q": query, "num": 5},
            timeout=DEFAULT_TIMEOUT,
        )
        if response.status_code != 200:
            _handle_status(query, response.status_code)
            return None
        content = _build_content(query, response.json())
        if not content:
            return None
        result = ResolvedResult(source="serper", content=content[:max_chars], query=query)
        _save_to_cache(query, "serper", result.to_dict())
        return result
    except (httpx.RequestError, OSError, TimeoutError) as e:
        record_failure(classify_exception("serper", e))
        logger.warning("Serper resolution failed: %s: %s", type(e).__name__, e)
        return None


def resolve_with_serper(query: str, max_chars: int = MAX_CHARS) -> ResolvedResult | None:
    """Search via Serper (Google Search API). Free tier: 2500 credits."""
    cached = _get_from_cache(query, "serper")
    if cached:
        return ResolvedResult(**cached)
    api_key = os.getenv("SERPER_API_KEY")
    if not api_key:
        fail("serper", ProviderErrorKind.NO_KEY, "no API key")
        return None
    from scripts.providers import _is_rate_limited

    if _is_rate_limited("serper"):
        fail("serper", ProviderErrorKind.RATE_LIMITED, "cooldown active")
        return None
    try:
        client = get_session()
        response = client.post(
            "https://google.serper.dev/search",
            headers={
                "X-API-KEY": api_key,
                "Content-Type": "application/json",
            },
            json={"q": query, "num": 5},
            timeout=DEFAULT_TIMEOUT,
        )
        if response.status_code != 200:
            _handle_status(query, response.status_code)
            return None
        content = _build_content(query, response.json())
        if not content:
            return None
        result = ResolvedResult(source="serper", content=content[:max_chars], query=query)
        _save_to_cache(query, "serper", result.to_dict())
        return result
    except (httpx.RequestError, OSError, TimeoutError) as e:
        record_failure(classify_exception("serper", e))
        logger.warning("Serper resolution failed: %s: %s", type(e).__name__, e)
        return None
