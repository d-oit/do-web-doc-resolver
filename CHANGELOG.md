## [0.7.1] - 2026-12-31

### Fixed

- prevent pnpm override drift and run main CI after auto-merge

### Dependencies

- bump js-yaml from 4.3.2 to 4.3.3 in /cli/ui in the npm_and_yarn group across 1 directory (#851)

## [0.7.0] - 2026-12-31

### Added

- add opt-in Scrim rendering and Scrim-backed search across resolvers (#848)
- **Web**: render web UI via server-driven UI descriptors
- **CLI**: expose stable JSON error codes for cache-only failures (#842)
- **CLI**: add --cache-only URL lookup and skip prewarm with --skip-cache (#833)

### Changed

- **Docs**: document opt-in Scrim providers across repo and skills (#850)

### Fixed

- **Web**: remove e2e flakes by waiting for app-loaded instead of domcontentloaded (#849)
- **Web**: suppress Biome noThenProperty in remaining SDUI descriptors
- **Web**: suppress Biome noThenProperty in sidebar descriptor
- **Web**: suppress Biome noThenProperty in search and settings descriptors
- **Web**: suppress Biome noThenProperty in SDUI descriptors
- **Web**: clear Codacy findings in HomeClient
- **Web**: clear Codacy findings in Sidebar component
- **Web**: clear Codacy findings in SDUI resolver
- **Web**: clear Codacy findings in ProfileCombobox component
- **Web**: clear Codacy findings in MainContent component
- **Web**: clear Codacy findings in History component
- **Web**: clear Codacy findings in SDUI renderer
- **Web**: clear Codacy findings in SDUI components and helpers
- **CLI**: keep query cache identities distinct (#844)
- **Web**: keep HomeClient within the 500-line source limit
- **Web**: address Codacy findings in SDUI home client and UI route
- auto-retry cancelled release jobs (#831)

### Dependencies

- bump the npm-deps group in /web with 4 updates (#838)
- bump postcss-selector-parser (#847)
- **Web**: bump minimatch override to 11.0.31 for GHSA-p9q2-3w37-w9wr
- bump the cargo-deps group in /cli with 2 updates (#837)

## [0.6.0] - 2026-12-23

### Added

- **Web**: show the winning provider and export source links with each result (#815)
- **Web**: add NDJSON streaming cascade progress to resolver API and UI (#807)
- add Wikipedia, Brave, and Mojeek query providers (#805)

### Changed

- **Docs**: mark Plan 22 Wave C2 done (#809)
- **Docs**: mark Plan 22 Wave C1 done (#806)

### Fixed

- dispatch release workflow after auto-release tags main (#828)
- **Web**: mock DNS in char-limit URL test (#827)
- enforce provider selection and spending limits (#820)
- only annotate issues merged into the default branch (#818) (#819)
- **Web**: parse JSON and streamed Exa MCP responses consistently (#814)
- leave outdated review threads open (#816)
- **Web**: apply quality thresholds before selecting and caching results (#813)
- require retrieval evidence from Mistral adapters (#812)
- enforce requested character limit on assembled and cached Markdown (#810)
- **Web**: reserve parallel attempts before dispatch and enforce a shared deadline (#785) (#808)
- **Web**: Skip ineligible providers without terminating the free cascade (#804)
- approve CI runs for bot-created release PRs (#802)
- guard artifact uploads and make evidence retry-safe (#801)
- **CLI**: prevent UTF-8 boundary panic in synthesis truncation (#799)

### Dependencies

- **Web**: bump axios override to 1.23.0 (#830)
- bump typescript from 6.0.3 to 7.1.2 in /web (#825)
- bump the npm-deps group in /web with 10 updates (#824)
- bump the github-actions group with 3 updates (#826)
- bump the cargo-deps group in /cli with 3 updates (#823)
- bump vite (#817)

## [0.5.1] - 2026-12-15

### Fixed

- upload hidden do-harness evidence artifacts (#800)
- **Web**: cap cached resolutions per session (#798)
- **Web**: scope cache deletion to the caller session (#795)
- **Web**: scope cached resolutions to session and request options (#783)
- keep distinct URLs separate in semantic caches (#782) (#791)

### Dependencies

- bump dtolnay/rust-toolchain (#780)
- bump the cargo-deps group in /cli with 2 updates (#779)
- bump the npm-deps group in /web with 7 updates (#781)

## [0.5.0] - 2026-12-11

### Added

- run the ADR-019 scrim benchmark gate (#773)

## [0.4.0] - 2026-12-08

### Added

- automated release proposals adapted from do-harness (#765)
- instrument remaining providers with typed failures (#754)
- typed provider failures plus bounded retry (#753)
- add the sandboxed scrim JS-rendering provider (#749)
- add optional local scrim JS-rendering provider (#741)
- add context routing, discovery, and native harness (#719)
- **Web**: improve external link accessibility in result cards (#707)
- add optional quality harness sensors (#683)
- monthly quality synthesis review for November 2026 (#701)
- **Web**: add semantic heading and accessible target labels to ResultCard (#686)
- align synthesis prompt template with 2026 standards (#675)
- **Web**: convert keyboard shortcuts modal to semantic list markup (#673)
- monthly quality synthesis review for October 2026 (#656)
- **Web**: add aria-valuetext to max chars range slider (#649)
- **Web**: add missing keyboard focus indicators and aria labels (#639)
- **Web**: wrap visual dismiss symbols in aria-hidden spans (#628)
- **Docs**: update synthesis example output for 2026 standards (#610)
- **Web**: add aria-describedby to keyboard shortcuts modal (#600)
- **Web**: add api key visibility toggles and fix label bindings (#583)
- **CLI**: close out cache pre-warming with tests, config, and docs (#570)
- **Web**: implement consistent visual focus indicators across all web UI components (#557)
- add missing test coverage, cache pre-warming, and security tests
- **Web**: add close button to mobile sidebar (#535)
- **Web**: improve accessibility and micro-UX of the web interface
- align synthesis prompts with 2026 standards
- align synthesis logic with 2026 standards
- align synthesis prompt with 2026 standards
- **CLI**: optimize semantic cache metrics and redundancy pruning
- add bot-challenge detection + auto-escalation signal (#512)
- **Web**: improve navigation accessibility with proper ARIA states (#506)
- add FetchTier enum and stealth escalation layer (#509)
- apply FetchTier sort to eligible list (#488)
- add FetchTier enum and provider tier mapping (#488)
- introduce ReadonlyResolverProtocol (#508)
- wire visual_clip provider into URL resolution cascade
- implement visual_resolver.py with ScreenshotEngine, ClipEncoder, VlmCaptioner
- **Security**: add comprehensive security-scan workflow
- add do-wdr-visual-resolver agent skill scaffold
- **CLI**: optimize semantic cache latency reporting and redundancy pruning
- **Web**: improve ProfileCombobox keyboard accessibility and focus management (#471)
- **Synthesis**: align quality synthesis with June 2026 standards

### Changed

- **Docs**: refresh stale harness and gate references post v0.8.0 (#769)
- **Docs**: mark request-body limit gap resolved (#767)
- **Docs**: dedupe skill matrix, document since and CI env (#764)
- **Docs**: refresh Rust advisory review state (#761)
- **CLI**: split oversized modules to enforce 500-line gate (#755)
- Revert "feat(resolver): add optional local scrim JS-rendering provider (#741)" (#744) (49c8bb2)
- **Docs**: reconcile README runtime versions and provider cascade (#738)
- **Docs**: add security and change-validation matrix to canonical skills (#739)
- **Docs**: align monthly quality synthesis standards for November 2026 (#708)
- **Docs**: record semantic health audit for November 2026 (#702)
- **CLI**: optimize domain matching and anchor scoring (#697)
- **Docs**: update semantic health audit summary for October 26, 2026 (#689)
- **Docs**: update semantic health audit results for october 2026 (#677)
- **Docs**: record Wave B merge as PR #668 (#669)
- **Docs**: record October 2026 semantic health audit results (#662)
- **CLI**: optimize html entity decoding with byte slice lookahead (#661)
- Semantic Health Audit and Bias Scorer Domain Optimizations (#657) (f66ea9b)
- **CLI**: eliminate heap allocation for block tags in strip_html (#650)
- **CLI**: optimize quality scoring and deterministic merge allocations (#640)
- **Docs**: update human-facing docs and AGENTS.md workflow (#647)
- **Docs**: update semantic health audit in ISSUES.md (#623)
- Verify nightly bridge build and JS-heavy markdown integration (#626) (686a03e)
- **Docs**: update README, AGENTS.md, and project docs (#603)
- **Docs**: update semantic health audit for September 2026 (#611)
- **CLI**: bound word counting iteration in score_result (#609)
- **Docs**: analyze semantic cache and bridge metrics for August 2026 (#605)
- **CLI**: update semantic health report for August 2026 (#597)
- **CLI**: avoid heap allocation in bias scorer spam check (#595)
- **CI**: lint live PR title/body instead of stale event payload (#579)
- **Docs**: ADR-017 defer libsql-sqlite3-parser update (#578)
- remove dead code, split utils into package, expand config output (#575)
- **CLI**: drop unnecessary Sync bound on prewarm resolve closure (#573)
- **Docs**: add dependabot auto-merge Monday verification SOP (#568)
- **Docs**: add august 2026 semantic health summary (#559)
- build(deps)(deps): bump the cargo-deps group across 1 directory with 11 updates (#561) (53a897c)
- short-circuit quality score checks (#556)
- **Docs**: align synthesis prompt templates with latest 2026 standards (#551)
- Add plans directory to Codacy ignore list (#550) (f266dd6)
- **Docs**: add Codacy issue resolution protocol to AGENTS.md and codacy skill
- build(deps)(deps): bump regex in /cli in the cargo-deps group (0c75fed)
- **CLI**: optimize deterministic merge and fix security vulnerability
- **CLI**: optimize deterministic merge by reducing line allocations
- Align synthesis with July 2026 standards (#511) (90e34f4)
- Feat/ux nav accessibility 14679484262795094248 (#510) (7b4b41e)
- add trafilatura/readability content-clean mode (#505)
- Optimize quality scoring with regex early-exit (#507) (95dabf2)
- **Docs**: update GOAP state after SSRF hardening completion
- **Docs**: add Codacy rules to swarm skill and references
- **Docs**: add CI and Codacy merge rules to AGENTS.md
- **Docs**: update MAX_LINES_AGENTS_MD to 200 in AGENTS.md
- **Docs**: update human-facing docs and AGENTS.md workflow reference
- **Docs**: align synthesis logic with 2026 LLM-ready standards
- **CLI**: optimize content compaction and quality scoring
- **CLI**: optimize semantic cache and synthesis quality
- **Docs**: update version to v0.3.9

### Fixed

- **CLI**: apply clippy uninlined_format_args and cargo fmt (#760)
- pin the fail-closed fork revision (#750)
- rebase file-size gate onto latest main (#752)
- **CLI**: move pnpm overrides to workspace file for pnpm 11 compat (#751)
- **Web**: make session expiry test deterministic (#748)
- prioritize Serper over DuckDuckGo (#743)
- **Security**: distributed rate limiting and trusted client identity (#737)
- **Security**: pin outbound fetches to validated DNS addresses (#735)
- **Security**: restrict Next.js image optimizer to no remote hosts (#736)
- **Security**: sign sessions and partition records/history per session (#724) (#734)
- migrate Firecrawl integrations to v2 (#723)
- address checkout and reqwest audit warnings (#705)
- **Security**: patch high-severity OpenCode dependencies (#706)
- stop routing changes when every provider probe fails (#698)
- **CLI**: preserve URL identity and provider scope in CSM cache (#682)
- **Security**: enforce body size limits on API route handlers (#674)
- complete plan 22 Wave B (#668)
- **Security**: close Wave A correctness and hardening gaps (#655)
- **Security**: prevent SSRF in firecrawl and mistral_browser url resolvers (#627)
- **Security**: harden web SSRF validation for non-canonical IPs (#594)
- **Web**: repair cli/ui Storybook build (missing deps + mdx misname) (#580)
- remove dead dependabot npm /packages entry
- combine and re-score query results on semantic cache hit (#552)
- **Security**: resolve npm audit vulnerabilities and fix pre-existing CI failures
- improve HTML stripping and fix linting
- improve HTML stripping with quote-aware tag parsing
- preserve indentation in direct_fetch code blocks
- optimize semantic cache telemetry and sync logic
- fix unawaited coroutine warning in mock_thread_func
- resolve DeepSource Python warnings in skills snapshot (#504)
- **Security**: harden BLOCKED_NETWORKS with cloud metadata endpoints (#503)
- exclude Bandit checks in test files
- add CVE-2026-41305 to Trivy ignore for postcss
- resolve remaining security scan failures
- set cargo-deny manifest-path to ./cli/Cargo.toml
- update cargo-deny-action to v2.0.20 for CVSS 4.0 support
- **Security**: resolve npm vulnerabilities and add CI merge guard rails
- resolve pre-existing markdownlint and cargo deny failures

### Dependencies

- bump the npm-deps group in /web with 7 updates (#757)
- bump the github-actions group across 1 directory with 4 updates (#758)
- pin do-harness v0.8.0 CLI, skill, and workflow (#763)
- bump blake3 in /cli in the cargo-deps group (#756)
- bump EmbarkStudios/cargo-deny-action (#747)
- bump the npm-deps group in /web with 8 updates (#746)
- bump the cargo-deps group in /cli with 4 updates (#745)
- standardize Python dev dependencies and verify install paths (#740)
- bump EmbarkStudios/cargo-deny-action (#722)
- bump the npm-deps group in /web with 7 updates (#721)
- bump the cargo-deps group in /cli with 2 updates (#720)
- bump the npm-deps group in /web with 7 updates (#713)
- bump the github-actions group with 2 updates (#714)
- bump toml in /cli in the cargo-deps group (#712)
- bump the github-actions group with 5 updates (#711)
- bump the npm-deps group in /web with 12 updates (#710)
- bump the cargo-deps group in /cli with 2 updates (#709)
- bump the npm_and_yarn group across 1 directory with 5 updates (#700)
- bump reviewdog/action-actionlint (#704)
- bump the npm-deps group in /web with 7 updates (#703)
- bump follow-redirects from 1.16.1 to 1.16.2 in /web (#699)
- bump the github-actions group with 3 updates (#692)
- bump the npm-deps group in /web with 5 updates (#691)
- bump tokio in /cli in the cargo-deps group (#690)
- bump follow-redirects from 1.16.0 to 1.16.1 in /web (#685)
- bump the github-actions group with 2 updates (#678)
- bump the npm-deps group in /web with 13 updates (#676)
- bump the npm-deps group in /web with 11 updates (#664)
- bump the github-actions group with 5 updates (#665)
- bump the cargo-deps group in /cli with 2 updates (#663)
- bump the github-actions group with 2 updates (#659)
- bump the npm-deps group in /web with 6 updates (#658)
- clear fast-uri, js-yaml and toml advisories (#652)
- bump vitest and @vitest/coverage-v8 to 5.0.3 in /web (#651)
- clear brace-expansion and axios advisories (#648)
- bump the npm-deps group across 1 directory with 9 updates (#644)
- bump reviewdog/action-actionlint in the github-actions group (#645)
- bump thiserror in /cli in the cargo-deps group (#643)
- bump the github-actions group with 2 updates (#637)
- bump clap in /cli in the cargo-deps group (#633)
- bump the npm-deps group in /web with 10 updates (#624)
- bump pnpm/action-setup in the github-actions group (#625)
- bump toml in /cli in the cargo-deps group (#622)
- bump joi from 18.2.3 to 18.2.8 in /web (#618)
- bump the github-actions group with 2 updates (#616)
- bump the npm-deps group in /web with 11 updates (#613)
- bump toml in /cli in the cargo-deps group (#612)
- bump browserslist from 4.28.4 to 4.28.8 in /web (#607)
- bump @humanfs/node from 0.16.7 to 0.16.8 in /web (#606)
- bump the npm-deps group across 1 directory with 10 updates (#604)
- bump blake3 in /cli in the cargo-deps group (#598)
- patch h2 advisory and document tonic 0.3 chain ignore (#593)
- bump the github-actions group with 2 updates (#588)
- bump the npm-deps group in /web with 8 updates (#587)
- bump the cargo-deps group in /cli with 3 updates (#586)
- bump vulnerable dev deps in cli/ui pnpm toolchain (#577)
- auto-merge dependabot patch/minor PRs
- bump the github-actions group across 1 directory with 9 updates (#562)
- fix security overrides in npm-deps group bump (#560)
- bump the npm-deps group across 1 directory with 8 updates (#522)
- bump the npm-deps group in /web with 9 updates
- bump EmbarkStudios/cargo-deny-action
- bump the npm-deps group across 1 directory with 3 updates (#502)
- bump the github-actions group across 1 directory with 4 updates
- bump Rust toolchain to 1.89 for cargo-audit deps
- bump Rust toolchain to 1.88 for cargo-audit compatibility
- bump mockall from 0.14.0 to 0.15.0 in /cli
- bump the github-actions group with 3 updates (#465)
- bump the npm-deps group in /web with 5 updates (#466)
- bump @types/node from 25.9.3 to 26.0.1 in /web (#467)

## [Unreleased]

### Added

- **Harness**: adopt the native `do-harness` v0.8.0 contract with signal sets,
  strict evidence CI, and a real-CLI dogfood regression (#715).
- **Resolver**: context-aware query routing keys, structured attempt outcomes,
  evidence-gated ranking, versioned persistence, and a shared evaluation
  fixture set (#716).
- **Resolver**: bounded alternative-source discovery with four observable
  strategy families, provenance, verification, deduplication, and an offline
  benchmark (#717).
- **Docs**: ADR-019 records the Scrim security gate and the upstream proxy
  capability required before an adapter can be enabled (#718).
- **Ops**: `scripts/verify_state.py` checks every routing-memory and cache
  entry, including sqlite-vec linkage.
- **Security**: override OpenCode's transitive `effect` to the patched
  `4.0.0-beta.103` and record the reviewed chrono unmaintained advisory.

### Changed

- **Harness**: remove the repository-specific Python harness runner; the
  native CLI is authoritative and `quality_gate.sh` remains a thin alias of
  `verify.sh --full`.
- **Resolver**: routing memory persists schema v2 and migrates legacy flat
  files and the old aggregate `query` bucket.
- **Resolver**: discovery runs only after a failed or low-quality primary, so
  successful resolutions pay no additional cost.

### Fixed

- **Security**: add a reproducible OpenCode npm manifest with patched `zod` and `toml` overrides.
- **CI**: audit the OpenCode npm lockfile in the security workflow.
- **CI**: patch npm audit findings and replace deprecated commitlint dependencies.
- **Web**: set explicit Next.js workspace roots and use native-compatible Vitest configuration.
- **Test**: make record-expiration checks independent of wall-clock timing.
- **CLI UI**: pin pnpm, synchronize its lockfile, and repair the default button story renderer.
- **Storybook**: remove the unused story glob; upstream eval and bundle-size warnings remain visible.
- **CI**: pin workflow-managed Ubuntu runners to 24.04, avoiding migration notices.
- **CLI**: update reqwest to 0.13 and use its renamed `rustls` feature.
- **CI**: set checkout's initial branch to `main` to avoid Git's default-branch warning.
- **CI**: install Trivy from its checksummed GitHub release assets to bypass the unresolved `get.trivy.dev` host.

## [0.3.10] - 2026-08-11

### Added

- **CLI**: close out cache pre-warming — offline integration tests, `[routing.prewarm]` config block, documentation (#570)
- **CI**: nightly integration test for JS-heavy LLM-ready markdown (#571)
- **Cascade**: FetchTier enum and stealth escalation layer for provider tier mapping (#509, #488)
- **Resolver**: ReadonlyResolverProtocol for typed provider callables (#508)
- **Resolver**: visual_clip provider wired into URL resolution cascade
- **Resolver**: trafilatura/readability content-clean mode for improved extraction (#505)
- **Providers**: bot-challenge detection and auto-escalation signal in direct_fetch (#512)
- **UX**: close button to mobile sidebar (#535)
- **UX**: navigation accessibility with proper ARIA states (#506, #510)
- **UX**: accessibility and micro-UX improvements to web interface (#434)
- **Security**: comprehensive security-scan workflow (ShellCheck, Trivy, CodeQL, dependency audit)
- **Security**: cloud metadata endpoints hardened in BLOCKED_NETWORKS (#503)
- **CI**: yaml-lint, markdown-lint, and commitlint workflows
- **Agents**: do-wdr-visual-resolver skill scaffold
- **Agents**: Codacy issue resolution protocol in AGENTS.md and codacy skill

### Changed

- **CLI**: refactor dead-code removal, split utils into package, expand config output (#575)
- **CLI**: drop unnecessary Sync bound on prewarm resolve closure (#573)
- **Resolver**: align synthesis logic with 2026 LLM-ready standards (#511)
- **CLI**: optimize semantic cache metrics and redundancy pruning
- **CLI**: optimize deterministic merge reducing line allocations
- **CLI**: optimize content compaction and quality scoring
- **CLI**: optimize quality scoring with regex early-exit (#507)
- **Web**: ProfileCombobox keyboard accessibility and focus management (#471)
- build(deps): bump the npm-deps group across multiple updates (#502, #522)
- build(deps): bump regex from 1.12.4 to 1.13.0 in /cli
- build(deps): bump mockall from 0.14.0 to 0.15.0 in /cli
- ci(deps): bump EmbarkStudios/cargo-deny-action
- ci(deps): bump the github-actions group with multiple updates

### Fixed

- **Security**: resolve npm audit vulnerabilities and fix pre-existing CI failures (#502)
- **Security**: add CVE-2026-41305 to Trivy ignore for postcss
- **Resolver**: improve HTML stripping with quote-aware tag parsing
- **Resolver**: preserve indentation in direct_fetch code blocks
- **Resolver**: optimize semantic cache telemetry and sync logic
- **Test**: fix unawaited coroutine warning in mock_thread_func
- **CI**: resolve DeepSource Python warnings in skills snapshot (#504)
- **CI**: resolve pre-existing markdownlint and cargo deny failures
- **CI**: set cargo-deny manifest-path to ./cli/Cargo.toml
- **CI**: update cargo-deny-action to v2.0.20 for CVSS 4.0 support
- **CI**: bump Rust toolchain to 1.89 for cargo-audit compatibility
- **CI**: exclude Bandit checks in test files
- **CI**: fix action versions in lint workflows

## [0.3.9] - 2026-06-20

### Added

- **CLI**: enable semantic-cache by default
- **Web**: enhance result card accessibility and interactive feedback consistency (#450)
- async-aware locks for Rust CLI (Plan 03 Opt 8)
- shared reqwest Client for Rust CLI (Plan 03 Opt 7)
- Python async migration + CI improvements
- **Web**: improve input intent and button accessibility (#434)

### Changed

- **Docs**: update plans/ folder with latest progress
- **Docs**: update AUDIT.md and README.md after PR #455 merge
- **Docs**: refresh AUDIT.md timestamp, add merged PRs #450-#452, flag query.rs over limit (#453)
- Optimize HTML entity decoding in direct_fetch provider (#451) (be0df36)
- Enhance Provider Monitoring and Routing Logic (#452) (5b2a156)
- build(deps)(deps-dev): bump js-yaml from 4.1.1 to 4.2.0 in /web (#447) (2a53733)
- build(deps)(deps-dev): bump form-data from 4.0.5 to 4.0.6 in /web (#448) (8a9f958)
- build(deps)(deps-dev): bump vite from 8.0.10 to 8.0.16 in /web (#445) (7058076)
- Optimize and harden Python-Rust bridge parsing (#446) (40bb016)
- **Performance**: optimize semantic cache and achieve parity
- **Performance**: optimize semantic cache and fix config merge
- build(deps)(deps-dev): bump the npm-deps group in /web with 7 updates (e09318f)
- build(deps)(deps-dev): bump @next/eslint-plugin-next in /web (071e5a0)
- build(deps)(deps): bump next from 15.5.18 to 16.2.9 in /web (c394498)
- build(deps)(deps): bump regex (48bd9e9)
- request coalescing (Plan 03 Opt 10)
- reuse ThreadPoolExecutor (Plan 03 Opt 1)
- true parallel provider launch (Plan 03 Opt 9)
- L1 in-memory TTL cache (Plan 03 Opt 4)
- HTTP/2 + keep-alive for Python and Rust (Plan 03 Opt 3)
- early quality exit in Python cascade (Plan 03 Opt 6)
- eliminate busy-polling in Python cascade (Plan 03 Opt 2)
- **Web**: reduce cyclomatic complexity and fix JS-0067 anti-patterns in results.ts (#438)
- **Web**: reduce component complexity and improve regex correctness (#436)
- Align quality synthesis logic with 2026 standards (#437) (2ce80f2)
- **CLI**: optimize quality scoring with single-pass regex and efficient line counting (#435)
- Update badge links and improve README formatting (b9c1260)
- Improve LaTeX and JS-heavy site parsing in Rust CLI (#433) (9394d31)

### Fixed

- **Security**: add content security policy and security headers (#449)
- address DeepSource provider merge warning (#444)
- reduce config merge complexity (#444)
- address PR review feedback (#444)
- black formatting for providers
- mypy and black compatibility for Python 3.12
- black formatting
- ruff lint errors in cache and tavily
- update test mocks and add get_session to providers_impl exports
- make cargo-audit install non-blocking in CI
- make security audit non-blocking, increase semantic cache latency threshold

### Dependencies

- bump actions/checkout in the github-actions group
## [0.3.8] - 2026-06-08

### Added

- **Synthesis**: Optimize Semantic Cache Retrieval and Pruning (#432)

### Changed

- **UX**: Ensure Clear button is visible when results are present (#421)
- **CI**: Bump actions/checkout in the github-actions group (#427)
- **Docs**: Update release workflow to use CI/CD pipeline (#419)
- **Performance**: Optimize content scoring by avoiding allocations and redundant passes (#420)

### Dependencies

- bump chrono in /cli in the cargo-deps group (#426)
- bump the npm-deps group in /web with 6 updates (#428)
- bump eslint-config-next in /web (#430)

## [0.3.7] - 2026-06-02

### Fixed

- **Scripts**: Remove unused imports in resolve.py (cache_negative, quality, routing)
- **Scripts**: Add explicit `check=False` to subprocess.run calls in docling provider
- **Providers**: Merge status code comparisons with `in` in jina and serper providers

## [0.3.6] - 2026-05-22

### Added

- **Synthesis**: align with 2026 LLM-readable-doc standards
- **Web**: enhance accessibility and address review feedback
- **Web**: enhance search interaction focus and accessibility

### Changed

- **CI**: add serper CI job with CLI smoke test and semantic cache coverage
- **Docs**: compact learnings and update plans after GOAP orchestration
- **Web**: upgrade to TypeScript 6.0.3 and ESLint 10
- **Performance**: optimize cache pruning and documentation quality scoring
- **Scripts**: optimize and harden HTML extraction with tests
- **Scripts**: optimize extract_text_from_html by lifting class and compiling regex

### Fixed

- **Security**: implement rate limiting for resolve endpoint

### Dependencies

- bump tokio in /cli in the cargo-deps group
## [0.3.5] - 2026-05-18

### Added

- **Synthesis**: Align output format with 2026 LLM-readable-doc standards
- **CI**: Serper integration job with CLI smoke test and semantic cache DB coverage

### Changed

- **Web**: Upgrade to TypeScript 6.0.3 and ESLint 10
- **Web**: Improve accessibility — focus management, keyboard navigation, and screen reader support across search and results
- **Performance**: Optimize semantic cache pruning and documentation quality scoring heuristics
- **Performance**: Optimize HTML extraction with compiled regex and lifted class patterns
- **Docs**: Compact accumulated learnings and update plans after GOAP orchestration

### Fixed

- **Resolver**: Eliminate double call to `fetch_llms_txt` in `resolve_direct` lambda
- **Security**: Implement rate limiting for the resolve endpoint
- **CI**: Correct Rust CLI subcommand for serper smoke test
- **Resolver**: Fix `llms_txt` signature mismatch in `resolve_direct`

### Removed

- **Config**: Delete `.opencode/skills` symlink (opencode reads `.agents/skills/` directly — permanent)

### Dependencies

- Bump `tokio` in `/cli` (`cargo-deps` group)

# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.1] - 2026-04-20

### Changed

- **Dependencies**: Prevent grouped npm major Dependabot updates for `/web` and `/packages` so incompatible toolchain jumps land in isolated PRs.
- **Dependencies**: Align Dependabot labels with the repository's actual label set to remove configuration-noise warnings.
- **Docs**: Document deterministic dependency compatibility triage in `AGENTS.md`, `agents-docs/DEVELOPMENT.md`, and the PR sentinel heuristics.

### Fixed

- **CI UI**: Close the incompatible grouped npm major update path that broke the Next.js lint stack under `eslint@10`.
- **Rust CLI**: Update patchable transitive dependencies in `cli/Cargo.lock`, including `rustls-webpki` and `rand`, without widening the direct dependency surface.
- **Release Prep**: Verify production deployment and core resolve flow on the live Vercel site across desktop, tablet, and mobile sanity checks.

### Known Issues

- The optional `semantic-cache` feature still pulls an upstream-constrained `chaotic_semantic_memory -> libsql` dependency chain that keeps several Rust security alerts open.
- Upstream tracking issue: `d-o-hub/chaotic_semantic_memory#88`.

## [0.3.0] - 2026-03-25

### Changed

- **CLI**: Rename the binary to `do-wdr` and update Clap command name
- **Config**: Move env vars to `DO_WDR_*` and config/cache paths to `do-wdr`
- **Skills**: Rename skill folders to `do-wdr-*` and update references
- **UI**: Rename CSS tokens/classes to `do-wdr-*` across the design system
- **CI/Release**: Update workflow artifacts and sample runs to `do-wdr`

### Breaking

- `wdr` command, `WDR_*` env vars, and `~/.config/wdr` paths are now `do-wdr`, `DO_WDR_*`, and `~/.config/do-wdr`

## [0.2.0] - 2026-03-22

### Added

- **Web UI**: Complete redesign with Swiss brutalist aesthetic
  - Dark mode only (#0c0c0c background)
  - Geist Mono font throughout
  - Zero border radius (technical brutalism)
  - Acid green accent (#00ff41)
- **Web UI**: CLI parity with profiles, provider selection, advanced options
  - Profile selector (Free/Balanced/Fast/Quality)
  - Provider toggles with availability status
  - Advanced options: max chars, skip cache, deep research
- **API**: `maxChars` parameter support
- **API**: Provider tracking in response
- **API**: Mistral web search and browser extraction providers
- **Skills**: Anti-AI-Slop skill for UI/UX auditing
- **Skills**: Responsive design validation (mobile/tablet/desktop)
- **Docs**: Comprehensive skill marketplace documentation

### Changed

- **Project name**: Renamed to do-web-doc-resolver
- **Web UI**: Removed emoji badges, replaced with CSS dots
- **Web UI**: Settings page with local/server key status
- **CI**: Simplified to Git-based Vercel deployment

### Fixed

- Turbo.json causing Vercel build failure (removed)
- .opencode/skills symlinks pointing to wrong location
- API route TypeScript type errors

## [0.1.1] - 2026-03-19

### Added
- GitHub Release workflow with automated PyPI publish and multi-platform binary builds
- SKILL.md version tracking for agent skill integration

### Fixed
- CI integration test invocations (use `python -m scripts.resolve` instead of `python scripts/resolve.py`)

### Changed
- Updated ADR-001 status to Implemented

## [0.1.0] - 2026-03-14

### Added
- Python library with provider cascade (llms.txt → Jina → Firecrawl → Mistral Browser → DuckDuckGo)
- Query search cascade (Exa MCP → Exa SDK → Tavily → DuckDuckGo → Mistral WebSearch)
- Rust CLI (`do-wdr`) with all providers
- Agent skill integration (SKILL.md, AGENTS.md)
- GitHub Actions CI/CD workflows
- Comprehensive test suite (93 Python tests, 35 Rust tests)
- Quality gate script and pre-commit hooks

### Fixed
- Mistral import paths updated for mistralai>=2.0.0
- CI workflow YAML indentation fixes
- Cache clearing for llms.txt tests

### Dependencies
- Updated actions/checkout from v5 to v6
- Updated actions/upload-artifact from v4 to v7
