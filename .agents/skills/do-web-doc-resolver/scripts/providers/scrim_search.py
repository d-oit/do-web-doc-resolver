"""Scrim-backed free web search: render search engine pages with Scrim, no API keys or LLM.

Scrim is a local headless browser (https://github.com/d-oit/scrim) that runs only inside
the fail-closed sandbox in ``scripts/sandbox`` (ADR-019). This module turns its rendered
output for a search engine's HTML results page into Markdown, giving the query cascade a
free search provider that does not depend on the Jina Reader proxy or any LLM API.

DuckDuckGo HTML is the primary engine (``html.duckduckgo.com/html/?q=...``) and
DuckDuckGo Lite is the fallback (``lite.duckduckgo.com/lite/?q=...``). Both were verified
against Scrim v0.3.1: each renders ten results in under a second and the formatted output
scores acceptable under ``scripts.quality.score_content``.
"""

from __future__ import annotations

import asyncio
import logging
import time
from html.parser import HTMLParser
from urllib.parse import parse_qs, quote_plus, urlparse

from scripts.constants import MAX_CHARS, MIN_CHARS
from scripts.models import ResolvedResult
from scripts.providers.errors import ProviderErrorKind, fail
from scripts.providers.scrim import (
    SCRIM_MAX_OUTPUT_BYTES,
    SCRIM_TIMEOUT_SECONDS,
    scrim_enabled,
)
from scripts.sandbox.runner import SandboxUnavailable, run_scrim
from scripts.utils import _get_from_cache, _save_to_cache

logger = logging.getLogger(__name__)

PROVIDER_NAME = "scrim_search"

#: Search engines tried in order, as (name, URL template). Templates take the query.
SEARCH_ENGINES: tuple[tuple[str, str], ...] = (
    ("duckduckgo_html", "https://html.duckduckgo.com/html/?q={query}"),
    ("duckduckgo_lite", "https://lite.duckduckgo.com/lite/?q={query}"),
)


class _DuckDuckGoHTMLParser(HTMLParser):
    """Extract (title, url, snippet) from DuckDuckGo HTML and Lite result markup."""

    def __init__(self) -> None:
        super().__init__()
        self.results: list[dict[str, str]] = []
        self._result: dict[str, str] | None = None
        self._capture: str | None = None
        self._chunks: list[str] = []
        self._capture_tag = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr = {name: value or "" for name, value in attrs}
        cls = attr.get("class", "")
        if tag == "a" and ("result__a" in cls or "result-link" in cls):
            href = _decode_ddg_url(attr.get("href", ""))
            if href:
                self._result = {"title": "", "url": href, "snippet": ""}
                self.results.append(self._result)
                self._capture = "title"
                self._capture_tag = "a"
                self._chunks = []
        elif self._result is not None and ("result__snippet" in cls or "result-snippet" in cls):
            self._capture = "snippet"
            self._capture_tag = tag
            self._chunks = []

    def handle_data(self, data: str) -> None:
        if self._capture is not None:
            self._chunks.append(data)

    def handle_endtag(self, tag: str) -> None:
        if self._capture is None or tag != self._capture_tag or self._result is None:
            return
        value = " ".join("".join(self._chunks).split())
        self._result[self._capture] = value
        self._capture = None
        self._chunks = []


def _decode_ddg_url(raw: str) -> str:
    """Decode a DuckDuckGo redirect link to the destination, or pass a direct URL through."""
    if not raw:
        return ""
    parsed = urlparse(raw)
    host = (parsed.hostname or "").lower()
    is_duckduckgo = host == "duckduckgo.com" or host.endswith(".duckduckgo.com")
    if is_duckduckgo and parsed.path.startswith("/l/"):
        # parse_qs already percent-decodes the uddg value; decoding again corrupts links.
        uddg = parse_qs(parsed.query).get("uddg")
        return uddg[0] if uddg else ""
    if raw.startswith("http://") or raw.startswith("https://"):
        return raw
    return ""


