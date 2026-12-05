"""
Tavily provider implementation.
"""

import asyncio
import logging
import os

from scripts.constants import MAX_CHARS, TAVILY_RESULTS
from scripts.models import ResolvedResult
from scripts.providers.errors import (
    ProviderErrorKind,
    classify_exception,
    classify_http_status,
    fail,
    record_failure,
)
from scripts.utils import _get_from_cache, _save_to_cache

logger = logging.getLogger(__name__)


async def resolve_with_tavily_async(
    query: str, max_chars: int = MAX_CHARS
) -> ResolvedResult | None:
    """Async version of Tavily resolver."""
    cached = _get_from_cache(query, "tavily")
    if cached:
        return ResolvedResult(**cached)
    api_key = os.getenv("TAVILY_API_KEY")
    if not api_key:
        fail("tavily", ProviderErrorKind.NO_KEY, "no API key")
        return None
    from scripts.providers import _is_rate_limited, _set_rate_limit

    if _is_rate_limited("tavily"):
        fail("tavily", ProviderErrorKind.RATE_LIMITED, "cooldown active")
        return None
    try:
        from tavily import TavilyClient

        from scripts.utils.thread_pool import get_shared_pool

        def _sync_search():
            client = TavilyClient(api_key=api_key)
            return client.search(query, max_results=TAVILY_RESULTS)

        loop = asyncio.get_event_loop()
        res = await loop.run_in_executor(get_shared_pool(), _sync_search)
        if not res or not res.get("results"):
            fail(
                "tavily",
                ProviderErrorKind.NOT_FOUND,
                f"no results for query: {query}",
                log_level=logging.WARNING,
            )
            return None
        content = "\n\n---\n\n".join([f"## {r['title']}\n\n{r['content']}" for r in res["results"]])
        result = ResolvedResult(source="tavily", content=content[:max_chars], query=query)
        _save_to_cache(query, "tavily", result.to_dict())
        return result
    except Exception as e:  # noqa: BLE001 — classified, not swallowed
        status = getattr(e, "status_code", None)
        if isinstance(status, int):
            failure = classify_http_status("tavily", status, f"{type(e).__name__}: {e}")
        else:
            failure = classify_exception("tavily", e)
        record_failure(failure)
        if failure.kind == ProviderErrorKind.RATE_LIMITED:
            _set_rate_limit("tavily")
        logger.warning("Tavily failed (%s): %s", failure.kind.value, failure.detail)
        return None


def resolve_with_tavily(query: str, max_chars: int = MAX_CHARS) -> ResolvedResult | None:
    cached = _get_from_cache(query, "tavily")
    if cached:
        return ResolvedResult(**cached)
    api_key = os.getenv("TAVILY_API_KEY")
    if not api_key:
        fail("tavily", ProviderErrorKind.NO_KEY, "no API key")
        return None
    from scripts.providers import _is_rate_limited, _set_rate_limit

    if _is_rate_limited("tavily"):
        fail("tavily", ProviderErrorKind.RATE_LIMITED, "cooldown active")
        return None
    try:
        from tavily import TavilyClient

        client = TavilyClient(api_key=api_key)
        res = client.search(query, max_results=TAVILY_RESULTS)
        if not res or not res.get("results"):
            fail(
                "tavily",
                ProviderErrorKind.NOT_FOUND,
                f"no results for query: {query}",
                log_level=logging.WARNING,
            )
            return None
        content = "\n\n---\n\n".join([f"## {r['title']}\n\n{r['content']}" for r in res["results"]])
        result = ResolvedResult(source="tavily", content=content[:max_chars], query=query)
        _save_to_cache(query, "tavily", result.to_dict())
        return result
    except Exception as e:  # noqa: BLE001 — classified, not swallowed
        status = getattr(e, "status_code", None)
        if isinstance(status, int):
            failure = classify_http_status("tavily", status, f"{type(e).__name__}: {e}")
        else:
            failure = classify_exception("tavily", e)
        record_failure(failure)
        if failure.kind == ProviderErrorKind.RATE_LIMITED:
            _set_rate_limit("tavily")
        logger.warning("Tavily failed (%s): %s", failure.kind.value, failure.detail)
        return None
