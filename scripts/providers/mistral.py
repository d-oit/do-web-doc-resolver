"""
Mistral provider implementation.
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


async def resolve_with_mistral_browser_async(
    url: str, max_chars: int = MAX_CHARS
) -> ResolvedResult | None:
    """Async version of Mistral browser resolver."""
    if not async_is_safe_url(url):
        fail(
            "mistral_browser",
            ProviderErrorKind.SSRF_BLOCKED,
            f"SSRF blocked: {url}",
            log_level=logging.WARNING,
        )
        return None
    cached = _get_from_cache(url, "mistral_browser")
    if cached:
        return ResolvedResult(**cached)
    api_key = os.getenv("MISTRAL_API_KEY")
    if not api_key:
        fail("mistral_browser", ProviderErrorKind.NO_KEY, "browser: no API key")
        return None
    from scripts.providers import _is_rate_limited, _set_rate_limit

    if _is_rate_limited("mistral"):
        fail("mistral_browser", ProviderErrorKind.RATE_LIMITED, "browser cooldown active")
        return None
    try:
        from mistralai.client import Mistral

        def _sync_extract():
            client = Mistral(api_key=api_key)
            agent = client.beta.agents.create(
                model="mistral-small-latest",
                name="url-extractor",
                instructions="Extract and summarize content from web pages. Return clean markdown.",
                tools=[{"type": "web_search"}],  # type: ignore[arg-type]
            )
            try:
                result = client.beta.conversations.start(
                    agent_id=agent.id,
                    inputs=f"Extract the main content from this URL and return it as markdown: {url}",
                )
                content = ""
                for entry in result.outputs:
                    if hasattr(entry, "content") and entry.content is not None:
                        if isinstance(entry.content, str):
                            content += entry.content
                        elif isinstance(entry.content, list):
                            for chunk in entry.content:
                                if hasattr(chunk, "text") and chunk.text:
                                    content += chunk.text
                                elif isinstance(chunk, str):
                                    content += chunk
                return content
            finally:
                try:
                    client.beta.agents.delete(agent_id=agent.id)
                except Exception as e:
                    logger.warning("Mistral browser agent cleanup failed: %s", e)

        from scripts.utils.thread_pool import get_shared_pool

        loop = asyncio.get_event_loop()
        content = await loop.run_in_executor(get_shared_pool(), _sync_extract)
        if not content:
            fail(
                "mistral_browser",
                ProviderErrorKind.THIN_CONTENT,
                f"browser empty content for URL: {url}",
                log_level=logging.WARNING,
            )
            return None

        resolved = ResolvedResult(source="mistral-browser", content=content[:max_chars], url=url)
        _save_to_cache(url, "mistral_browser", resolved.to_dict())
        return resolved
    except Exception as e:  # noqa: BLE001 — classified, not swallowed
        status = getattr(e, "status_code", None)
        if isinstance(status, int):
            failure = classify_http_status("mistral_browser", status, f"{type(e).__name__}: {e}")
        else:
            failure = classify_exception("mistral_browser", e)
        record_failure(failure)
        if failure.kind == ProviderErrorKind.RATE_LIMITED:
            _set_rate_limit("mistral")
        logger.warning("Mistral browser failed (%s): %s", failure.kind.value, failure.detail)
        return None


async def resolve_with_mistral_websearch_async(
    query: str, max_chars: int = MAX_CHARS
) -> ResolvedResult | None:
    """Async version of Mistral websearch resolver."""
    cached = _get_from_cache(query, "mistral_websearch")
    if cached:
        return ResolvedResult(**cached)
    api_key = os.getenv("MISTRAL_API_KEY")
    if not api_key:
        fail("mistral_websearch", ProviderErrorKind.NO_KEY, "websearch: no API key")
        return None
    from scripts.providers import _is_rate_limited, _set_rate_limit

    if _is_rate_limited("mistral"):
        fail("mistral_websearch", ProviderErrorKind.RATE_LIMITED, "websearch cooldown active")
        return None
    try:
        from mistralai.client import Mistral
        from mistralai.client.models import UserMessage

        def _sync_search():
            client = Mistral(api_key=api_key)
            return client.chat.complete(
                model="mistral-small-latest",
                messages=[UserMessage(content=f"Search: {query}")],  # type: ignore[arg-type]
            )

        from scripts.utils.thread_pool import get_shared_pool

        loop = asyncio.get_event_loop()
        resp = await loop.run_in_executor(get_shared_pool(), _sync_search)
        content = ""
        if resp.choices and resp.choices[0].message and resp.choices[0].message.content:
            msg_content = resp.choices[0].message.content
            if isinstance(msg_content, str):
                content = msg_content
            elif isinstance(msg_content, list):
                for chunk in msg_content:
                    if hasattr(chunk, "text") and chunk.text:
                        content += chunk.text
                    elif isinstance(chunk, str):
                        content += chunk
        if not content:
            fail(
                "mistral_websearch",
                ProviderErrorKind.THIN_CONTENT,
                f"websearch empty content for query: {query}",
                log_level=logging.WARNING,
            )
            return None
        result = ResolvedResult(
            source="mistral-websearch", content=content[:max_chars], query=query
        )
        _save_to_cache(query, "mistral_websearch", result.to_dict())
        return result
    except Exception as e:  # noqa: BLE001 — classified, not swallowed
        status = getattr(e, "status_code", None)
        if isinstance(status, int):
            failure = classify_http_status("mistral_websearch", status, f"{type(e).__name__}: {e}")
        else:
            failure = classify_exception("mistral_websearch", e)
        record_failure(failure)
        if failure.kind == ProviderErrorKind.RATE_LIMITED:
            _set_rate_limit("mistral")
        logger.warning("Mistral websearch failed (%s): %s", failure.kind.value, failure.detail)
        return None


def resolve_with_mistral_browser(url: str, max_chars: int = MAX_CHARS) -> ResolvedResult | None:
    if not is_safe_url(url):
        fail(
            "mistral_browser",
            ProviderErrorKind.SSRF_BLOCKED,
            f"SSRF blocked: {url}",
            log_level=logging.WARNING,
        )
        return None
    cached = _get_from_cache(url, "mistral_browser")
    if cached:
        return ResolvedResult(**cached)
    api_key = os.getenv("MISTRAL_API_KEY")
    if not api_key:
        fail("mistral_browser", ProviderErrorKind.NO_KEY, "browser: no API key")
        return None
    from scripts.providers import _is_rate_limited, _set_rate_limit

    if _is_rate_limited("mistral"):
        fail("mistral_browser", ProviderErrorKind.RATE_LIMITED, "browser cooldown active")
        return None
    try:
        from mistralai.client import Mistral

        client = Mistral(api_key=api_key)

        # Create an agent with web_search tool
        agent = client.beta.agents.create(
            model="mistral-small-latest",
            name="url-extractor",
            instructions="Extract and summarize content from web pages. Return clean markdown.",
            tools=[{"type": "web_search"}],  # type: ignore[arg-type]
        )

        try:
            # Start conversation to extract the URL
            result = client.beta.conversations.start(
                agent_id=agent.id,
                inputs=f"Extract the main content from this URL and return it as markdown: {url}",
            )

            content = ""
            for entry in result.outputs:
                if hasattr(entry, "content") and entry.content is not None:
                    # In newer mistralai, content might be a list of chunks
                    if isinstance(entry.content, str):
                        content += entry.content
                    elif isinstance(entry.content, list):
                        for chunk in entry.content:
                            if hasattr(chunk, "text") and chunk.text:
                                content += chunk.text
                            elif isinstance(chunk, str):
                                content += chunk

            if not content:
                fail(
                    "mistral_browser",
                    ProviderErrorKind.THIN_CONTENT,
                    f"browser empty content for URL: {url}",
                    log_level=logging.WARNING,
                )
                return None

            resolved = ResolvedResult(
                source="mistral-browser", content=content[:max_chars], url=url
            )
            _save_to_cache(url, "mistral_browser", resolved.to_dict())
            return resolved
        finally:
            # Clean up the agent
            try:
                client.beta.agents.delete(agent_id=agent.id)
            except Exception as e:
                logger.warning("Mistral browser agent cleanup failed: %s", e)
    except Exception as e:  # noqa: BLE001 — classified, not swallowed
        status = getattr(e, "status_code", None)
        if isinstance(status, int):
            failure = classify_http_status("mistral_browser", status, f"{type(e).__name__}: {e}")
        else:
            failure = classify_exception("mistral_browser", e)
        record_failure(failure)
        if failure.kind == ProviderErrorKind.RATE_LIMITED:
            _set_rate_limit("mistral")
        logger.warning("Mistral browser failed (%s): %s", failure.kind.value, failure.detail)
        return None


def resolve_with_mistral_websearch(query: str, max_chars: int = MAX_CHARS) -> ResolvedResult | None:
    cached = _get_from_cache(query, "mistral_websearch")
    if cached:
        return ResolvedResult(**cached)
    api_key = os.getenv("MISTRAL_API_KEY")
    if not api_key:
        fail("mistral_websearch", ProviderErrorKind.NO_KEY, "websearch: no API key")
        return None
    from scripts.providers import _is_rate_limited, _set_rate_limit

    if _is_rate_limited("mistral"):
        fail("mistral_websearch", ProviderErrorKind.RATE_LIMITED, "websearch cooldown active")
        return None
    try:
        from mistralai.client import Mistral
        from mistralai.client.models import UserMessage

        client = Mistral(api_key=api_key)
        resp = client.chat.complete(
            model="mistral-small-latest",
            messages=[UserMessage(content=f"Search: {query}")],  # type: ignore[arg-type]
        )
        content = ""
        if resp.choices and resp.choices[0].message and resp.choices[0].message.content:
            msg_content = resp.choices[0].message.content
            if isinstance(msg_content, str):
                content = msg_content
            elif isinstance(msg_content, list):
                # Handle list of chunks if necessary
                for chunk in msg_content:
                    if hasattr(chunk, "text") and chunk.text:
                        content += chunk.text
                    elif isinstance(chunk, str):
                        content += chunk
        if not content:
            fail(
                "mistral_websearch",
                ProviderErrorKind.THIN_CONTENT,
                f"websearch empty content for query: {query}",
                log_level=logging.WARNING,
            )
            return None
        result = ResolvedResult(
            source="mistral-websearch", content=content[:max_chars], query=query
        )
        _save_to_cache(query, "mistral_websearch", result.to_dict())
        return result
    except Exception as e:  # noqa: BLE001 — classified, not swallowed
        status = getattr(e, "status_code", None)
        if isinstance(status, int):
            failure = classify_http_status("mistral_websearch", status, f"{type(e).__name__}: {e}")
        else:
            failure = classify_exception("mistral_websearch", e)
        record_failure(failure)
        if failure.kind == ProviderErrorKind.RATE_LIMITED:
            _set_rate_limit("mistral")
        logger.warning("Mistral websearch failed (%s): %s", failure.kind.value, failure.detail)
        return None
