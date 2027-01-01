"""
Budget-aware routing logic for the Web Doc Resolver.
"""

import logging
import os
import re
from dataclasses import dataclass
from urllib.parse import urlparse

from scripts.constants import mistral_llm_enabled, scrim_enabled
from scripts.routing_context import routing_key_for
from scripts.routing_memory import RoutingMemory

logger = logging.getLogger(__name__)

DEFAULT_MIN_FREE_QUALITY = float(os.getenv("DO_WDR_MIN_FREE_QUALITY_TO_SKIP_PAID", "0.70"))


@dataclass
class ResolutionBudget:
    max_provider_attempts: int
    max_paid_attempts: int
    max_total_latency_ms: int
    min_free_quality_to_skip_paid: float = DEFAULT_MIN_FREE_QUALITY
    allow_paid: bool = True
    attempts: int = 0
    paid_attempts: int = 0
    elapsed_ms: int = 0
    stop_reason: str | None = None

    def can_try(self, *, is_paid: bool) -> bool:
        if self.attempts >= self.max_provider_attempts:
            self.stop_reason = "max_provider_attempts"
            return False
        if is_paid and not self.allow_paid:
            self.stop_reason = "paid_disabled"
            return False
        if is_paid and self.paid_attempts >= self.max_paid_attempts:
            self.stop_reason = "max_paid_attempts"
            return False
        if self.elapsed_ms >= self.max_total_latency_ms:
            self.stop_reason = "max_total_latency_ms"
            return False
        return True

    def reserve(self, *, is_paid: bool) -> bool:
        """Claim an attempt slot before launching a provider.

        Denial leaves the counters untouched so a later free candidate can
        still run. Callers that reserve must not record the attempt again on
        completion.
        """
        if not self.can_try(is_paid=is_paid):
            return False
        self._count_attempt(is_paid=is_paid)
        return True

    def _count_attempt(self, *, is_paid: bool) -> None:
        self.attempts += 1
        if is_paid:
            self.paid_attempts += 1

    def record_attempt(self, *, is_paid: bool, latency_ms: int) -> None:
        self._count_attempt(is_paid=is_paid)
        self.elapsed_ms += latency_ms


PROFILE_BUDGETS = {
    "free": {
        "max_provider_attempts": 3,
        "max_paid_attempts": 0,
        "max_total_latency_ms": 6000,
        "min_free_quality_to_skip_paid": 0.70,
        "allow_paid": False,
    },
    "balanced": {
        "max_provider_attempts": 6,
        "max_paid_attempts": 2,
        "max_total_latency_ms": 12000,
        "min_free_quality_to_skip_paid": 0.70,
        "allow_paid": True,
    },
    "fast": {
        "max_provider_attempts": 2,
        "max_paid_attempts": 1,
        "max_total_latency_ms": 4000,
        "min_free_quality_to_skip_paid": 0.70,
        "allow_paid": True,
    },
    "quality": {
        "max_provider_attempts": 10,
        "max_paid_attempts": 5,
        "max_total_latency_ms": 20000,
        "min_free_quality_to_skip_paid": 0.75,
        "allow_paid": True,
    },
}


def extract_domain(url: str) -> str | None:
    try:
        parsed = urlparse(url)
        hostname = parsed.hostname
        return hostname.lower() if hostname else None
    except Exception:
        logger.debug("Failed to extract domain from URL: %s", url, exc_info=True)
        return None


def detect_doc_platform(url: str) -> str | None:
    """Detect common documentation platforms from URL."""
    try:
        parsed = urlparse(url)
    except Exception:
        logger.debug("Failed to parse URL for platform detection: %s", url, exc_info=True)
        return None

    hostname = (parsed.hostname or "").lower()
    path = (parsed.path or "").lower()

    if hostname == "gitbook.io" or hostname.endswith(".gitbook.io"):
        return "gitbook"
    if hostname == "gitbook.com" or hostname.endswith(".gitbook.com"):
        return "gitbook"
    if hostname == "readthedocs.io" or hostname.endswith(".readthedocs.io"):
        return "sphinx"
    if hostname == "rtfd.io" or hostname.endswith(".rtfd.io"):
        return "sphinx"
    if hostname == "www.mkdocs.org" or hostname == "mkdocs.org":
        return "mkdocs"
    if hostname == "notion.so" or hostname.endswith(".notion.so"):
        return "notion"
    if hostname == "notion.site" or hostname.endswith(".notion.site"):
        return "notion"
    if (
        (hostname.endswith(".atlassian.net") and path.startswith("/wiki"))
        or bool(re.search(r"\bconfluence\b", hostname))
        or bool(re.search(r"\bconfluence\b", path))
    ):
        return "confluence"

    return None


