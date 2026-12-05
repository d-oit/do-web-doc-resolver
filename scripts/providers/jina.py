"""Jina provider implementation."""

import logging

import httpx

from scripts.constants import DEFAULT_TIMEOUT, MAX_CHARS, MIN_CHARS
from scripts.models import ResolvedResult
from scripts.providers.errors import (
    ProviderErrorKind,
    RetryableProviderError,
    classify_exception,
    classify_http_status,
    fail,
    peek_failure,
    record_failure,
    retry_transient,
)
from scripts.utils import _get_from_cache, _save_to_cache, get_session, is_safe_url
from scripts.utils.async_http import get_async_client
from scripts.utils.async_http import is_safe_url as async_is_safe_url

logger = logging.getLogger(__name__)


async def resolve_with_jina_async(url: str, max_chars: int = MAX_CHARS) -> ResolvedResult | None:
    """Async version of Jina resolver using httpx."""
    if not async_is_safe_url(url):
        fail(
            "jina",
            ProviderErrorKind.SSRF_BLOCKED,
            f"SSRF blocked: {url}",
            log_level=logging.WARNING,
        )
        return None
    cached = _get_from_cache(url, "jina")
    if cached:
        return ResolvedResult(**cached)
    from scripts.providers import _is_rate_limited, _set_rate_limit

    if _is_rate_limited("jina"):
        fail("jina", ProviderErrorKind.RATE_LIMITED, "cooldown active")
        return None
    try:
        client = await get_async_client()
        response = await client.get(
            f"https://r.jina.ai/{url}",
            timeout=DEFAULT_TIMEOUT,
            headers={"Accept": "text/markdown"},
        )
        if response.status_code != 200:
            failure = classify_http_status(
                "jina", response.status_code, f"HTTP {response.status_code} for {url}"
            )
            record_failure(failure)
            if failure.kind == ProviderErrorKind.RATE_LIMITED:
                _set_rate_limit("jina")
                logger.warning("Jina rate limited — setting cooldown")
            else:
                logger.warning("Jina %s for %s", failure.kind.value, url)
            return None
        content = response.text.strip()
        if len(content) < MIN_CHARS:
            fail(
                "jina",
                ProviderErrorKind.THIN_CONTENT,
                f"insufficient content ({len(content)} chars) for {url}",
                log_level=logging.WARNING,
            )
            return None
        result = ResolvedResult(source="jina", content=content[:max_chars], url=url)
        _save_to_cache(url, "jina", result.to_dict())
        return result
    except (httpx.RequestError, OSError, TimeoutError) as e:
        failure = classify_exception("jina", e)
        record_failure(failure)
        logger.warning("Jina resolution failed: %s: %s", type(e).__name__, e)
        return None


def _jina_sync_get(url: str, max_chars: int = MAX_CHARS) -> ResolvedResult | None:
    from scripts.providers import _is_rate_limited

    if _is_rate_limited("jina"):
        fail("jina", ProviderErrorKind.RATE_LIMITED, "cooldown active")
        return None
    client = get_session()
    response = client.get(
        f"https://r.jina.ai/{url}",
        timeout=DEFAULT_TIMEOUT,
        headers={"Accept": "text/markdown"},
    )
    if response.status_code != 200:
        failure = classify_http_status(
            "jina", response.status_code, f"HTTP {response.status_code} for {url}"
        )
        if failure.retryable:
            raise RetryableProviderError(failure)
        record_failure(failure)
        if failure.kind == ProviderErrorKind.AUTH:
            logger.warning("Jina auth error: HTTP %s for %s", response.status_code, url)
        else:
            logger.warning("Jina HTTP %s for %s", response.status_code, url)
        return None
    content = response.text.strip()
    if len(content) < MIN_CHARS:
        fail(
            "jina",
            ProviderErrorKind.THIN_CONTENT,
            f"insufficient content ({len(content)} chars) for {url}",
            log_level=logging.WARNING,
        )
        return None
    result = ResolvedResult(source="jina", content=content[:max_chars], url=url)
    _save_to_cache(url, "jina", result.to_dict())
    return result


def resolve_with_jina(url: str, max_chars: int = MAX_CHARS) -> ResolvedResult | None:
    """Sync version of Jina resolver using httpx (backward compatible)."""
    if not is_safe_url(url):
        fail(
            "jina",
            ProviderErrorKind.SSRF_BLOCKED,
            f"SSRF blocked: {url}",
            log_level=logging.WARNING,
        )
        return None
    cached = _get_from_cache(url, "jina")
    if cached:
        return ResolvedResult(**cached)
    import logging as _logging

    result = retry_transient(
        "jina", lambda: _jina_sync_get(url, max_chars), log_level=_logging.WARNING
    )
    if result is None:
        failure = peek_failure("jina")
        if failure is not None and failure.kind == ProviderErrorKind.RATE_LIMITED:
            from scripts.providers import _set_rate_limit

            logger.warning("Jina rate limited after bounded retries — setting cooldown")
            _set_rate_limit("jina")
        logger.debug("Jina sync resolve returned no result for %s", url)
    return result  # type: ignore[no-any-return]
