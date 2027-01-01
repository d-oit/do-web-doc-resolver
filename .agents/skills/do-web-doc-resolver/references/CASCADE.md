# Provider Cascade Reference

## Overview

The resolver auto-detects input type (URL vs query) and runs a free-first cascade optimized for cost and quality.

## Query Resolution Cascade

```
┌─────────────────────────────────────────────────────────────────┐
│                     Query Resolution Flow                        │
─────────────────────────────────────────────────────────────────
│  1. Cache Check (24h TTL)                                       │
│     └─→ Hit: Return cached result                               │
│                                                                  │
│  2. Scrim Search (FREE, local, opt-in DO_WDR_SCRIM_ENABLED=1)   │
│     └─→ Sandboxed DuckDuckGo HTML/Lite render, no API key       │
│                                                                  │
│  3. Exa MCP (FREE, no API key)                                  │
│     └─→ Success: Return if quality ≥ 0.65                       │
│     └─→ Fail: Continue to next provider                         │
│                                                                  │
│  4. Exa SDK (paid, EXA_API_KEY)                                 │
│     └─→ Requires API key + budget allows paid                   │
│                                                                  │
│  5. Tavily (paid, TAVILY_API_KEY)                               │
│     └─→ Requires API key + budget allows paid                   │
│                                                                  │
│  6. Brave / Serper / Mojeek (paid, API keys)                    │
│                                                                  │
│  7. Mistral Web Search (paid, opt-in DO_WDR_MISTRAL_ENABLED=1)  │
│                                                                  │
│  8. Wikipedia (FREE, no API key)                                │
│                                                                  │
│  9. DuckDuckGo (FREE, no API key)                               │
│     └─→ Always available fallback                               │
─────────────────────────────────────────────────────────────────
```

The exact query order in code is: `scrim_search`, `exa_mcp`, `exa`, `tavily`, `brave`,
`serper`, `mistral_websearch`, `mojeek`, `wikipedia`, `duckduckgo`. `scrim_search` is dropped
unless `DO_WDR_SCRIM_ENABLED=1`; `mistral_websearch` is dropped unless
`DO_WDR_MISTRAL_ENABLED=1`.

## URL Resolution Cascade

```
┌─────────────────────────────────────────────────────────────────┐
│                      URL Resolution Flow                         │
─────────────────────────────────────────────────────────────────
│  1. Cache Check (24h TTL)                                       │
│     └─→ Hit: Return cached result                               │
│                                                                  │
│  2. Special File Type Detection                                 │
│     ├─→ .pdf, .docx, .pptx → Docling                            │
│     └─→ .png, .jpg, .jpeg → OCR (Tesseract)                     │
│                                                                  │
│  3. llms.txt Probe (FREE)                                       │
│     └─→ Check {origin}/llms.txt for structured docs             │
│     └─→ Success: Return immediately (high quality signal)       │
│                                                                  │
│  4. Jina Reader (FREE)                                          │
│     └─→ https://r.jina.ai/{url}                                 │
│                                                                  │
│  5. Scrim (FREE, local, opt-in DO_WDR_SCRIM_ENABLED=1)          │
│     └─→ ADR-019 sandboxed headless browser, no API key          │
│                                                                  │
│  6. Firecrawl (paid, FIRECRAWL_API_KEY)                         │
│     └─→ Deep extraction with JS rendering                       │
│                                                                  │
│  7. Direct HTTP Fetch (FREE)                                    │
│     └─→ Simple GET + HTML-to-text extraction                    │
│                                                                  │
│  8. Mistral Browser (paid, MISTRAL_API_KEY)                     │
│     └─→ AI-powered browser agent for complex pages              │
│                                                                  │
│  9. DuckDuckGo Fallback (FREE)                                  │
│     └─→ Search for the URL as a query                           │
─────────────────────────────────────────────────────────────────
```

`scrim` is inserted after `jina` in the default URL order and dropped unless
`DO_WDR_SCRIM_ENABLED=1`. JS-heavy pages put `scrim` after `firecrawl`
(`jina`, `scrim`, `firecrawl`, `direct_fetch`, `mistral_browser` in the
Python resolver; `firecrawl`, `scrim`, `mistral_browser`, `jina`, `direct_fetch`
in the web runtime).

## Hedging Strategy

The resolver uses adaptive hedging to minimize latency:

1. **P75 Latency Threshold**: If a provider hasn't responded within its learned P75 latency, the next provider is started in parallel.

2. **Routing Memory**: URL/domain performance is tracked per provider, while
   queries use bounded context keys such as
   `q:v2:api_reference:rust:rust:none`.
   - Success rate, average latency, and average quality are recorded.
   - Transport outcomes (`blocked`, `rate_limited`, `timeout`, `auth_error`,
     `server_error`) are separate from `low_quality` content.
   - Query learning is `shadow` by default; `DO_WDR_ROUTING_MODE=active`
     enables the evidence-gated ranking after at least three content attempts.

3. **Provider Ranking**: URL providers are ranked by success rate, quality,
   latency, and recency. Query providers blend the learned component with a
   small static prior and an availability discount, so cold start preserves
   the static order.

## Alternative-Source Discovery

When the primary URL fails or scores below the acceptance threshold, a bounded
discovery phase can propose alternatives from publisher metadata,
official repositories, versioned documentation paths, and normalized search
results. Each candidate carries provenance, a verification state, and separate
authority/relevance/freshness scores. Discovery is skipped for successful
primaries and capped at two extractions by default. Use
`DO_WDR_DISCOVERY=0` to disable it.

## Opt-in Providers

| Flag | Providers admitted | Default |
|------|---------------------|---------|
| `DO_WDR_SCRIM_ENABLED=1` | `scrim` (URL) and `scrim_search` (query) | off — removed from every cascade |
| `DO_WDR_MISTRAL_ENABLED=1` | `mistral_websearch` in the default query cascade | off |

`scrim` and `scrim_search` run inside the disposable sandbox in `scripts/sandbox/`
(`docker compose -f scripts/sandbox/compose.yaml run --rm -T scrim ...`) and are skipped
when Docker or the sandbox images are unavailable. See `agents-docs/SCRIM_EVALUATION.md`.

## Skip Providers

Use `--skip` to exclude specific providers:

```bash
# Skip Exa MCP and Exa SDK
python scripts/resolve.py "query" --skip exa_mcp --skip exa

# Skip all paid providers (free profile)
python scripts/resolve.py "query" --profile free
```

## Quality Thresholds

Content must meet minimum quality to be accepted:

| Profile | Quality Threshold | Max Attempts | Max Paid |
|---------|-------------------|--------------|----------|
| `free` | 0.70 | 3 | 0 |
| `fast` | 0.60 | 2 | 1 |
| `balanced` | 0.65 | 6 | 2 |
| `quality` | 0.55 | 10 | 5 |

## Circuit Breaker

Providers are temporarily disabled after repeated failures:

- **Failure threshold**: 3 consecutive failures
- **Cooldown period**: 300 seconds (5 minutes)
- **Reset**: Successful call resets failure count

## Negative Cache

Thin or low-quality results are cached to avoid re-probing:

- **TTL**: 1800 seconds (30 minutes)
- **Reasons**: `thin_content`, `error`, `timeout`