def preflight_route(url: str) -> dict:
    """
    Cheap preflight classifier: inspect URL signals to route to best extraction strategy.

    Returns dict with:
    - platform: detected doc platform or None
    - preferred_strategy: 'direct_fetch', 'llms_txt', 'extraction', 'browser'
    - confidence: 0.0-1.0
    - js_heavy: bool - likely needs JS rendering
    """
    platform = detect_doc_platform(url)
    parsed = urlparse(url)
    hostname = (parsed.hostname or "").lower()
    path = (parsed.path or "").lower()

    # Static doc platforms: prefer llms.txt → direct fetch
    if platform in ("gitbook", "sphinx", "mkdocs"):
        return {
            "platform": platform,
            "preferred_strategy": "llms_txt",
            "confidence": 0.85,
            "js_heavy": False,
        }

    # JS-heavy platforms: need browser or extraction
    if platform in ("notion", "confluence"):
        return {
            "platform": platform,
            "preferred_strategy": "extraction",
            "confidence": 0.8,
            "js_heavy": True,
        }

    # Known doc sites
    doc_signals = ["docs.", "doc.", "documentation", "/docs/", "/doc/", "/api/", "/reference/"]
    if any(s in hostname or s in path for s in doc_signals):
        return {
            "platform": None,
            "preferred_strategy": "llms_txt",
            "confidence": 0.6,
            "js_heavy": False,
        }

    # GitHub/GitLab: direct content
    if any(d in hostname for d in ["github.com", "gitlab.com", "bitbucket.org"]):
        return {
            "platform": None,
            "preferred_strategy": "direct_fetch",
            "confidence": 0.7,
            "js_heavy": False,
        }

    # Default: try llms.txt first, then extraction
    return {
        "platform": None,
        "preferred_strategy": "llms_txt",
        "confidence": 0.4,
        "js_heavy": False,
    }


def plan_provider_order(
    *,
    target: str,
    is_url: bool,
    custom_order: list[str] | None = None,
    skip_providers: set[str] | None = None,
    routing_memory: RoutingMemory | None = None,
) -> list[str]:
    if custom_order:
        base = list(custom_order)
    elif is_url:
        preflight = preflight_route(target)
        platform = preflight.get("platform")
        strategy = preflight.get("preferred_strategy", "llms_txt")

        if platform in ("notion", "confluence") or preflight.get("js_heavy"):
            base = [
                "jina",
                "scrim",
                "firecrawl",
                "visual_clip",
                "mistral_browser",
                "direct_fetch",
                "duckduckgo",
            ]
        elif strategy == "direct_fetch":
            base = [
                "direct_fetch",
                "llms_txt",
                "scrim",
                "jina",
                "firecrawl",
                "visual_clip",
                "mistral_browser",
                "duckduckgo",
            ]
        else:
            base = [
                "llms_txt",
                "jina",
                "scrim",
                "firecrawl",
                "visual_clip",
                "mistral_browser",
                "direct_fetch",
                "duckduckgo",
            ]
    else:
        # DuckDuckGo deprioritized due to instability (Alert 2026-04-20)
        # Serper deprioritized due to instability (Alert 2026-07-20 / Alert 2026-08-20)
        # Brave and Mojeek (keyed) sit ahead of Serper; Wikipedia is keyless
        # and serves as a stable free fallback when DuckDuckGo fails.
        # Scrim-backed search is local and free, so it runs first when enabled;
        # Mistral web search (LLM) is opt-in via DO_WDR_MISTRAL_ENABLED=1 to keep
        # paid LLM usage out of the default cascade.
        base = [
            "scrim_search",
            "exa_mcp",
            "exa",
            "tavily",
            "brave",
            "serper",
            "mojeek",
            "wikipedia",
            "duckduckgo",
        ]
        if mistral_llm_enabled():
            base.insert(3, "mistral_websearch")

    if not scrim_enabled():
        base = [p for p in base if p not in ("scrim", "scrim_search")]

    skip_providers = skip_providers or set()

    domain = routing_key_for(target, is_url=is_url)
    if domain and routing_memory:
        base = routing_memory.rank_providers(domain, base)
        logger.debug("Routing key %s -> %s", domain, base)

    return [p for p in base if p not in skip_providers]
