"""
Exa provider implementation.
"""

import asyncio
import json
import logging
import os

import httpx

from scripts.constants import EXA_RESULTS, MAX_CHARS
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


def _get_result_text(r: object) -> str | None:
    highlight = getattr(r, "highlight", None)
    if highlight:
        return str(highlight)
    highlights = getattr(r, "highlights", None)
    if highlights:
        return highlights[0] if isinstance(highlights, list) else str(highlights)
    text = getattr(r, "text", None)
    return str(text) if text else None


async def resolve_with_exa_mcp_async(
    query: str, max_chars: int = MAX_CHARS
) -> ResolvedResult | None:
    """Async version of Exa MCP resolver using httpx."""
    cached = _get_from_cache(query, "exa_mcp")
    if cached:
        return ResolvedResult(**cached)
    from scripts.providers import _is_rate_limited

    if _is_rate_limited("exa_mcp"):
        fail("exa_mcp", ProviderErrorKind.RATE_LIMITED, "cooldown active")
        return None
    try:
        mcp_request = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": "web_search_exa", "arguments": {"query": query, "numResults": 8}},
        }
        client = await get_async_client()
        response = await client.post(
            "https://mcp.exa.ai/mcp",
            json=mcp_request,
            headers={"Accept": "application/json, text/event-stream"},
            timeout=25,
        )
        if response.status_code != 200:
            failure = classify_http_status(
                "exa_mcp",
                response.status_code,
                f"HTTP {response.status_code} for query: {query}",
            )
            record_failure(failure)
            logger.warning("Exa MCP failed (%s): %s", failure.kind.value, failure.detail)
            return None
        for line in response.text.split("\n"):
            if line.startswith("data: "):
                data = json.loads(line[6:])
                if data.get("result") and data["result"].get("content"):
                    content = data["result"]["content"][0].get("text", "")
                    if not content:
                        fail(
                            "exa_mcp",
                            ProviderErrorKind.THIN_CONTENT,
                            f"empty content for query: {query}",
                            log_level=logging.WARNING,
                        )
                        return None
                    result = ResolvedResult(
                        source="exa_mcp", content=content[:max_chars], query=query
                    )
                    _save_to_cache(query, "exa_mcp", result.to_dict())
                    return result
        fail(
            "exa_mcp",
            ProviderErrorKind.NOT_FOUND,
            f"no usable content for query: {query}",
            log_level=logging.WARNING,
        )
    except json.JSONDecodeError as e:
        failure = classify_exception("exa_mcp", e)
        record_failure(failure)
        logger.warning("Exa MCP failed (%s): %s", failure.kind.value, failure.detail)
    except httpx.RequestError as e:
        failure = classify_exception("exa_mcp", e)
        record_failure(failure)
        logger.warning("Exa MCP failed (%s): %s", failure.kind.value, failure.detail)
    return None


async def resolve_with_exa_async(query: str, max_chars: int = MAX_CHARS) -> ResolvedResult | None:
    """Async version of Exa resolver."""
    cached = _get_from_cache(query, "exa")
    if cached:
        return ResolvedResult(**cached)
    api_key = os.getenv("EXA_API_KEY")
    if not api_key:
        fail("exa", ProviderErrorKind.NO_KEY, "no API key")
        return None
    from scripts.providers import _is_rate_limited, _set_rate_limit

    if _is_rate_limited("exa"):
        fail("exa", ProviderErrorKind.RATE_LIMITED, "cooldown active")
        return None
    try:
        from exa_py import Exa

        def _sync_search():
            client = Exa(api_key)
            return client.search_and_contents(
                query, use_autoprompt=True, highlights=True, num_results=EXA_RESULTS
            )

        from scripts.utils.thread_pool import get_shared_pool

        loop = asyncio.get_event_loop()
        res = await loop.run_in_executor(get_shared_pool(), _sync_search)
        if not res or not res.results:
            fail(
                "exa",
                ProviderErrorKind.NOT_FOUND,
                f"no results for query: {query}",
                log_level=logging.WARNING,
            )
            return None
        extracted = [_get_result_text(r) for r in res.results]
        content = "\n\n---\n\n".join([t for t in extracted if t])
        if not content:
            fail(
                "exa",
                ProviderErrorKind.THIN_CONTENT,
                f"empty content for query: {query}",
                log_level=logging.WARNING,
            )
            return None
        result = ResolvedResult(source="exa", content=content[:max_chars], query=query)
        _save_to_cache(query, "exa", result.to_dict())
        return result
    except Exception as e:  # noqa: BLE001 — classified, not swallowed
        status = getattr(e, "status_code", None)
        if isinstance(status, int):
            failure = classify_http_status("exa", status, f"{type(e).__name__}: {e}")
        else:
            failure = classify_exception("exa", e)
        record_failure(failure)
        if failure.kind == ProviderErrorKind.RATE_LIMITED:
            _set_rate_limit("exa")
        logger.warning("Exa failed (%s): %s", failure.kind.value, failure.detail)
        return None


