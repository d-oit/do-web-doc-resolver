"""
Mistral provider implementation.

Web search and URL extraction require structured retrieval evidence from
Mistral's Conversations API (a web_search tool execution plus tool_reference
chunks). A plain chat completion, or generated links in text, never counts as
grounded page content.
"""

import asyncio
import logging
import os
from typing import Any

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

WEB_SEARCH_TOOLS = [{"type": "web_search"}]


def _field(obj: Any, name: str, default: Any = None) -> Any:
    if isinstance(obj, dict):
        return obj.get(name, default)
    return getattr(obj, name, default)


def _is_http_url(value: Any) -> bool:
    return isinstance(value, str) and value.lower().startswith(("http://", "https://"))


def _page_identity(raw: str) -> str | None:
    from urllib.parse import urlparse

    try:
        parsed = urlparse(raw)
    except ValueError:
        return None
    if parsed.scheme.lower() not in ("http", "https") or not parsed.hostname:
        return None
    host = parsed.hostname.lower()
    if host.startswith("www."):
        host = host[4:]
    port = f":{parsed.port}" if parsed.port else ""
    path = parsed.path.rstrip("/") or "/"
    return f"{host}{port}{path}"


def _is_web_search_reference(reference: dict[str, Any]) -> bool:
    tool = reference.get("tool")
    return not isinstance(tool, str) or tool.lower().startswith("web_search")


def collect_conversation_evidence(outputs: Any) -> dict[str, Any]:
    """Extract answer text, source references, and search-tool evidence."""
    text_parts: list[str] = []
    references: list[dict[str, Any]] = []
    seen: set[str] = set()
    search_executed = False

    entries = outputs if isinstance(outputs, (list, tuple)) else []
    for entry in entries:
        entry_type = _field(entry, "type")
        if entry_type == "tool.execution":
            name = _field(entry, "name")
            if isinstance(name, str) and name.lower().startswith("web_search"):
                search_executed = True
            continue
        if entry_type not in (None, "message.output"):
            continue

        content = _field(entry, "content")
        if isinstance(content, str):
            text_parts.append(content)
            continue
        if not isinstance(content, list):
            continue
        for chunk in content:
            if isinstance(chunk, str):
                text_parts.append(chunk)
                continue
            chunk_type = _field(chunk, "type")
            if chunk_type == "tool_reference":
                url = _field(chunk, "url")
                if _is_http_url(url) and url not in seen:
                    seen.add(url)
                    title = _field(chunk, "title")
                    tool = _field(chunk, "tool")
                    reference: dict[str, Any] = {
                        "title": title if isinstance(title, str) and title else url,
                        "url": url,
                    }
                    if isinstance(tool, str) and tool:
                        reference["tool"] = tool
                    references.append(reference)
            else:
                text = _field(chunk, "text")
                if isinstance(text, str):
                    text_parts.append(text)

    return {
        "text": "\n".join(text_parts).strip(),
        "references": references,
        "search_executed": search_executed,
    }


def _format_sources(references: list[dict[str, Any]]) -> str:
    if not references:
        return ""
    lines = ["Sources:"] + [f"- [{r['title']}]({r['url']})" for r in references]
    return "\n\n" + "\n".join(lines)


def _run_agent_conversation(client: Any, *, name: str, instructions: str, inputs: str) -> list[Any]:
    agent = client.beta.agents.create(
        model="mistral-small-latest",
        name=name,
        instructions=instructions,
        tools=WEB_SEARCH_TOOLS,
    )
    try:
        result = client.beta.conversations.start(agent_id=agent.id, inputs=inputs)
        outputs = _field(result, "outputs", [])
        return outputs if isinstance(outputs, list) else []
    finally:
        try:
            client.beta.agents.delete(agent_id=agent.id)
        except Exception as e:
            logger.warning("Mistral agent cleanup failed: %s", e)


