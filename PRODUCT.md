# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Developers and AI agent builders who need compact, LLM-ready Markdown from web URLs or search queries, typically inside an agent or LLM context pipeline.

## Product Purpose

`do-web-doc-resolver` resolves a URL or a natural-language query into compact, token-dense Markdown suitable for LLM context windows. It runs a tiered provider cascade — semantic cache first, then free providers, then paid providers only when their keys are present and a routing budget permits — scores each candidate for content density and quality, and stops as soon as the quality thresholds are met. Success means an agent or developer gets clean, usable page content cheaply and reliably, across the Python resolver, the Rust CLI (`do-wdr`), and the Next.js web UI.

## Positioning

Free-first, quality-gated cascade with explicit routing budgets and provider provenance: a tool that returns the best available compact Markdown at the lowest cost, rather than a single fetcher or a generic scraper. It ships every tier in three runtimes (Python library/CLI, Rust `do-wdr`, Next.js web UI) and treats cache, cascade, and provider capability as first-class, inspectable mechanisms.

## Operating Context

- Primary consumers: coding agents and LLM toolchains that call the resolver for documentation lookups, search-backed context gathering, and page extraction.
- Secondary human surface: the Next.js web UI (`web/`) for entering URLs/queries, choosing profiles and providers, pasting API keys, inspecting provider progress/quality scores/sources, and saving session history.
- Three runtimes kept in parity: Python (`scripts/`), Rust CLI (`cli/`, binary `do-wdr`), and the web UI (`web/`).
- Providers: `llms.txt` discovery, Jina Reader, Firecrawl, direct HTTP fetch, Mistral (search/browser), Exa MCP/SDK, Tavily, Brave, Serper, Mojeek, DuckDuckGo, Wikipedia, and the opt-in fail-closed `scrim` local JS renderer and `scrim_search` local search (`DO_WDR_SCRIM_ENABLED=1`). Mistral WebSearch is opt-in via `DO_WDR_MISTRAL_ENABLED=1`.
- Routing budget profiles: `free`, `fast`, `balanced`, `quality`.
- Config via environment variables or `config.toml`; keys via `web/lib/keys.ts` with server env fallback.
- Deployed web demo on Vercel; CLI distributed as a Rust binary and Python package.

## Capabilities and Constraints

- URL resolution: `llms.txt` discovery, Jina Reader, Firecrawl, direct HTTP fetch, Mistral Browser, DuckDuckGo search fallback, optional opt-in `scrim`.
- Query resolution: Exa MCP, Exa SDK, Tavily, Brave, Serper, Mojeek, Mistral WebSearch (opt-in), Wikipedia, DuckDuckGo, optional opt-in `scrim_search`.
- Semantic cache backed by local SQLite + `sqlite-vec`; exact and semantic lookup; Rust `--cache-only` and `--skip-cache` flags for offline runs.
- Quality scoring with thresholds (noise, jargon, minimum characters) gating cascade early exit; circuit breakers; configurable retries.
- Rust CLI `--cache-only` (URL only, no provider calls, nonzero on miss) and `--skip-cache` (skip cache reads and startup pre-warming).
- Web UI: provider pills, profile selector, API key settings (`/settings`), help page (`/help`), markdown preview toggle, copy/copy-with-sources, provider progress, quality score, sources, session history, ⌘K focus shortcut.
- Repository constraints: Python 3.11+ (CI 3.11–3.13), Rust 1.85+, Node 22+; quality gate `./scripts/verify.sh --full`; source files under 500 lines (`scripts/check_file_size.py`).
- Explicitly undecided: none known for product truth; visual direction is intentionally not recorded here (belongs in DESIGN.md / new-work).

## Brand Commitments

- Name: `do-web-doc-resolver` (Rust CLI binary `do-wdr`; web UI package `do-web-doc-resolver-ui`).
- Voice: terse, technical, evidence-first; documentation and UI copy favor concrete facts and exact commands over marketing prose.
- Existing assets: banner and logos in `assets/` (`do-web-doc-resolver-banner.png`, `logo.svg`, `logo.png`, `logo-light.png`, `logo-1.png`).

## Evidence on Hand

- `README.md` — overview, cascade order, install/run/test commands, env vars.
- `agents-docs/OVERVIEW.md` — components, provider cascade, architecture principles.
- `agents-docs/SEMANTIC_HEALTH.md` and archives — semantic cache metrics and health reports.
- `docs/index.md` and `docs/standards.md` — documentation index and standards.
- `web/README.md` — web UI usage, providers, keys, shortcuts.
- `web/app/page.tsx`, `web/app/constants.ts`, `web/app/settings/page.tsx`, `web/app/help/page.tsx` — implemented UI surfaces and provider/profile definitions.
- `scripts/`, `cli/`, `web/` — three runtimes; `tests/`, `cli/tests/`, `web/tests/` — test suites.
- `assets/screenshots/` — existing UI screenshots (historical designs, not a binding visual reference).

## Product Principles

1. **Free-first cascade.** Prefer free providers; reach for paid providers only when their keys are configured and the routing budget allows.
2. **Quality-gated early exit.** Score candidates and stop as soon as content quality clears the thresholds; degrade gracefully, never crash on provider failure.
3. **Fail-closed local execution.** Any local JS rendering (`scrim`) runs inside the disposable, fail-closed egress sandbox in `scripts/sandbox/`, never on the host.
4. **Key privacy.** API keys remain local (browser memory/localStorage or environment variables); the server only ever exposes booleans via `/api/key-status`.
5. **Runtime parity.** The Python resolver, Rust CLI (`do-wdr`), and Next.js web UI stay aligned in capabilities and semantics.

## Accessibility & Inclusion

No formal accessibility standard has been established for this product.
