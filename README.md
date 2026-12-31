<div align="center">

<img src="assets/do-web-doc-resolver-banner.png" alt="do-web-doc-resolver logo"/>

# do-web-doc-resolver

**Resolve web queries and URLs into compact, LLM-ready Markdown.**

[![CI](https://github.com/d-oit/do-web-doc-resolver/actions/workflows/ci.yml/badge.svg)](https://github.com/d-oit/do-web-doc-resolver/actions)
[![Python](https://img.shields.io/badge/python-3.11%2B-3776ab?logo=python&logoColor=white)](https://www.python.org/)
[![Rust](https://img.shields.io/badge/rust-stable-f74c00?logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![Next.js](https://img.shields.io/badge/Next.js-16-black?logo=next.js)](https://nextjs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-06b6d4.svg)](LICENSE)

[**Live Demo**](https://web-eight-ivory-29.vercel.app) · [**Documentation**](docs/) · [**Report Bug**](https://github.com/d-oit/do-web-doc-resolver/issues)

</div>

---

## Table of Contents

- [Overview](#overview)
- [What the Cascade Is](#what-the-cascade-is)
  - [Query Cascade Order](#query-cascade-order)
  - [URL Cascade Order](#url-cascade-order)
- [How to Install](#how-to-install)
  - [Python](#python)
  - [Rust CLI (`do-wdr`)](#rust-cli-do-wdr)
  - [Web UI](#web-ui)
- [How to Run](#how-to-run)
  - [Python CLI](#python-cli)
  - [Python Module](#python-module)
  - [Rust CLI (`do-wdr`)](#rust-cli-do-wdr-1)
  - [Web UI](#web-ui-1)
- [Environment Variables Required](#environment-variables-required)
- [How to Run Tests](#how-to-run-tests)
  - [Python Test Suite](#python-test-suite)
  - [Rust Test Suite](#rust-test-suite)
  - [Web UI Playwright Tests](#web-ui-playwright-tests)
  - [Quality Gate](#quality-gate)

---

## Overview

`do-web-doc-resolver` fetches web pages and executes search queries, stripping HTML boilerplate and returning token-dense Markdown for LLM context windows. It evaluates results against content density and quality thresholds, executing a tiered fallback cascade across free and paid providers.

---

## What the Cascade Is

The resolver queries providers in priority tiers and halts upon receiving a response that satisfies quality scoring thresholds.

### Query Cascade Order

1. **Semantic Cache**: Local SQLite vector cache (`sqlite-vec`).
2. **Free Search Tier**: Scrim Search (opt-in, local), Exa MCP, Wikipedia, DuckDuckGo.
3. **Paid Search Tier**: Exa SDK, Tavily, Brave, Serper, Mojeek, Mistral WebSearch (opt-in).

The Python resolver's exact order (`scripts/routing.py`):
`scrim_search` (only with `DO_WDR_SCRIM_ENABLED=1`), `exa_mcp`, `exa`, `tavily`,
`mistral_websearch` (only with `DO_WDR_MISTRAL_ENABLED=1`), `brave`, `serper`, `mojeek`,
`wikipedia`, `duckduckgo`. The Rust CLI (`cli/src/routing.rs`) uses
`scrim_search`, `exa_mcp`, `exa`, `tavily`, `mistral_websearch` (opt-in), `serper`, `duckduckgo`;
the web runtime (`web/lib/routing.ts`) uses
`scrim_search`, `exa_mcp`, `exa`, `tavily`, `serper`, `mistral_websearch` (opt-in), `brave`,
`mojeek`, `wikipedia`, `duckduckgo`.

### URL Cascade Order

1. **Semantic Cache**: Local vector lookup.
2. **Free Static & Lite Tier**: `llms.txt` discovery, Jina Reader, Firecrawl, direct HTTP fetch, Scrim (opt-in, local).
3. **Browser Tier**: Mistral Browser.
4. **Visual Tier**: CLIP-based visual resolution for scanned PDFs and JS-heavy pages.

`scrim` is inserted after `jina` in the default URL order in all three runtimes (only with
`DO_WDR_SCRIM_ENABLED=1`) and is filtered out of every cascade when the flag is unset.
The sandbox images must be built once: `docker compose -f scripts/sandbox/compose.yaml build`.

A routing budget (profiles `free`, `fast`, `balanced`, `quality`) controls how many
attempts are made, whether paid providers may run, and the total latency ceiling;
a quality score decides whether the cascade stops early or falls through to the
next provider. Paid tiers only activate when the matching API key is present.

An additional **local JS-rendering provider** (`scrim`) and **Scrim-backed web
search provider** (`scrim_search`) are opt-in via `DO_WDR_SCRIM_ENABLED=1`.
When enabled they join the default cascades ahead of paid/LLM providers (Scrim
Search first for queries, Scrim before paid browser extraction for URLs); when
disabled they are absent from every cascade. ML-backed Mistral WebSearch is
opt-in via `DO_WDR_MISTRAL_ENABLED=1`. They run the pinned
[scrim fork](https://github.com/d-oit/scrim) build inside the disposable,
fail-closed egress sandbox in [`scripts/sandbox/`](scripts/sandbox/README.md) —
never on the host. See `agents-docs/SCRIM_EVALUATION.md` for the boundary and
its proof.

---

## How to Install

### Python

Requires Python 3.11 or higher (CI runs 3.11-3.13).

```bash
git clone https://github.com/d-oit/do-web-doc-resolver.git
cd do-web-doc-resolver
python -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"
```

This installs the package with its console entry points (`do-wdr`,
`do-web-doc-resolver`) and the development/test tooling. The published wheel
(`pip install do-web-doc-resolver`) ships only runtime dependencies.

### Rust CLI (`do-wdr`)

Requires Rust 1.85 or higher (the version pinned in CI).

```bash
cd cli
cargo build --release
```

### Web UI

Requires Node.js 22 or higher (the version pinned in CI).

```bash
cd web
npm ci --legacy-peer-deps
```

---

## How to Run

### Python CLI

Pass a target URL or query as the positional argument:

```bash
python -m scripts.cli "https://docs.python.org/3/"
python -m scripts.cli "python asyncio taskgroup example"
```

### Python Module

```python
from scripts.resolve import resolve

result = resolve("https://docs.python.org/3/")
print(result["content"])
```

### Rust CLI (`do-wdr`)

```bash
./cli/target/release/do-wdr resolve "https://docs.python.org/3/"
./cli/target/release/do-wdr resolve "rust tokio tutorial"
```

For offline agent runs, the Rust CLI can answer exact URL lookups from the local
semantic cache or skip cache reads and startup pre-warming. The Python and Web
runtimes do not have these flags.

```bash
./cli/target/release/do-wdr resolve "https://docs.python.org/3/" --cache-only --json
./cli/target/release/do-wdr resolve "https://docs.python.org/3/" --skip-cache
```

`--cache-only` never calls a provider. It exits nonzero on a cache miss, a
disabled or unreadable cache, or a non-URL input. `--skip-cache` still fetches
the requested input normally.

With `--json`, a failed `--cache-only` run adds a stable `error_code` field.
Scripts can branch on it without reading the `error` message:

| `error_code` | Meaning |
|---|---|
| `cache_miss` | No cached entry exists for the exact URL. |
| `cache_disabled` | The semantic cache is turned off in configuration. |
| `cache_unavailable` | The cache directory or database could not be opened. |
| `cache_read_failed` | The cache lookup itself failed. |
| `cache_unsupported` | The binary was built without the `semantic-cache` feature. |
| `invalid_url` | The input is not an http(s) URL. |
| `blocked_url` | The SSRF guard blocks the URL. |

Successful JSON output and non-cache-only errors do not include `error_code`.
The exit status stays nonzero for every failure. Only `cache_miss` can be
retried later; all other codes need operator action.

Offline queue example: add only real cache misses to the fetch queue, and stop
on every other failure.

```bash
#!/usr/bin/env bash
# Queue only URLs that missed the local cache; report all other failures.
url="$1"
out=$(mktemp)
if do-wdr resolve "$url" --cache-only --json >"$out"; then
  cat "$out"
  rm -f "$out"
  exit 0
fi
case "$(jq -r '.error_code // empty' "$out")" in
  cache_miss)
    printf '%s\n' "$url" >> offline-queue.txt
    rm -f "$out"
    exit 0
    ;;
  *)
    printf 'operator action needed: %s\n' "$url" >&2
    cat "$out" >&2
    rm -f "$out"
    exit 1
    ;;
esac
```

### Web UI

```bash
cd web
npm run dev
# Open http://localhost:3000
```

---

## Environment Variables Required

Zero-configuration mode runs using free providers without API keys. Optional environment variables enable paid provider tiers:

| Environment Variable | Provider | Required | Description |
|---|---|---|---|
| `EXA_API_KEY` | Exa SDK | No | Enables Exa search and content extraction |
| `TAVILY_API_KEY` | Tavily | No | Enables Tavily web search |
| `SERPER_API_KEY` | Serper | No | Enables Google Search via Serper |
| `BRAVE_API_KEY` | Brave | No | Enables Brave Web Search (free monthly credits) |
| `MOJEEK_API_KEY` | Mojeek | No | Enables the Mojeek Search API |
| `FIRECRAWL_API_KEY` | Firecrawl | No | Enables Firecrawl scraping |
| `MISTRAL_API_KEY` | Mistral AI | No | Enables Mistral Search and Mistral Browser |
| `DO_WDR_SCRIM_ENABLED` | Scrim (`scrim`, `scrim_search`) | No | `1` adds sandboxed local rendering and Scrim-backed search to the default cascades (default `0`) |
| `DO_WDR_MISTRAL_ENABLED` | Mistral WebSearch | No | `1` admits LLM-backed Mistral WebSearch into the default query cascade (default `0`) |

---

## How to Run Tests

### Python Test Suite

```bash
pytest tests/ -v -m "not live"
```

### Rust Test Suite

```bash
cd cli && cargo test
```

### Web UI Playwright Tests

```bash
cd web && npx playwright test --project=desktop
```

### Quality Gate

```bash
# Canonical entry point: changed-only when safe, full when uncertain
./scripts/verify.sh

# Full strict gate (same verification set CI requires)
./scripts/verify.sh --full
```

The native verification entry point is the `do-harness` CLI
(`do-harness verify --set verification --strict`, config in `do-harness.toml`);
`quality_gate.sh` is a thin compatibility alias of `verify.sh --full`.
