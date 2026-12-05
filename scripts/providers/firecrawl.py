"""
Firecrawl provider implementation.
"""

import asyncio
import logging
import os

from scripts.constants import MAX_CHARS
from scripts.models import ResolvedResult
from scripts.providers.errors import (
    ProviderErrorKind,
    classify_exception,
    classify_http_status,
    fail,
    record_failure,
)
from scripts.utils import _get_from_cache, _save_to_cache, is_safe_url
from scripts.utils.async_http import is_safe_url as async_is_safe_url

logger = logging.getLogger(__name__)


async def resolve_with_firecrawl_async(
    url: str, max_chars: int = MAX_CHARS
) -> ResolvedResult | None:
    """Async version of Firecrawl resolver."""
    if not async_is_safe_url(url):
        fail(
            "firecrawl",
            ProviderErrorKind.SSRF_BLOCKED,
            f"SSRF blocked: {url}",
            log_level=logging.WARNING,
        )
        return None
    cached = _get_from_cache(url, "firecrawl")
    if cached:
        return ResolvedResult(**cached)
    api_key = os.getenv("FIRECRAWL_API_KEY")
    if not api_key:
        fail("firecrawl", ProviderErrorKind.NO_KEY, "no API key")
        return None
    from scripts.providers import _is_rate_limited, _set_rate_limit

    if _is_rate_limited("firecrawl"):
        fail("firecrawl", ProviderErrorKind.RATE_LIMITED, "cooldown active")
        return None
    try:
        from firecrawl import Firecrawl

        def _sync_scrape():
            app = Firecrawl(api_key=api_key)
            return app.scrape(url, formats=["markdown"])

        from scripts.utils.thread_pool import get_shared_pool

        loop = asyncio.get_event_loop()
        res = await loop.run_in_executor(get_shared_pool(), _sync_scrape)
        if not res or not hasattr(res, "markdown"):
            fail(
                "firecrawl",
                ProviderErrorKind.NOT_FOUND,
                f"no markdown for URL: {url}",
                log_level=logging.WARNING,
            )
            return None
        markdown = res.markdown
        if not markdown:
            fail(
                "firecrawl",
                ProviderErrorKind.THIN_CONTENT,
                f"empty markdown for URL: {url}",
                log_level=logging.WARNING,
            )
            return None
        result = ResolvedResult(source="firecrawl", content=markdown[:max_chars], url=url)
        _save_to_cache(url, "firecrawl", result.to_dict())
        return result
    except Exception as e:  # noqa: BLE001 — classified, not swallowed
        status = getattr(e, "status_code", None)
        if isinstance(status, int):
            failure = classify_http_status("firecrawl", status, f"{type(e).__name__}: {e}")
        else:
            failure = classify_exception("firecrawl", e)
        record_failure(failure)
        if failure.kind == ProviderErrorKind.RATE_LIMITED:
            _set_rate_limit("firecrawl")
        logger.warning("Firecrawl failed (%s): %s", failure.kind.value, failure.detail)
        return None


def resolve_with_firecrawl(url: str, max_chars: int = MAX_CHARS) -> ResolvedResult | None:
    if not is_safe_url(url):
        fail(
            "firecrawl",
            ProviderErrorKind.SSRF_BLOCKED,
            f"SSRF blocked: {url}",
            log_level=logging.WARNING,
        )
        return None
    cached = _get_from_cache(url, "firecrawl")
    if cached:
        return ResolvedResult(**cached)
    api_key = os.getenv("FIRECRAWL_API_KEY")
    if not api_key:
        fail("firecrawl", ProviderErrorKind.NO_KEY, "no API key")
        return None
    from scripts.providers import _is_rate_limited, _set_rate_limit

    if _is_rate_limited("firecrawl"):
        fail("firecrawl", ProviderErrorKind.RATE_LIMITED, "cooldown active")
        return None
    try:
        from firecrawl import Firecrawl

        app = Firecrawl(api_key=api_key)
        res = app.scrape(url, formats=["markdown"])
        if not res or not hasattr(res, "markdown"):
            fail(
                "firecrawl",
                ProviderErrorKind.NOT_FOUND,
                f"no markdown for URL: {url}",
                log_level=logging.WARNING,
            )
            return None
        markdown = res.markdown
        if not markdown:
            fail(
                "firecrawl",
                ProviderErrorKind.THIN_CONTENT,
                f"empty markdown for URL: {url}",
                log_level=logging.WARNING,
            )
            return None
        result = ResolvedResult(source="firecrawl", content=markdown[:max_chars], url=url)
        _save_to_cache(url, "firecrawl", result.to_dict())
        return result
    except Exception as e:  # noqa: BLE001 — classified, not swallowed
        status = getattr(e, "status_code", None)
        if isinstance(status, int):
            failure = classify_http_status("firecrawl", status, f"{type(e).__name__}: {e}")
        else:
            failure = classify_exception("firecrawl", e)
        record_failure(failure)
        if failure.kind == ProviderErrorKind.RATE_LIMITED:
            _set_rate_limit("firecrawl")
        logger.warning("Firecrawl failed (%s): %s", failure.kind.value, failure.detail)
        return None
