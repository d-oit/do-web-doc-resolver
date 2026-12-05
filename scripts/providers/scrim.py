"""Scrim provider: optional local JavaScript rendering, inside a fail-closed sandbox.

Scrim (https://github.com/d-oit/scrim), forked from
https://github.com/strelov1/scrim, is a minimal MIT-licensed headless browser that executes
page JavaScript and extracts text. It follows redirects and fetches page-chosen subresources on its
own, so this adapter never runs it on the host: it runs the pinned build through
``scripts.sandbox.runner`` (ADR-019), a container whose only reachable address is a deny-by-default
CONNECT proxy. Whatever a page tries to load — a private address, a metadata endpoint, the host —
the proxy refuses, and the container has no other route out.

The provider is opt-in and appears in no default cascade: ``DO_WDR_SCRIM_ENABLED=1`` enables it, and
its position stays provisional until the committed benchmark decides it
(``agents-docs/SCRIM_EVALUATION.md``). A missing sandbox is a structured skip, never a crash.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time

from scripts.constants import MAX_CHARS, MIN_CHARS
from scripts.models import ResolvedResult
from scripts.sandbox.runner import SandboxUnavailable, run_scrim
from scripts.utils import _get_from_cache, _save_to_cache, is_safe_url

logger = logging.getLogger(__name__)

SCRIM_TIMEOUT_SECONDS = float(os.getenv("SCRIM_TIMEOUT", "60"))
SCRIM_MAX_OUTPUT_BYTES = int(os.getenv("SCRIM_MAX_OUTPUT_BYTES", str(5 * 1024 * 1024)))


def scrim_enabled() -> bool:
    """Scrim is opt-in: the adapter is inert unless explicitly enabled."""
    return os.getenv("DO_WDR_SCRIM_ENABLED", "0") == "1"


def resolve_with_scrim(url: str, max_chars: int = MAX_CHARS) -> ResolvedResult | None:
    """Resolve a URL by rendering it in the sandbox."""
    if not scrim_enabled():
        logger.debug("Scrim disabled (set DO_WDR_SCRIM_ENABLED=1 to opt in)")
        return None

    if not is_safe_url(url):
        logger.warning("SSRF blocked: %s", url)
        return None

    cached = _get_from_cache(url, "scrim")
    if cached:
        return ResolvedResult(**cached)

    start = time.monotonic()
    try:
        output = run_scrim(
            ["fetch", url, "--dump", "markdown"],
            timeout=SCRIM_TIMEOUT_SECONDS,
            max_output_bytes=SCRIM_MAX_OUTPUT_BYTES,
        )
    except SandboxUnavailable as e:
        logger.warning("Scrim skipped: not_installed (%s)", e)
        return None
    except (RuntimeError, OSError) as e:
        logger.warning("Scrim resolution failed: %s: %s", type(e).__name__, e)
        return None
    elapsed_ms = int((time.monotonic() - start) * 1000)

    content = output.strip()
    if len(content) < MIN_CHARS:
        logger.warning("Scrim returned insufficient content (%s chars) for %s", len(content), url)
        return None

    result = ResolvedResult(
        source="scrim",
        content=content[:max_chars],
        url=url,
        metadata={"renderer": "scrim-sandbox", "elapsed_ms": elapsed_ms},
    )
    _save_to_cache(url, "scrim", result.to_dict())
    return result


async def resolve_with_scrim_async(url: str, max_chars: int = MAX_CHARS) -> ResolvedResult | None:
    """Async wrapper running the sandbox off the event loop."""
    from scripts.utils.thread_pool import get_shared_pool

    loop = asyncio.get_event_loop()
    return await loop.run_in_executor(get_shared_pool(), resolve_with_scrim, url, max_chars)
