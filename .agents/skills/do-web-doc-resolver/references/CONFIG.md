# Configuration Reference

## Environment Variables

### Core Settings

| Variable | Default | Description |
|----------|---------|-------------|
| `WEB_RESOLVER_MAX_CHARS` | `8000` | Maximum characters in output content |
| `WEB_RESOLVER_MIN_CHARS` | `200` | Minimum characters for valid result |
| `WEB_RESOLVER_TIMEOUT` | `30` | HTTP request timeout in seconds |
| `WEB_RESOLVER_CACHE_DIR` | `~/.cache/do-web-doc-resolver` | Cache directory path |
| `WEB_RESOLVER_CACHE_TTL` | `86400` | Cache TTL in seconds (default: 24h) |
| `DO_WDR_ROUTING_MEMORY_PATH` | unset | Persist routing memory to this JSON file |
| `DO_WDR_ROUTING_MODE` | `shadow` | Query routing: `shadow`, `active`, or `off` |
| `DO_WDR_DISCOVERY` | `1` | Enable bounded alternative-source fallback |
| `DO_WDR_DISCOVERY_SEARCH` | `1` | Allow the live search discovery strategy |
| `DO_WDR_SCRIM_ENABLED` | `0` | `1` enables the sandboxed `scrim` URL renderer and `scrim_search` query provider |
| `DO_WDR_MISTRAL_ENABLED` | `0` | `1` admits LLM-backed `mistral_websearch` into the default query cascade |
| `SCRIM_TIMEOUT` | `60` | Seconds before the sandboxed Scrim process is killed |
| `SCRIM_MAX_OUTPUT_BYTES` | `5242880` | Scrim output cap; exceeding it fails the attempt |

### Provider Limits

| Variable | Default | Description |
|----------|---------|-------------|
| `WEB_RESOLVER_EXA_RESULTS` | `5` | Max results from Exa API |
| `WEB_RESOLVER_TAVILY_RESULTS` | `5` | Max results from Tavily API |
| `WEB_RESOLVER_DDG_RESULTS` | `5` | Max results from DuckDuckGo |

### API Keys (Optional)

| Variable | Provider | Free Tier |
|----------|----------|-----------|
| `EXA_API_KEY` | Exa SDK | Yes (limited) |
| `TAVILY_API_KEY` | Tavily | Yes (limited) |
| `SERPER_API_KEY` | Serper | Yes (2500 credits) |
| `FIRECRAWL_API_KEY` | Firecrawl | Yes (limited) |
| `MISTRAL_API_KEY` | Mistral AI | No |

**Note**: Exa MCP, Jina Reader, DuckDuckGo, and direct fetch work without any API keys.

## Rust CLI Configuration (`config.toml`)

Location: `~/.config/do-wdr/config.toml`

```toml
# Default settings
[defaults]
max_chars = 8000
timeout = 30
profile = "balanced"

# Cache configuration
[cache]
enabled = true
ttl_hours = 24
path = "~/.cache/do-wdr"

# Circuit breaker settings
[circuit_breaker]
failure_threshold = 3
cooldown_seconds = 300

# Provider API keys (optional - can also use env vars)
[providers]
# exa_api_key = "your-exa-key"
# tavily_api_key = "your-tavily-key"
# serper_api_key = "your-serper-key"
# firecrawl_api_key = "your-firecrawl-key"
# mistral_api_key = "your-mistral-key"

# Provider-specific settings
[providers.exa]
num_results = 5
use_autoprompt = true

[providers.tavily]
num_results = 5

[providers.duckduckgo]
num_results = 5

# Quality scoring weights
[quality]
min_content_length = 500
duplicate_threshold = 0.5
noise_threshold = 6
```

## Execution Profiles

| Profile | Max Attempts | Max Paid | Max Latency | Quality | Use Case |
|---------|--------------|----------|-------------|---------|----------|
| `free` | 3 | 0 | 6s | 0.70 | Cost-sensitive, free only |
| `fast` | 2 | 1 | 4s | 0.60 | Quick lookups |
| `balanced` | 6 | 2 | 12s | 0.65 | Default, good balance |
| `quality` | 10 | 5 | 20s | 0.55 | Deep research |

### Profile Details

#### Free Profile
- No paid API calls
- Fastest free providers first
- Good for development/testing
- May fail on complex/JS-heavy pages

#### Fast Profile
- Optimized for speed
- 1 paid provider allowed
- Lower quality threshold
- Good for quick lookups

#### Balanced Profile (Default)
- Good cost/quality tradeoff
- Up to 2 paid providers
- Medium latency budget
- Works well for most use cases

#### Quality Profile
- Maximum coverage
- Up to 5 paid providers
- Lowest quality threshold
- Best for important queries

## Quality Scoring

Content is scored on a 0.0-1.0 scale:

### Penalties

| Signal | Penalty | Detection |
|--------|---------|-----------|
| Too short | -0.25 | `< 500 characters` |
| Missing links | -0.10 | No markdown links |
| Duplicate-heavy | -0.15 | `< 1/3 unique lines` |
| Noisy content | -0.10 | `> 6 noise signals` |
| AI Jargon | -0.10 | `> 3 jargon signals` |

### Noise Signals

- "cookie"
- "subscribe"
- "javascript"
- "log in"
- "sign up"

### Acceptance

Content is accepted if:
- Score ≥ profile threshold
- Not too short (`≥ 500 chars`)

## Circuit Breaker

Prevents cascading failures:

```python
# Default settings
FAILURE_THRESHOLD = 3      # Consecutive failures to trip
COOLDOWN_SECONDS = 300     # 5 minutes cooldown
```

### Behavior

1. Track failures per provider
2. After 3 consecutive failures, trip breaker
3. Provider is skipped for 5 minutes
4. Successful call resets failure count

## Negative Cache

Caches failed/thin results to avoid re-probing:

```python
# Default settings
NEGATIVE_CACHE_TTL = 1800  # 30 minutes
```

### Reasons

- `thin_content`: Content below quality threshold
- `error`: Provider error
- `timeout`: Request timeout

## SSRF Protection

Blocked networks:
- `127.0.0.0/8` (localhost)
- `10.0.0.0/8` (private)
- `172.16.0.0/12` (private)
- `192.168.0.0/16` (private)
- `169.254.0.0/16` (link-local)
- `::1/128` (localhost IPv6)
- `fc00::/7` (unique local)
- `fe80::/10` (link-local IPv6)

Blocked schemes:
- `file://`
- `javascript:`
- `data:`
- `vbscript:`

## Known Issues

### Semantic Cache (#251)

**Status**: **Fixed** - The sqlite-vec vec0 virtual table insert syntax and linkage has been corrected.

**Resolution**: Corrected `vec0` syntax by linking to metadata via `rowid` and added a fallback to `pysqlite3` to ensure `load_extension` support.

### Deprecated API (#252)

**Status**: **Fixed** - Switched from `get_sentence_embedding_dimension()` to `get_embedding_dimension()`.

## Logging

### Log Levels

- `DEBUG`: Detailed provider calls, cache operations
- `INFO`: Provider selection, quality scores (default)
- `WARNING`: Provider failures, circuit breaker trips
- `ERROR`: Resolution failures, configuration errors

### Structured Logging

```bash
# Enable debug logging
python scripts/resolve.py "query" --log-level DEBUG

# JSON structured logs (for logging systems)
WEB_RESOLVER_LOG_FORMAT=json python scripts/resolve.py "query"
```