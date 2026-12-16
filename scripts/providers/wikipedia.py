"""Wikipedia search provider implementation.

Uses the MediaWiki Action API (CirrusSearch) on en.wikipedia.org. The API is
free and needs no key, so this provider is an always-available fallback when
keyed search providers (DuckDuckGo, Serper) are unstable.
"""

import html
import logging
import re
from urllib.parse import quote

import httpx

from scripts.constants import DEFAULT_TIMEOUT, MAX_CHARS, WIKIPEDIA_RESULTS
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

WIKIPEDIA_API_URL = "https://en.wikipedia.org/w/api.php"
WIKIPEDIA_ARTICLE_URL = "https://en.wikipedia.org/wiki/"

_TAG_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"\s+")


def _clean_snippet(snippet: str) -> str:
    text = _TAG_RE.sub("", snippet or "")
    text = html.unescape(text)
    return _WS_RE.sub(" ", text).strip()


def _article_url(title: str) -> str:
    return WIKIPEDIA_ARTICLE_URL + quote(title.replace(" ", "_"))


def _build_content(query: str, data: dict) -> str | None:
    search = (data.get("query") or {}).get("search") or []
    if not search:
        fail(
            "wikipedia",
            ProviderErrorKind.NOT_FOUND,
            f"no results for query: {query}",
            log_level=logging.WARNING,
        )
        return None
    parts = []
    for r in search:
        title = (r.get("title") or "").strip()
        if not title:
            continue
        url = _article_url(title)
        snippet = _clean_snippet(r.get("snippet") or "")
        if snippet:
            parts.append(f"## {title}\n\n{snippet}\n\n[{url}]({url})")
        else:
            parts.append(f"## {title}\n\n[{url}]({url})")
    if not parts:
        fail(
            "wikipedia",
            ProviderErrorKind.THIN_CONTENT,
            f"no usable snippets for query: {query}",
            log_level=logging.WARNING,
        )
        return None
    return "\n\n---\n\n".join(parts)


def _handle_status(query: str, status: int) -> None:
    from scripts.providers import _set_rate_limit

    failure = classify_http_status("wikipedia", status, f"HTTP {status} for query: {query}")
    record_failure(failure)
    if failure.kind == ProviderErrorKind.RATE_LIMITED:
        logger.warning("Wikipedia rate limited — setting cooldown")
        _set_rate_limit("wikipedia", 3600)
    else:
        logger.warning("Wikipedia HTTP %s for query: %s", status, query)


def resolve_with_wikipedia(query: str, max_chars: int = MAX_CHARS) -> ResolvedResult | None:
    """Search Wikipedia through the keyless MediaWiki Action API."""
    cached = _get_from_cache(query, "wikipedia")
    if cached:
        return ResolvedResult(**cached)
    from scripts.providers import _is_rate_limited

    if _is_rate_limited("wikipedia"):
        fail("wikipedia", ProviderErrorKind.RATE_LIMITED, "cooldown active")
        return None
    try:
        response = get_session().get(
            WIKIPEDIA_API_URL,
            headers={"Accept": "application/json"},
            params={
                "action": "query",
                "list": "search",
                "srsearch": query,
                "srlimit": WIKIPEDIA_RESULTS,
                "srprop": "snippet",
                "format": "json",
                "formatversion": 2,
            },
            timeout=DEFAULT_TIMEOUT,
        )
        if response.status_code != 200:
            _handle_status(query, response.status_code)
            return None
        content = _build_content(query, response.json())
        if not content:
            return None
        result = ResolvedResult(source="wikipedia", content=content[:max_chars], query=query)
        _save_to_cache(query, "wikipedia", result.to_dict())
        return result
    except (httpx.RequestError, OSError, TimeoutError, ValueError) as e:
        record_failure(classify_exception("wikipedia", e))
        logger.warning("Wikipedia resolution failed: %s: %s", type(e).__name__, e)
        return None
