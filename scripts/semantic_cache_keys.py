"""Versioned, type-separated cache keys for the semantic cache.

URL rows are exact resources: path order, path case, scheme and query are
preserved, so ``/a/b`` and ``/b/a`` cannot share a key. Only query rows may
match by semantic similarity. The version bump invalidates rows written by
older code, whose sorted-token keys were ambiguous.
"""

from __future__ import annotations

import re
from urllib.parse import urlsplit, urlunsplit

CACHE_SCHEMA_VERSION = 2
QUERY_KEY_PREFIX = "query:v2:"
URL_KEY_PREFIX = "url:v2:"


def is_url(text: str) -> bool:
    return text.startswith("http://") or text.startswith("https://")


def canonical_url(url: str) -> str:
    """Keep path case, path order, scheme and query as given.

    Only the host part is lowercased, because host names are
    case-insensitive. Empty components are not invented.
    """
    stripped = url.strip()
    try:
        parts = urlsplit(stripped)
        userinfo, at, hostport = parts.netloc.rpartition("@")
        netloc = f"{userinfo}{at}{hostport.lower()}"
        return urlunsplit((parts.scheme.lower(), netloc, parts.path, parts.query, parts.fragment))
    except ValueError:
        return stripped


def normalize_text(text: str, filter_stop_words: bool = False) -> str:
    tokens = [w for w in re.split(r"[^a-zA-Z0-9]", text) if w]
    text_is_url = is_url(text)
    if text_is_url:
        url_stop = {
            "https",
            "http",
            "www",
            "html",
            "htm",
            "php",
            "asp",
            "aspx",
            "jsp",
            "docs",
            "api",
            "index",
        }
        tokens = [w for w in tokens if w.lower() not in url_stop]
    elif filter_stop_words:
        stop = {
            "docs",
            "documentation",
            "guide",
            "tutorial",
            "reference",
            "ref",
            "lib",
            "library",
            "std",
            "standard",
            "for",
            "of",
            "the",
            "a",
            "an",
            "and",
            "programming",
            "language",
            "module",
            "api",
        }
        tokens = [w for w in tokens if w.lower() not in stop]
    if not tokens:
        return " ".join(text.lower().split())
    return " ".join(sorted(w.lower() for w in tokens))


def cache_key(text: str) -> str:
    """Return the versioned, type-separated cache key for an input."""
    if is_url(text):
        return URL_KEY_PREFIX + canonical_url(text)
    return QUERY_KEY_PREFIX + normalize_text(text, False)


def display_query(key: str) -> str:
    """Return the readable query or URL for a stored cache key."""
    for prefix in (QUERY_KEY_PREFIX, URL_KEY_PREFIX):
        if key.startswith(prefix):
            return key[len(prefix) :]
    return key
