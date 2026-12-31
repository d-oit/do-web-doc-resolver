# Configuration Guide

This guide covers the environment variables and configuration files for do-web-doc-resolver.

## Environment Variables (all optional)

| Variable | Provider | Notes |
|---|---|---|
| `EXA_API_KEY` | Exa SDK | Exa MCP is free and runs first |
| `TAVILY_API_KEY` | Tavily | Optional comprehensive search |
| `SERPER_API_KEY` | Serper | Google search (2500 free credits) |
| `BRAVE_API_KEY` | Brave | Brave Web Search (free monthly credits) |
| `MOJEEK_API_KEY` | Mojeek | Mojeek Search API (pay-as-you-go) |
| `FIRECRAWL_API_KEY` | Firecrawl | Optional deep extraction |
| `MISTRAL_API_KEY` | Mistral | Optional AI-powered fallback |

Exa MCP, Jina Reader, Wikipedia, DuckDuckGo, and direct fetch are always available — **no API key required**.

### Resolver Settings

| Variable | Default | Description |
|---|---|---|
| `DO_WDR_LOG_LEVEL` | `INFO` | Logging verbosity (DEBUG, INFO, WARNING, ERROR) |
| `WEB_RESOLVER_MAX_CHARS` | `8000` | Maximum characters in output content |
| `WEB_RESOLVER_MIN_CHARS` | `200` | Minimum content length for a successful result |
| `WEB_RESOLVER_TIMEOUT` | `30` | Default timeout in seconds |
| `WEB_RESOLVER_CACHE_DIR` | `~/.cache/do-web-doc-resolver` | Directory for persistent cache |
| `WEB_RESOLVER_CACHE_TTL` | `86400` | Global fallback cache TTL in seconds |
| `DO_WDR_CACHE_TTL_FIRECRAWL` | `21600` | Firecrawl specific TTL |
| `DO_WDR_CACHE_TTL_EXA` | `14400` | Exa specific TTL |
| `DO_WDR_CACHE_TTL_JINA` | `7200` | Jina specific TTL |
| `DO_WDR_CACHE_TTL_DUCKDUCKGO` | `3600` | DuckDuckGo specific TTL |
| `DO_WDR_CACHE_TTL_LLMS_TXT` | `28800` | LLMS_TXT specific TTL |
| `DO_WDR_CACHE_TTL_SCRIM` | `3600` | Scrim specific TTL |
| `DO_WDR_CACHE_TTL_SCRIM_SEARCH` | `3600` | Scrim search specific TTL |
| `DO_WDR_CACHE_TTL_SYNTHESIS` | `43200` | Synthesis specific TTL |
| `DO_WDR_CACHE_TTL_DEFAULT` | `3600` | Tiered fallback TTL |

### Scrim (opt-in local JS rendering and web search)

Scrim runs only inside the sandbox in `scripts/sandbox/` (ADR-019); the resolver never starts the
browser on the host. When enabled it joins the default cascades ahead of paid/LLM providers
(`scrim_search` first for queries, `scrim` for URLs); when disabled both are absent from every
cascade. `mistral_websearch` is opt-in via `DO_WDR_MISTRAL_ENABLED=1` so the default cascade uses
no LLM API.

| Variable | Default | Description |
|---|---|---|
| `DO_WDR_SCRIM_ENABLED` | `0` | `1` enables `scrim` and `scrim_search`; anything else leaves them inert |
| `DO_WDR_MISTRAL_ENABLED` | `0` | `1` adds Mistral WebSearch (LLM) to the default query cascade |
| `SCRIM_TIMEOUT` | `60` | Seconds before the sandboxed browser is killed |
| `SCRIM_MAX_OUTPUT_BYTES` | `5242880` | Output cap; exceeding it fails the attempt instead of truncating |

- `scrim_search` renders `html.duckduckgo.com/html/?q=` first and falls back to
  `lite.duckduckgo.com/lite/?q=`; the per-engine search timeout is
  `min(SCRIM_TIMEOUT, 20)` seconds.
- `scrim` cache TTL defaults to `3600` seconds (both providers); in the Rust CLI
  they use the `llms_txt` TTL slot (`28800` seconds), in the web UI the shared
  24-hour cache TTL.
- In the web UI, `scrimAvailable()` additionally requires `VERCEL != 1` and a
  `scripts/sandbox/compose.yaml` file; `/api/key-status` reports `scrim` as a
  boolean.

The sandbox must be built once (`docker compose -f scripts/sandbox/compose.yaml build`) and needs a
Docker Engine that accepts `gateway_mode_ipv4/ipv6: isolated`; an engine that rejects it fails
network creation, which is intentional — the boundary is not optional.

## Config File (Rust CLI)

The Rust CLI looks for `config.toml` in:

1. `~/.config/do-wdr/config.toml`
2. `./config.toml`

### Example config.toml

```toml
max_chars = 8000
min_chars = 200
exa_results = 5
tavily_results = 3
output_limit = 10
log_level = "info"

[routing]
min_free_quality_to_skip_paid = 0.70

# Pre-warms the cache for the top N tracked domains at CLI startup; disabled with `enabled = false`.
[routing.prewarm]
enabled = true        # warm cache for top domains on CLI startup
top_n_domains = 20    # number of top tracked domains to pre-warm
max_concurrency = 4   # parallel pre-warm requests (respects provider rate limits)

[cache.ttl]
firecrawl = 21600   # 6 hours
exa = 14400        # 4 hours
tavily = 14400      # 4 hours
serper = 7200       # 2 hours
jina = 7200         # 2 hours
mistral = 28800     # 8 hours
duckduckgo = 3600   # 1 hour
llms_txt = 28800    # 8 hours
synthesis = 43200   # 12 hours
default = 3600      # fallback for any unlisted provider

[semantic_cache]
enabled = true
path = ".do-wdr_cache"
threshold = 0.85
max_entries = 10000

[providers.exa_mcp.rate_limit]
requests_per_second = 10
burst = 20

[api_keys]
tavily = "your-key-here"
serper = "your-key-here"
```

## Detailed Reference

See [`.agents/skills/do-web-doc-resolver/references/CONFIG.md`](../.agents/skills/do-web-doc-resolver/references/CONFIG.md) for full config reference.