def _search_result_from_outputs(
    query: str, outputs: list[Any], max_chars: int
) -> ResolvedResult | None:
    evidence = collect_conversation_evidence(outputs)
    if not evidence["text"]:
        fail(
            "mistral_websearch",
            ProviderErrorKind.THIN_CONTENT,
            f"websearch empty content for query: {query}",
            log_level=logging.WARNING,
        )
        return None
    references = [r for r in evidence["references"] if _is_web_search_reference(r)]
    if not evidence["search_executed"] or not references:
        fail(
            "mistral_websearch",
            ProviderErrorKind.THIN_CONTENT,
            f"websearch no retrieval evidence for query: {query}",
            log_level=logging.WARNING,
        )
        return None
    content = evidence["text"] + _format_sources(references)
    return ResolvedResult(
        source="mistral-websearch",
        content=content[:max_chars],
        query=query,
        url=references[0]["url"],
        validated_links=[r["url"] for r in references],
        metadata={"references": references},
    )


def _browser_result_from_outputs(
    url: str, outputs: list[Any], max_chars: int
) -> ResolvedResult | None:
    evidence = collect_conversation_evidence(outputs)
    if not evidence["text"]:
        fail(
            "mistral_browser",
            ProviderErrorKind.THIN_CONTENT,
            f"browser empty content for URL: {url}",
            log_level=logging.WARNING,
        )
        return None
    target = _page_identity(url)
    matching = [
        r
        for r in evidence["references"]
        if _is_web_search_reference(r) and target and _page_identity(r["url"]) == target
    ]
    if not evidence["search_executed"] or not matching:
        fail(
            "mistral_browser",
            ProviderErrorKind.THIN_CONTENT,
            f"browser no matching page evidence for URL: {url}",
            log_level=logging.WARNING,
        )
        return None
    content = evidence["text"] + _format_sources(matching)
    return ResolvedResult(
        source="mistral-browser",
        content=content[:max_chars],
        url=url,
        validated_links=[r["url"] for r in matching],
        metadata={"references": matching},
    )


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
            return _run_agent_conversation(
                client,
                name="url-extractor",
                instructions="Extract and summarize content from web pages. Return clean markdown.",
                inputs=f"Extract the main content from this URL and return it as markdown: {url}",
            )

        from scripts.utils.thread_pool import get_shared_pool

        loop = asyncio.get_event_loop()
        outputs = await loop.run_in_executor(get_shared_pool(), _sync_extract)
        resolved = _browser_result_from_outputs(url, outputs, max_chars)
        if resolved is None:
            return None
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

        def _sync_search():
            client = Mistral(api_key=api_key)
            return _run_agent_conversation(
                client,
                name="web-searcher",
                instructions="Search the web and answer with concise markdown. Cite retrieved sources.",
                inputs=f"Research this topic and provide comprehensive, well-sourced information as markdown: {query}",
            )

        from scripts.utils.thread_pool import get_shared_pool

        loop = asyncio.get_event_loop()
        outputs = await loop.run_in_executor(get_shared_pool(), _sync_search)
        result = _search_result_from_outputs(query, outputs, max_chars)
        if result is None:
            return None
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
        outputs = _run_agent_conversation(
            client,
            name="url-extractor",
            instructions="Extract and summarize content from web pages. Return clean markdown.",
            inputs=f"Extract the main content from this URL and return it as markdown: {url}",
        )
        resolved = _browser_result_from_outputs(url, outputs, max_chars)
        if resolved is None:
            return None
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

        client = Mistral(api_key=api_key)
        outputs = _run_agent_conversation(
            client,
            name="web-searcher",
            instructions="Search the web and answer with concise markdown. Cite retrieved sources.",
            inputs=f"Research this topic and provide comprehensive, well-sourced information as markdown: {query}",
        )
        result = _search_result_from_outputs(query, outputs, max_chars)
        if result is None:
            return None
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