def resolve_with_exa_mcp(query: str, max_chars: int = MAX_CHARS) -> ResolvedResult | None:
    cached = _get_from_cache(query, "exa_mcp")
    if cached:
        return ResolvedResult(**cached)
    from scripts.providers import _is_rate_limited

    if _is_rate_limited("exa_mcp"):
        fail("exa_mcp", ProviderErrorKind.RATE_LIMITED, "cooldown active")
        return None
    try:
        mcp_request = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": "web_search_exa", "arguments": {"query": query, "numResults": 8}},
        }
        client = get_session()
        response = client.post(
            "https://mcp.exa.ai/mcp",
            json=mcp_request,
            headers={"Accept": "application/json, text/event-stream"},
            timeout=25,
        )
        if response.status_code != 200:
            failure = classify_http_status(
                "exa_mcp",
                response.status_code,
                f"HTTP {response.status_code} for query: {query}",
            )
            record_failure(failure)
            logger.warning("Exa MCP failed (%s): %s", failure.kind.value, failure.detail)
            return None
        for line in response.text.split("\n"):
            if line.startswith("data: "):
                data = json.loads(line[6:])
                if data.get("result") and data["result"].get("content"):
                    content = data["result"]["content"][0].get("text", "")
                    if not content:
                        fail(
                            "exa_mcp",
                            ProviderErrorKind.THIN_CONTENT,
                            f"empty content for query: {query}",
                            log_level=logging.WARNING,
                        )
                        return None
                    result = ResolvedResult(
                        source="exa_mcp", content=content[:max_chars], query=query
                    )
                    _save_to_cache(query, "exa_mcp", result.to_dict())
                    return result
        fail(
            "exa_mcp",
            ProviderErrorKind.NOT_FOUND,
            f"no usable content for query: {query}",
            log_level=logging.WARNING,
        )
    except json.JSONDecodeError as e:
        failure = classify_exception("exa_mcp", e)
        record_failure(failure)
        logger.warning("Exa MCP failed (%s): %s", failure.kind.value, failure.detail)
    except httpx.RequestError as e:
        failure = classify_exception("exa_mcp", e)
        record_failure(failure)
        logger.warning("Exa MCP failed (%s): %s", failure.kind.value, failure.detail)
    return None


def resolve_with_exa(query: str, max_chars: int = MAX_CHARS) -> ResolvedResult | None:
    cached = _get_from_cache(query, "exa")
    if cached:
        return ResolvedResult(**cached)
    api_key = os.getenv("EXA_API_KEY")
    if not api_key:
        fail("exa", ProviderErrorKind.NO_KEY, "no API key")
        return None
    from scripts.providers import _is_rate_limited, _set_rate_limit

    if _is_rate_limited("exa"):
        fail("exa", ProviderErrorKind.RATE_LIMITED, "cooldown active")
        return None
    try:
        from exa_py import Exa

        client = Exa(api_key)
        res = client.search_and_contents(
            query, use_autoprompt=True, highlights=True, num_results=EXA_RESULTS
        )
        if not res or not res.results:
            fail(
                "exa",
                ProviderErrorKind.NOT_FOUND,
                f"no results for query: {query}",
                log_level=logging.WARNING,
            )
            return None
        extracted = [_get_result_text(r) for r in res.results]
        content = "\n\n---\n\n".join([t for t in extracted if t])
        if not content:
            fail(
                "exa",
                ProviderErrorKind.THIN_CONTENT,
                f"empty content for query: {query}",
                log_level=logging.WARNING,
            )
            return None
        result = ResolvedResult(source="exa", content=content[:max_chars], query=query)
        _save_to_cache(query, "exa", result.to_dict())
        return result
    except Exception as e:  # noqa: BLE001 — classified, not swallowed
        status = getattr(e, "status_code", None)
        if isinstance(status, int):
            failure = classify_http_status("exa", status, f"{type(e).__name__}: {e}")
        else:
            failure = classify_exception("exa", e)
        record_failure(failure)
        if failure.kind == ProviderErrorKind.RATE_LIMITED:
            _set_rate_limit("exa")
        logger.warning("Exa failed (%s): %s", failure.kind.value, failure.detail)
        return None