def parse_ddg_html(html: str) -> list[dict[str, str]]:
    """Extract results from DuckDuckGo HTML or Lite markup."""
    parser = _DuckDuckGoHTMLParser()
    parser.feed(html)
    return [item for item in parser.results if item.get("title")]


def format_search_markdown(results: list[dict[str, str]]) -> str:
    """Render extracted search results as the Markdown shape the query cascade uses."""
    parts: list[str] = []
    for item in results:
        title = item.get("title", "").strip()
        url = item.get("url", "").strip()
        snippet = item.get("snippet", "").strip()
        if not title:
            continue
        block = f"## {title}\n\n"
        if snippet:
            block += f"{snippet}\n\n"
        if url:
            block += f"[{url}]({url})"
        parts.append(block.rstrip())
    return "\n\n---\n\n".join(parts)


def _search_one_engine(template: str, query: str) -> list[dict[str, str]]:
    url = template.format(query=quote_plus(query))
    timeout = min(SCRIM_TIMEOUT_SECONDS, 20.0)
    output = run_scrim(
        ["fetch", url, "--dump", "html"],
        timeout=timeout,
        max_output_bytes=SCRIM_MAX_OUTPUT_BYTES,
    )
    return parse_ddg_html(output)


def resolve_with_scrim_search(query: str, max_chars: int = MAX_CHARS) -> ResolvedResult | None:
    """Search the web by rendering search engine pages with Scrim in the sandbox."""
    if not scrim_enabled():
        logger.debug("Scrim search disabled (set DO_WDR_SCRIM_ENABLED=1 to opt in)")
        fail(PROVIDER_NAME, ProviderErrorKind.NO_KEY, "DO_WDR_SCRIM_ENABLED is not set")
        return None

    cached = _get_from_cache(query, PROVIDER_NAME)
    if cached:
        return ResolvedResult(**cached)

    start = time.monotonic()
    collected: list[dict[str, str]] = []
    seen_urls: set[str] = set()
    engines_tried: list[str] = []
    for engine, template in SEARCH_ENGINES:
        engines_tried.append(engine)
        try:
            results = _search_one_engine(template, query)
        except SandboxUnavailable as exc:
            logger.warning("Scrim search skipped: sandbox unavailable (%s)", exc)
            fail(PROVIDER_NAME, ProviderErrorKind.NO_KEY, str(exc))
            return None
        except (RuntimeError, OSError, TimeoutError) as exc:
            logger.warning("Scrim search failed on %s: %s: %s", engine, type(exc).__name__, exc)
            continue
        for item in results:
            url = item.get("url", "")
            if not url or url in seen_urls:
                continue
            seen_urls.add(url)
            collected.append(item)
        if collected:
            logger.debug("Scrim search: %s returned %s results", engine, len(results))
            break

    content = format_search_markdown(collected)
    if len(content) < MIN_CHARS:
        logger.warning(
            "Scrim search returned insufficient content (%s chars) for %s",
            len(content),
            query,
        )
        fail(PROVIDER_NAME, ProviderErrorKind.THIN_CONTENT, "thin search results")
        return None

    elapsed_ms = int((time.monotonic() - start) * 1000)
    result = ResolvedResult(
        source=PROVIDER_NAME,
        content=content[:max_chars],
        query=query,
        metadata={
            "renderer": "scrim-sandbox",
            "engines_tried": engines_tried,
            "elapsed_ms": elapsed_ms,
        },
    )
    _save_to_cache(query, PROVIDER_NAME, result.to_dict())
    return result


async def resolve_with_scrim_search_async(
    query: str, max_chars: int = MAX_CHARS
) -> ResolvedResult | None:
    """Async wrapper running the sandboxed search off the event loop."""
    from scripts.utils.thread_pool import get_shared_pool

    loop = asyncio.get_event_loop()
    return await loop.run_in_executor(
        get_shared_pool(), resolve_with_scrim_search, query, max_chars
    )
