# Development Guide

This guide covers development workflows, tools, and best practices.

## Prerequisites

- Python 3.10+
- Node.js 18+
- Rust stable (for CLI development)
- Git

## Setup

### Python Environment

```bash
# Install dependencies
pip install -r requirements.txt

# Install development tools
pip install pytest pytest-asyncio pytest-cov ruff black mypy
```

### Rust CLI

```bash
cd cli
cargo build --release
# Binary: cli/target/release/do-wdr
```

### Web UI

```bash
cd web
npm ci
npx playwright install chromium
```

Web CI installs with `npm ci` (deterministic from `package-lock.json`); use the
same command locally so your environment matches CI. `--legacy-peer-deps` is no
longer needed: the lockfile resolves cleanly on npm 10+ (verified in #729).

### Git Hooks

```bash
# Setup pre-commit hooks
./scripts/setup-hooks.sh
cp scripts/pre-commit-hook.sh .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit
```

## Development Workflow

### 1. Python Development

```bash
# Run tests
python -m pytest tests/ -v -m "not live"

# Run with coverage
python -m pytest tests/ -v -m "not live" --cov=scripts --cov-report=html

# Lint and format
ruff check scripts/
black scripts/

# Type checking
mypy scripts/
```

### 2. Rust CLI Development

```bash
cd cli

# Build
cargo build

# Run tests
cargo test

# Lint
cargo clippy -- -D warnings
cargo fmt --check

# Release build
cargo build --release
```

### 3. Web UI Development

```bash
cd web

# Development server
npm run dev

# Build
npm run build

# Run E2E tests
npx playwright test --project=desktop

# Unit tests with security-module coverage thresholds
npm run test:coverage
```

The commands above mirror the `CI UI` workflow jobs (lint, typecheck, unit
tests, coverage thresholds, production build, E2E); its `Quality Gate` job
fails if any required job fails, is cancelled, or times out. On E2E failure,
CI uploads the Playwright HTML report and retry traces as artifacts with 7-day
retention.

### Dependency Update Policy

- Treat grouped npm major bumps as compatibility work, not routine maintenance.
- Keep npm `major` updates isolated so CI failures point to one package family at a time.
- For any web dependency PR, validate `cd web && npm run lint && npm run build` before merge.
- If a grouped dependency PR fails deterministically, fix or split the dependency set instead of spending flaky-retry budget on CI reruns.

## Testing

### Test Categories

1. **Unit tests**: No external dependencies
2. **Integration tests**: May require some API keys
3. **Live tests**: Require API keys and network

### Running Tests

```bash
# Python unit tests (no API keys)
python -m pytest tests/ -v -m "not live"

# Python live tests (requires API keys)
python -m pytest tests/ -m live -v

# Rust tests
cd cli && cargo test

# Web E2E tests
cd web && npx playwright test --project=desktop

# Quality gate (all checks)
./scripts/verify.sh --full
```

## Code Style

### Python

- Python 3.10+, async/await throughout
- `ruff` for linting, `black` for formatting
- Type hints on all public functions
- Maximum 500 lines per file
- Docstrings on all public functions and classes

### Rust

- Rust stable, edition 2024
- `cargo fmt` + `cargo clippy -- -D warnings`
- Maximum 500 lines per file
- Each provider in its own module
- Errors via `thiserror`, propagation via `anyhow`

### Web (Next.js)

- Next.js 16 + React 19, App Router
- Tailwind CSS v4 (CSS-first config)
- TypeScript strict mode
- Playwright for E2E tests
- Shared key utility in `web/lib/keys.ts` (imported by page.tsx and settings/page.tsx)
- `react-markdown` for result preview toggle

### Commits

- Conventional commits: `feat:`, `fix:`, `docs:`, `ci:`, `test:`, `refactor:`
- Scope in parens where relevant: `feat(cli):`, `fix(exa_mcp):`

## Configuration

### Environment Variables

Set API keys as needed:

```bash
export EXA_API_KEY="your_key"
export TAVILY_API_KEY="your_key"
export SERPER_API_KEY="your_key"
export FIRECRAWL_API_KEY="your_key"
export MISTRAL_API_KEY="your_key"
```

### Config File

Edit `cli/config.toml` for default settings.

### CI security checks

CodeQL uses GitHub's repository-level default setup; do not add an advanced
CodeQL upload to `security-scan.yml` while default setup is enabled.
GitHub Actions security analysis is provided by default-setup CodeQL and the
actionlint workflow. Trivy's IaC scanner does not recognize GitHub workflow YAML;
the obsolete scan of `.github/workflows/` is removed rather than reporting it clean.
ShellCheck failures fail CI directly rather than generating empty SARIF reports.
Gitleaks runs the pinned upstream binary after checksum verification, avoiding
deprecated JavaScript action dependencies. Trivy and Cargo audit tools are pinned
so upstream runtime changes cannot silently break the security jobs.
The npm audit gate covers production and development dependencies at every severity;
there is no longer a separate relaxed development threshold.
Pytest's asynchronous fixtures use function-scoped event loops explicitly.
CLI UI jobs install pnpm 9.15.9 directly with npm after setting up Node 22.
This avoids the action bootstrap's pnpm 11-to-9 layout migration warning.
Set the optional `HF_TOKEN` repository secret for authenticated public model
downloads in CI. Without it, Hugging Face's anonymous rate-limit warning remains;
the workflows do not suppress that warning.

## Debugging

### Python

```bash
# Enable debug logging
export DO_WDR_LOG_LEVEL=DEBUG
export DO_WDR_DEBUG=true

# Run with verbose output
python -m scripts.resolve "query" --log-level DEBUG
```

### Rust

```bash
# Build with debug symbols
cargo build

# Run with debug output
RUST_LOG=debug ./target/debug/do-wdr resolve "query"
```

## Performance

### Profiling Python

```bash
# Use cProfile
python -m cProfile -o profile.prof -m scripts.resolve "query"

# Analyze with snakeviz
snakeviz profile.prof
```

### Profiling Rust

```bash
# Use cargo flamegraph
cargo flamegraph --bin do-wdr -- resolve "query"
```

### Benchmarking Semantic Health

To verify the semantic cache performance and quality synthesis:

1. **Build with Semantic Cache**:

    ```bash
    cd cli
    cargo build --release --features semantic-cache
    ```

1. **Enable Cache via Environment**:

    ```bash
    export DO_WDR_SEMANTIC_CACHE__ENABLED=true
    export DO_WDR_SEMANTIC_CACHE__PATH=.do-wdr_cache/bench
    ```

1. **Run Benchmark Pass**:

    Run standard URLs twice to measure hit latency:

    ```bash
    # Pass 1: Prime
    ./target/release/do-wdr resolve "https://docs.python.org/3/" --provider jina
    # Pass 2: Measure (Target: < 200ms)
    ./target/release/do-wdr resolve "https://docs.python.org/3/" --provider jina --json
    ```

1. **Health Thresholds**:
    - **Cache Hit Latency**: < 200ms (Optimized targets ~15ms total, ~1ms internal).
    - **Quality Score**: > 0.85.

## CI/CD

### GitHub Actions

- Runs on push and pull requests
- Tests Python, Rust, and Web
- Validates skill symlinks
- Runs quality gate

### Quality Harness & Quality Gate

The native `do-harness` CLI (pinned to v0.11.0) is the authoritative
multi-runtime verification workflow. `do-harness.toml` uses the strict native
schema: `language`, `hooks`, `signal-sets`, and `[[sensors]]` with literal
`argv` arrays and `when-changed` globs.

```bash
# Install the tested release (never floating main)
curl -fsSL https://raw.githubusercontent.com/d-o-hub/do-harness/v0.11.0/scripts/install.sh \
  | sh -s -- --version v0.11.0

# Diagnose binary resolution, hooks, and state database
do-harness doctor

# Fast local feedback for the working-tree change
do-harness verify --set feedback --changed

# Full pre-merge gate with strict evidence
do-harness verify --set verification --changed --strict \
  --format json --evidence .do-harness/evidence.json

# Report evidence freshness without re-running sensors
do-harness status --set verification

# Inspect selection without executing
do-harness explain --set verification --changed

# Pre-flight the exact plan without executing; refresh origin/main first
do-harness verify --set verification --changed --simulate --format json
do-harness sync --read-only

# Clean committed branch: select against the CI base (PR base via @ci in CI)
do-harness verify --set verification --since origin/main --strict
```

CI exports `CI=true` and `DO_HARNESS_REQUIRE_TOOLS=1` so a missing runner
tool fails instead of recording a SKIP.

Signal sets are decision names (`feedback`, `verification`, `release`) that
reference sensor names; they never embed commands. An empty or unknown set is a
configuration error. Sensor `argv` arrays avoid shell interpretation, but they
still execute an intentionally configured program: review custom sensors before
running them. The dogfood regression in `tests/test_do_harness.py` proves a
deliberately broken fixture fails and that missing sets do not pass vacuously.

If a required runner tool is absent, installation or environment repair is the
fix; a missing sensor is not a skip.

### One Entry Point: `scripts/verify.sh`

`./scripts/verify.sh` is the single canonical local command (issue #730). It
bootstraps the pinned `do-harness` release on a clean checkout, then delegates
to the CLI — it owns no validation logic of its own:

```bash
# Changed-only when detection is confident, full otherwise (default)
./scripts/verify.sh

# Always the full strict verification set (release/CI parity)
./scripts/verify.sh --full

# Force changed-only selection (expert override)
./scripts/verify.sh --changed
```

Changed-file detection lives in `scripts/harness_select.py` and is deliberately
conservative. It is rename/delete-aware (both sides of a rename are classified,
deleted paths still select their component) and falls back to the full
`verification` set whenever detection is uncertain: git metadata unavailable,
a merge/rebase in progress, an empty changeset, a change to the harness
contract (`do-harness.toml`) or workflows (`.github/**`), a path that matches
no runtime component, or a change no configured sensor covers. Selection and
commands are available machine-readably via
`python scripts/harness_select.py --format json`; failed runs print each
sensor's configured fix command from the evidence file.

`./scripts/quality_gate.sh` remains as a thin compatibility alias of
`./scripts/verify.sh --full` for existing callers (the cleanup workflow and
older docs). It is not a second authority and contains no checks of its own.

### Local Harness versus CI

The local full gate and the `Do Harness` workflow run the same
`do-harness verify --set verification --strict` command over the same
`do-harness.toml`, so they cannot disagree about required checks. CI
intentionally runs additional scans outside the harness:

| Scan | Workflow | Why it is not a harness sensor |
|---|---|---|
| Gitleaks secret history scan | `gitleaks.yml` | Scans full git history, not the working tree |
| ShellCheck security, Trivy fs, dependency audit | `security-scan.yml` | Dedicated security tooling with SARIF upload |
| markdownlint-cli2, yamllint, actionlint | `markdown-lint.yml`, `yaml-lint.yml` | Pinned third-party linters with PR annotations |
| Playwright E2E (desktop/mobile/tablet) | `ci-ui.yml` | Targets the deployed production URL (`BASE_URL`), so it is not reproducible from a local checkout |
| Coverage instrumentation and Python version matrix | `ci.yml` | Superset of the local single-version test run |
| Semantic-cache build/test/clippy/bench | `ci.yml` | Feature-flag matrix; the harness `rust-semantic-cache` sensor covers the test portion |
| Nightly bridge integration tests | `nightly-bridge.yml` | Scheduled full-integration run requiring built CLI and network |

## Nightly Bridge

The project maintains a solid bridge between Python (Cascade skills) and Rust (wdr CLI).
Interfaces between these components are validated automatically.

Every Nightly at 01:00 UTC, the `nightly-bridge.yml` workflow:

1. Rebuilds the Rust CLI (`cargo build --release`) and the Python environment.
2. Runs the full integration test suite in `tests/integration/`.
3. Action: Specifically test the `wdr` CLI's ability to output "LLM-ready" Markdown from a complex JavaScript-heavy site.
4. If the output contains broken LaTeX or unparsed code blocks, attempt to fix the parsing logic in the Rust resolver module.
5. If successful, run `cargo fmt` and `ruff format` before committing.

## Troubleshooting

### Common Issues

1. **API key not found**: Check environment variables
2. **Provider timeout**: Check network connectivity
3. **Rate limit exceeded**: Wait or use different provider
4. **Import errors**: Check Python path and dependencies

### Getting Help

1. Check logs (stderr for errors)
2. Enable debug mode
3. Run tests to isolate issue
4. Check provider status pages

## Known Issues

### Python Semantic Cache (#251)

**Status**: **Fixed** - The sqlite-vec vec0 virtual table insert syntax and linkage has been corrected.

**Resolution**:

- Corrected `vec0` syntax by linking to metadata via `rowid` (mapping to `cache_entries.id`).
- Implemented a manual `DELETE` then `INSERT` pattern because `INSERT OR REPLACE` is unreliable on `rowid` columns in virtual tables.
- Added a fallback to `pysqlite3` to ensure `load_extension` support in restricted environments.
- Fixed a bug in distance-to-similarity conversion where exact matches (distance 0.0) were incorrectly filtered.
- Removed redundant table dropping on initialization to ensure persistent caching.

### Deprecated sentence-transformers API (#252)

**Status**: **Fixed** - Switched from `get_sentence_embedding_dimension()` to `get_embedding_dimension()`.

### Rust semantic-cache security alerts (#253)

The optional `semantic-cache` feature pulls an upstream-constrained dependency chain with open Rust security alerts.

**Affected**: `chaotic_semantic_memory -> libsql` dependency chain

**Workaround**: Do not enable `semantic-cache` feature in production.

**Tracking**: Upstream issue `d-o-hub/chaotic_semantic_memory#88`

### DuckDuckGo package renamed

The `duckduckgo_search` package is now `ddgs`. Update `requirements.txt` when updating dependencies.

## Issue Resolution Workflow

**Full workflow before closing GitHub issues:**

1. **Apply fix** - Make code changes
2. **Dogfood/test** - Run the actual feature/code to verify it works locally
3. **Atomic commit** - Single focused commit with conventional commit message
4. **Push branch** - Push to remote
5. **Create PR** - Open pull request
6. **Wait for CI** - All GitHub Actions must pass
7. **Merge PR** - Merge after CI green
8. **Close issue** - Only after merge is complete
9. **Update learnings** - Document what was learned in memory/CHANGELOG

**Do NOT close issues early.** An unmerged fix is not a fixed issue.

Example workflow:

```bash
# 1-2. Apply fix and test locally
python -c "from scripts.semantic_cache import SemanticCache; ..."

# 3. Atomic commit
git add scripts/semantic_cache.py
git commit -m "fix(cache): update deprecated sentence-transformers API"

# 4. Push
git push origin fix-semantic-cache-api

# 5. Create PR
gh pr create --title "Fix deprecated API" --body "Closes #252"

# 6. Wait for CI (use do-github-pr-sentinel skill)
gh pr checks <number> --watch

# 7. Merge after green
gh pr merge <number> --squash

# 8. Close issue (with evidence)
gh issue close 252 --comment "Verified, merged, CI passed."

# 9. Update docs/memory
# Edit CHANGELOG.md, AGENTS.md, etc.
```

## Lessons Learned

### Vercel Monorepo Setup

When the Next.js app lives in a subdirectory (`web/`), set the Vercel project's `rootDirectory` via API:

```bash
curl -X PATCH "https://api.vercel.com/v9/projects/{PROJECT_ID}?teamId={TEAM_ID}" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"rootDirectory":"web"}'
```

Do NOT use `rootDirectory` in a root `vercel.json` — it's not valid there. The setting must be on the Vercel project.

### Dependency Compatibility Triage

- PR #224 showed that grouped npm major updates can surface upstream incompatibilities rather than repo code regressions.
- `eslint-config-next@16.2.3` currently fails under `eslint@10`, so keep ESLint on `^9.39.4` until the Next.js lint stack supports the new major.
- Evaluate `typescript@6` separately from lint-stack upgrades so type and tooling changes do not get conflated in one PR.

### E2E Test Reliability

- Use `data-testid` attributes for Playwright selectors instead of text-based filters
- Server-side state persistence (localStorage/server sync) can break tests that depend on initial UI state
- E2E tests against stale production deployments will fail — always deploy first or use preview URLs

### UI State + Provider Behavior

- Treat `/api/ui-state` as server-backed persistence (cookie-based) and `localStorage` as fallback; tests should mock both when asserting startup state
- Custom provider selections persist via `selectedProviders` and reload as `profile=custom`; avoid tests that assume profile defaults after a manual provider toggle
- If `exa_mcp` and `mistral` are both selected and a Mistral key exists, query normalization combines them into `exa_mcp_mistral` (not two independent provider runs)
- Automated browser validation can fail on protected Vercel preview links (auth gate/interstitial); use production URL or an unprotected preview URL for CI and scripted checks

### Binary Name vs Crate Name

Cargo.toml supports separate names:

- `[package].name` = crate name on crates.io (e.g., `do-wdr`)
- `[[bin]].name` = output binary name (e.g., `do-wdr`)

This allows short command names while having unique crate names.

### Vercel Production Alias

To point production URL to a specific deployment:

```bash
vercel alias set <deployment-url> <production-domain>
```

Useful when promoting preview deployments to production.
