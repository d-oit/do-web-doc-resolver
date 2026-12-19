#!/usr/bin/env python3
"""
CLI entrypoint for Web Doc Resolver.
"""

import argparse
import asyncio
import json
import logging
import os

# Persist learned per-domain provider preferences across CLI runs (AUDIT #25).
# Must be set before importing scripts.state (via scripts.resolve), which builds
# the routing-memory singleton at import time.
from scripts.constants import CACHE_DIR

os.environ.setdefault("DO_WDR_ROUTING_MEMORY_PATH", os.path.join(CACHE_DIR, "routing_memory.json"))

from scripts.models import Profile, ProviderType  # noqa: E402
from scripts.resolve import (  # noqa: E402
    MAX_CHARS,
    is_url,
    resolve_direct,
    resolve_query_stream,
    resolve_url_stream_async,
    resolve_with_order,
)


async def _collect_url(
    url: str, max_chars: int, profile: Profile, skip: set[str] | None
) -> list[dict]:
    """Collect every result of the async URL cascade for one URL."""
    return [
        res async for res in resolve_url_stream_async(url, max_chars, profile, skip_providers=skip)
    ]


def main():
    parser = argparse.ArgumentParser(description="Web Doc Resolver")
    parser.add_argument("input", nargs="?", help="URL or query")
    parser.add_argument("--max-chars", type=int, default=MAX_CHARS)
    parser.add_argument("--json", action="store_true")
    parser.add_argument(
        "--profile", type=str, choices=[p.value for p in Profile], default="balanced"
    )
    parser.add_argument("--skip", action="append")
    parser.add_argument("--provider", type=str, choices=[p.value for p in ProviderType])
    parser.add_argument("--providers-order", type=str)
    parser.add_argument("--log-level", default="INFO")
    args = parser.parse_args()
    logging.basicConfig(level=getattr(logging, args.log_level))
    if not args.input:
        parser.error("Input required")

    profile = Profile(args.profile)
    skip = set(args.skip) if args.skip else None

    if args.provider:
        provider = ProviderType(args.provider)
        if profile == Profile.FREE and provider.is_paid():
            parser.error(f"--profile free cannot use paid provider: {provider.value}")
        results = [resolve_direct(args.input, provider, args.max_chars)]
    elif args.providers_order:
        try:
            order = [ProviderType(p.strip()) for p in args.providers_order.split(",")]
        except ValueError as exc:
            parser.error(str(exc))
        if profile == Profile.FREE:
            order = [pt for pt in order if not pt.is_paid()]
            if not order:
                parser.error("--profile free requires at least one free provider")
        results = [resolve_with_order(args.input, order, args.max_chars)]
    elif is_url(args.input):
        results = asyncio.run(_collect_url(args.input, args.max_chars, profile, skip))
    else:
        results = list(resolve_query_stream(args.input, args.max_chars, skip, profile))

    final_result = None
    for res in results:
        if not args.json and res.get("source") != "partial":
            print(f"--- Source: {res.get('source')} ---")
            print(res.get("content", "")[:500] + "...")
        final_result = res
    if args.json:
        print(
            json.dumps(
                final_result,
                indent=2,
                default=lambda o: o.__dict__ if hasattr(o, "__dict__") else str(o),
            )
        )
    else:
        print("\n=== FINAL RESULT ===")
        if final_result:
            print(final_result.get("content", ""))


if __name__ == "__main__":
    main()
