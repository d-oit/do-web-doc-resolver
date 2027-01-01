# Known Issues

## Rust dependency warnings requiring upstream changes

- **Reviewed**: 2026-12-07; `cargo audit` and `cargo deny` exit successfully.
- **Unmaintained serialization**:
  [RUSTSEC-2025-0141](https://rustsec.org/advisories/RUSTSEC-2025-0141)
  was withdrawn from the RustSec advisory DB, so the `deny.toml` ignore was
  removed (#760). bincode 1.3.3 itself is still in the tree via
  `chaotic_semantic_memory` and `libsql`, with no patched release available;
  kept as a watching item.
- **Chrono unmaintained**: [RUSTSEC-2026-0543](https://rustsec.org/advisories/RUSTSEC-2026-0543)
  flags `chrono 0.4.45` as unmaintained. The CLI uses it only for timestamp
  formatting on routing-memory entries; no maintained in-range replacement
  exists. The advisory is ignored in `deny.toml` and the dependency should be
  revisited with a migration to `time`.
- **HTTP/2**: [RUSTSEC-2026-0258](https://rustsec.org/advisories/RUSTSEC-2026-0258)
  is fixed only in h2 >=0.4.16. The existing exception covers h2 0.3.27 through
  `libsql` / `tonic` 0.11 / `hyper` 0.14. It cannot be patched within that API line.
- **Duplicate versions**: the old libsql HTTP stack and reqwest's modern stack
  require incompatible major versions. Cargo deny continues reporting these;
  no broad suppression or forced incompatible dependency unification is added.
- **Policy cleanup**: removed unused license grants and an unused ring license
  clarification; ShellCheck no longer encounters dead changelog path assignments.

## Provider Alert: DuckDuckGo unstable

- **Date**: 2026-04-20
- **Issue**: DuckDuckGo provider is consistently returning empty results or failing connectivity checks in the current environment.
- **Action Taken**: Deprioritized DuckDuckGo in the routing logic.
- **Status**: Monitoring for stability.

## Provider Regression: Firecrawl missing in Web UI

- **Date**: 2026-05-05
- **Issue**: Firecrawl provider was functional in backend runtimes but omitted from `web/app/constants.ts`, causing it to be hidden from the Sidebar and Settings.
- **Action Taken**: Restored 'firecrawl' to `PROVIDERS` list and `PROFILES` in `web/app/constants.ts`. Added `web/tests/e2e/firecrawl-visibility.spec.ts` to verify UI visibility.
- **Status**: Resolved.
- **Prevention**: Any new provider added to the backend MUST also be registered in `web/app/constants.ts` to be visible in the Web UI.

## Provider Alert: serper unstable

- **Date**: 2026-06-20
- **Issue**: Status code 403: {"message":"Unauthorized.","statusCode":403}
- **Action Taken**: Deprioritized serper in the routing logic.
- **Status**: Monitoring for stability.

## Provider Alert: firecrawl unstable

- **Date**: 2026-06-20
- **Issue**: The read operation timed out
- **Action Taken**: Deprioritized firecrawl in the routing logic.
- **Status**: Monitoring for stability.

## Provider Alert: serper unstable

- **Date**: 2026-07-20
- **Issue**: Status code 403: {"message":"Unauthorized.","statusCode":403}
- **Action Taken**: Deprioritized serper in the routing logic.
- **Status**: Monitoring for stability.

## Provider Alert: serper unstable

- **Date**: 2026-08-20
- **Issue**: Status code 403: {"message":"Unauthorized.","statusCode":403}
- **Action Taken**: Deprioritized serper in the routing logic.
- **Status**: Monitoring for stability.

## Resolved: npm tooling audit warnings

- **Date**: 2026-11-03
- **Action**: Removed unused legacy ESLint configuration packages, constrained the
  remaining named-API minimatch consumers to patched 11.0.4, and updated Joi to 18.3.1.
- **Advisories**: [minimatch amplification](https://github.com/advisories/GHSA-g3hv-75wg-m249)
  and [Joi quadratic splitting](https://github.com/advisories/GHSA-4528-x5fx-h6hg).
- **Status**: `npm audit --audit-level=low` reports zero vulnerabilities, including
  development dependencies. The prior braces exception is obsolete; the existing
  micromatch-to-picomatch override removes that dependency.
- **Prevention**: CI audits all dependency severities rather than keeping separate
  relaxed development and production thresholds.

## Semantic Health Audit: September 2026

- **Date**: 2026-09-14
- **Summary**: Executed `do-wdr` CLI benchmark audit across 5 standard documentation URLs (`docs.python.org/3/library/os.html`, `doc.rust-lang.org/std/fs/index.html`, `developer.mozilla.org/en-US/docs/Web/JavaScript`, `docs.python.org/3/library/sys.html`, `doc.rust-lang.org/std/path/struct.Path.html`).
- **Results**: Semantic cache hit rate = 100% (5/5), Cache hit latency = 1ms (well within the < 200ms threshold), Quality synthesis score = 1.0 (exceeds the >= 0.85 threshold).
- **Status**: Healthy. Python-Rust bridge integration operating with zero bottlenecks; embedding retrieval logic and cache redundancy pruning remain fully optimized.

## Semantic Health Audit: October 2026

- **Date**: 2026-10-12
- **Summary**: Executed `do-wdr` CLI benchmark audit across 5 standard documentation URLs (`docs.python.org/3/library/stdtypes.html`, `doc.rust-lang.org/std/index.html`, `developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array`, `pkg.go.dev/std`, `react.dev/learn`).
- **Results**: Semantic cache hit rate = 100% (5/5), Cache hit latency = 1ms (well within the < 200ms threshold), Quality synthesis score = 1.0 (exceeds the >= 0.85 threshold).
- **Status**: Healthy. Python-Rust bridge integration operating with zero bottlenecks; embedding retrieval logic and cache redundancy pruning remain fully optimized.

## Semantic Health Audit: October 19, 2026

- **Date**: 2026-10-19
- **Summary**: Executed `do-wdr` CLI benchmark audit across 5 standard documentation URLs (`docs.python.org/3/library/os.html`, `doc.rust-lang.org/std/fs/index.html`, `developer.mozilla.org/en-US/docs/Web/JavaScript`, `pkg.go.dev/net/http`, `react.dev/reference/react`).
- **Results**: Semantic cache hit rate = 100% (5/5), Cache hit latency = 1ms (well within the < 200ms threshold), Quality synthesis score = 1.0 (exceeds the >= 0.85 threshold).
- **Status**: Healthy. Python-Rust bridge integration operating with zero bottlenecks; embedding retrieval logic and cache redundancy pruning remain fully optimized.

## Resolved: Scrim local rendering provider

- **Date**: 2026-11-21; **Resolved**: 2026-12-31
- **Issue**: #718 proposes Scrim as an optional local JavaScript-rendering provider.
- **Blocker**: The upstream `ureq` client used direct HTTP/HTTPS agents, followed
  redirects manually, and reused the same path for subresources with no
  documented fail-closed proxy or request-policy hook. The resolver's existing
  SSRF checks cannot observe page-initiated subrequests in a separate process.
- **Resolution**: The `d-oit/scrim` fork (pinned commit `55cc80c`) added fail-closed
  `SCRIM_PROXY` support and the sandbox in `scripts/sandbox/` proves deny-by-default
  egress (7/7 checks). PR #848 implemented `scrim` (URL) and `scrim_search` (query)
  in Python, Rust CLI and Web, opt-in via `DO_WDR_SCRIM_ENABLED=1`, and made
  `mistral_websearch` opt-in via `DO_WDR_MISTRAL_ENABLED=1`.
- **Status**: Resolved. See [ADR-019](../docs/adr/ADR-019-scrim-deferred.md) and
  [SCRIM_EVALUATION.md](SCRIM_EVALUATION.md).

## Known Gap: session cookie is not authorization

- **Date**: 2026-10-03
- **Issue**: `DELETE /api/cache` and `DELETE /api/records` require a `ui-session` cookie, but the cookie value is client-supplied and unverified. Anyone can obtain one by calling any endpoint that sets it, so the check stops anonymous `curl` and nothing more.
- **Why it is still worth having**: the realistic abuse is an unauthenticated script, and the cookie check is the cheapest thing that raises the bar. It is not an access control boundary and should not be described as one.
- **Follow-up**: sign the session value server-side (HMAC over a random secret, or a platform-issued session) so the check becomes real authorization. `hasSessionCookie` in `app/api/records/route.ts` carries the same caveat in code.
- **Related**: the records store in `lib/records.ts` is a single process-global map with no per-session partitioning, so `GET /api/records` returns every user's records and `GET /api/records?q=` searches across them. Partitioning is a schema change and is out of scope for the current work.
- **Status**: Resolved (2026-11-26). `web/lib/session.ts` issues HMAC-signed, HttpOnly, SameSite=Lax, Secure-in-production session tokens with a sliding 7-day lifetime, and `resolveSession` is the only source of the session id used by the routes. Records (`lib/records.ts`), history (`app/api/history/route.ts`) and analytics (`app/api/analytics/route.ts`) are partitioned per verified session; forged or malformed cookies resolve to a fresh empty session. Residual limitation: stores remain in-memory and process-local, so multi-instance deployments must set `SESSION_SECRET` and move to durable storage (see web/README.md, "Session & Data Privacy").

## Resolved: request-body limits cover all POST handlers

- **Date**: 2026-10-03; **Resolved**: 2026-12-08
- **Issue**: `readJsonWithLimit` in `web/lib/body-limit.ts` initially bounded only `POST /api/records`; other handlers used bare `request.json()`.
- **Why**: App Router has no `bodyParser.sizeLimit` equivalent, so the cap has to be applied in code at each entry point.
- **Status**: Resolved. All four POST handlers (`POST /api/records`, `POST /api/resolve`, `POST /api/history`, `POST /api/ui-state`) now read via `readJsonWithLimit` and return 413 on `BodyTooLargeError`, each covered by a 413 test (`records-route`, `resolve-body-limit`, `history-route`, `ui-state-route`).

## Provider Alert: duckduckgo unstable

- **Date**: 2026-11-29
- **Issue**: No results found.
- **Action Taken**: Deprioritized duckduckgo in the routing logic.
- **Status**: Monitoring for stability.

## Provider Alert: duckduckgo unstable

- **Date**: 2026-12-20
- **Issue**: No results found.
- **Action Taken**: Deprioritized duckduckgo in the routing logic.
- **Status**: Monitoring for stability.
