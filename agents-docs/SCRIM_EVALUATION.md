# Scrim Provider Evaluation

[Scrim fork](https://github.com/d-oit/scrim), based on upstream
[scrim](https://github.com/strelov1/scrim), is a local Rust headless browser that executes page
JavaScript and extracts text. [ADR-019](../docs/adr/ADR-019-scrim-deferred.md) blocked a provider
adapter until redirects and page-controlled subresources were proven to stay behind a
deny-by-default boundary, and required the evidence below. This document is that record: what the
adapter is, what the boundary proves, what it deliberately does not claim, and what the benchmark
must show before the provider earns a place in a cascade.

## What the provider is

`scripts/providers/scrim.py` (URL rendering), registered as `ProviderType.SCRIM`, and
`scripts/providers/scrim_search.py` (web search over DuckDuckGo HTML/Lite pages rendered by Scrim),
registered as `ProviderType.SCRIM_SEARCH`. Both are reachable through `resolve_direct(...)` and the
Python CLI's `--provider scrim` / `--provider scrim_search`. The Rust CLI exposes the same pair as
`ScrimProvider`/`ScrimSearchProvider` (`cli/src/providers/scrim.rs`), and the web runtime uses
`web/lib/resolvers/scrim.ts` + `scrim-sandbox.ts` for `scrim_search` and `scrim` (`extractViaScrim`).

Both providers are opt-in. When `DO_WDR_SCRIM_ENABLED=1` they are added to the default cascades
ahead of paid/LLM providers (`scrim_search` first for queries; `scrim` ahead of paid browser
extraction for URLs). When the flag is unset they are removed from every default cascade in all
three runtimes. `PROVIDER_TIERS` puts both in `FetchTier.FREE_SEARCH` because they run locally with
zero API cost. Mistral WebSearch (LLM) is opt-in via `DO_WDR_MISTRAL_ENABLED=1`.

| Setting | Default | Meaning |
| --- | --- | --- |
| `DO_WDR_SCRIM_ENABLED` | `0` | `1` enables `scrim` and `scrim_search` in the cascades. |
| `DO_WDR_MISTRAL_ENABLED` | `0` | `1` adds Mistral WebSearch (LLM) to the default query cascade. |
| `SCRIM_TIMEOUT` | `60` | Seconds of wall clock before the sandbox process is killed. |
| `SCRIM_MAX_OUTPUT_BYTES` | `5242880` | Output cap; crossing it fails the attempt instead of silently truncating. |

### Runtime coverage

| Runtime | URL `scrim` | Query `scrim_search` | Gating | Source |
| --- | --- | --- | --- | --- |
| Python resolver | Yes | Yes | `DO_WDR_SCRIM_ENABLED=1` | `scripts/providers/scrim.py`, `scripts/providers/scrim_search.py` |
| Rust CLI (`do-wdr`) | Yes | Yes | `DO_WDR_SCRIM_ENABLED=1` | `cli/src/providers/scrim.rs` |
| Web UI | Yes (only when `scrimAvailable()` is true) | Yes (only when `scrimAvailable()` is true) | `DO_WDR_SCRIM_ENABLED=1` and not `VERCEL=1` and sandbox compose file present | `web/lib/resolvers/scrim.ts`, `web/lib/resolvers/scrim-sandbox.ts` |

`scrim_search` renders `https://html.duckduckgo.com/html/?q=...` first and falls back to
`https://lite.duckduckgo.com/lite/?q=...`. Both engines are parsed alike
(`result__a` / `result-link` anchors, `result__snippet` / `result-snippet` snippets, `uddg`
redirect decoding with an exact `duckduckgo.com` / `*.duckduckgo.com` host check) and emitted as
Markdown blocks (`## title`, snippet, `[url](url)`), joined by `---`.

```mermaid
flowchart TD
    A["resolve_with_scrim(url)"] --> B{"DO_WDR_SCRIM_ENABLED=1?"}
    B -- no --> Z["None (debug log)"]
    B -- yes --> C{"is_safe_url(url)?"}
    C -- no --> Y["None (SSRF warning)"]
    C -- yes --> D{"cached?"}
    D -- yes --> E["cached ResolvedResult"]
    D -- no --> F["scripts.sandbox.runner: docker compose run --rm -T scrim"]
    F -- "no docker CLI" --> X["None (skip: not_installed)"]
    F -- "timeout / exit!=0 / over cap" --> W["None (warning)"]
    F -- stdout --> G{"len >= MIN_CHARS?"}
    G -- no --> V["None (thin output, next provider runs)"]
    G -- yes --> H["ResolvedResult(source='scrim', metadata: renderer, elapsed_ms)"]
```

The adapter never spawns `scrim` itself. `scripts/sandbox/runner.py` is its only execution path:
an argv array through `docker compose run` (no shell), a curated environment
(`PATH`, `HOME`, `DOCKER_*` — no host credentials), a deadline, and a bounded reader thread per
stream. Missing docker is `SandboxUnavailable`, which the provider turns into the structured skip
ADR-019 asks for; anything else is a warning and a fall-through.

## The boundary

`scripts/sandbox/` (see its [README](https://github.com/d-oit/do-web-doc-resolver/blob/main/scripts/sandbox/README.md) for the operator view):

```text
egress (internal network, no external route)      uplink (default bridge)
  scrim ──────────────────────────────────────▶ proxy ───────────────────▶ public internet
  untrusted page,                     deny-by-default CONNECT proxy
  SCRIM_PROXY=http://proxy:3128       audits every attempt as JSON on stderr
```

- `scrim` is attached only to the internal `egress` network, so the proxy is the only address it can
  reach. `SCRIM_PROXY` is the fork's fail-closed transport setting: an unparseable value is fatal and
  `NO_PROXY` is ignored, so a page cannot opt out of the proxy.
- The `egress` network is `internal: true` **and** sets
  `com.docker.network.bridge.gateway_mode_ipv4/ipv6: isolated`. `internal` alone stops off-host
  routing but leaves the host's bridge address on-link, so a container can still reach anything the
  Docker host listens on (measured: a host-network HTTP listener answered at the bridge gateway).
  `isolated` leaves the network without a gateway at all, so the host holds no address on it.
- `proxy` is the only dual-homed process and judges each target (`scripts/sandbox/egress_policy.py`)
  before opening a socket — port allowlist, blocked hostnames/addresses, suffix allowlist, and every
  address the name resolves to. It resolves DNS itself and pins the checked addresses, so DNS
  rebinding has no window.
- Both containers: read-only rootfs, `cap_drop: [ALL]`, `no-new-privileges`, non-root uid, bounded
  tmpfs, `pids_limit`/`mem_limit`/`cpus`, no host mounts, no host networking.
- The image is built from pinned fork commit `55cc80c` (the head of [PR #4](https://github.com/strelov1/scrim/pull/4)), checked out by
  `ARG SCRIM_COMMIT` in `Dockerfile.scrim`. PR #4 is still open upstream, so the resolver deliberately
  builds from the maintained `d-oit/scrim` fork rather than assuming an upstream release contains
  the proxy hardening.

## Evidence

| Claim | Evidence |
| --- | --- |
| Opt-in, SSRF refusal, structured skip, cap, cache, `scrim_search` parsing, routing gating | `tests/test_scrim.py` |
| Policy decisions (ports, hostnames, resolved addresses, IPv6/private ranges) | `tests/test_sandbox_egress.py` |
| Rust CLI provider names, opt-in gating, argv, DDG parsing, URL decode | `cli/src/providers/scrim.rs` (`cargo test --lib scrim`) |
| Rust CLI opt-in filters and routing order | `cli/tests/routing.rs` (`test_apply_opt_in_filters`, `test_plan_provider_order_respects_scrim_flag`) |
| Web helpers: opt-in flag, DDG decode/parse/format, sandbox argv | `web/tests/scrim.test.ts` |
| Web routing: opt-in query/URL order and Mistral gating | `web/tests/routing.test.ts` |
| End-to-end egress isolation (allowed fetch, the resolver's own runner path, host services unreachable through a differential listener probe, denied metadata, denied loopback, no direct egress when the proxy is unset, no fallback when it is unreachable) | `bash scripts/sandbox/e2e_isolation.sh` |

The e2e script judges each check from the Scrim result, the proxy's audit log, or a differential
network probe, and tears the stack down whatever the outcome. It requires a docker daemon; the unit
tests above do not.

## Deliberately not claimed

- Scrim itself is not a security boundary. It is an untrusted browser process; the sandbox is the
  boundary.
- The proxy is not a general HTTP forwarder — `CONNECT`-only, by design.
- The hardening is not a seccomp/AppArmor profile or a hardened-host substitute.
- Scrim is not a replacement for Chromium or `agent-browser`: media playback, WebGL/canvas,
  service workers, extensions, and fidelity-sensitive rendering stay with those paths.
- Hydration failures, empty shells, and thin output fall through to the next provider rather than
  being returned as content.

## Benchmark gate

The benchmark gate is the committed evidence behind how the provider is positioned in the cascade:

1. Run through the same `scripts.sandbox.runner` path — no independent browser invocation.
2. Corpus: the repository's discovery benchmark URLs plus a fixed set of JS-heavy documentation
   pages that current providers either fail or return empty shells for.
3. Compare against `mistral_browser` and `visual_clip` per URL on: success (quality score ≥ the
   no-noise threshold), latency, and cost (scrim is local, so local CPU/wall clock only).
4. Commit the raw results and the derived tier/position in `PROVIDER_TIERS` and routing profiles.

The gate is now met for opt-in use: both providers sit in `FetchTier.FREE_SEARCH` and join the
default cascades only when `DO_WDR_SCRIM_ENABLED=1`.

## Benchmark results (2026-12-10)

Run with `scripts/bench_scrim.py` over the committed corpus
[`tests/fixtures/scrim_bench_cases.json`](../tests/fixtures/scrim_bench_cases.json) (8 JS-heavy +
6 static-control documentation URLs); raw per-URL results in
[`docs/benchmarks/scrim_bench_results.json`](../docs/benchmarks/scrim_bench_results.json). The
sandbox images were built from pinned fork commit `55cc80c`, and
`scripts/sandbox/e2e_isolation.sh` passed 7/7 immediately before the run.

| Provider | Acceptable / total | Mean quality | Mean latency | p95 latency |
| --- | --- | --- | --- | --- |
| `scrim` | **12 / 14** | 1.0 | 2.1 s | 3.8 s |
| `visual_clip` | 0 / 14 (13 resolved) | 0.5 | 4.0 s | 4.9 s |
| `mistral_browser` | skipped — invalid API key (401) in the benchmark environment | — | — | — |

`scrim_search` is not part of this corpus; the benchmark measures URL extraction only.

- Success is `score_content(content).acceptable`, the cascade's own gate. Scrim extracted
  acceptable content from 6/8 JS-heavy pages and 6/6 static controls. Its two misses are the
  hardest client-rendered SPAs in the corpus (`rxjs.dev/api`: 6 chars; `angular.dev`: 263 chars) —
  scrim renders them but its markdown extraction of the app shell stays thin, and the provider
  correctly falls through instead of returning shells.
- `visual_clip` captures and CLIP-ranks screenshots (a stale-event-loop bug in
  `ScreenshotEngine._ensure_browser` that failed every call after the first was fixed in the same
  effort), but its VLM captioning step received 401 from both Mistral and OpenRouter keys, so it
  returned only short fallback text: resolved, never acceptable in this environment.
- `mistral_browser` could not be measured: the environment's `MISTRAL_API_KEY` is rejected (401).

### Tier / position decision

`scrim` and `scrim_search` use `FetchTier.FREE_SEARCH` in `PROVIDER_TIERS` and join the default
cascades whenever `DO_WDR_SCRIM_ENABLED=1` is set (and are absent otherwise). They run ahead of
paid/LLM providers, so an enabled sandbox uses local rendering and local search before any paid
provider. The `mistral_browser` comparison column is still missing from the benchmark (auth), so
the Mistral column in the table above remains unmeasured; rerun `python scripts/bench_scrim.py` with
a valid `MISTRAL_API_KEY` to fill it.

The provider is enabled by opt-in only; the benchmark gate does not turn it on by default. The
Scrim evaluation issue (issue 718) was closed on 2026-12-10, and the implementation shipped in
PR #848 (2026-12-31).

### Reproducing

```bash
# Build the sandbox images once
docker compose -f scripts/sandbox/compose.yaml build

# Verify the egress boundary (7 checks)
bash scripts/sandbox/e2e_isolation.sh

# Re-run the benchmark
python scripts/bench_scrim.py
```

`scripts/bench_scrim.py` defaults to `--corpus tests/fixtures/scrim_bench_cases.json` and
`--output docs/benchmarks/scrim_bench_results.json`.
