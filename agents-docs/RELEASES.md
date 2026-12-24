# Release Process

Releases follow [Semantic Versioning](https://semver.org/) with conventional commits.

## Version Source Of Truth

The release version is sourced from `pyproject.toml`.

There are 4 canonical version files that MUST always be in sync:

| File | Field |
|------|-------|
| `pyproject.toml` | `[project] version` |
| `cli/Cargo.toml` | `[package] version` |
| `web/package.json` | `"version"` |
| `cli/src/cli.rs` | `#[command(version = "...")]` |

Use `scripts/sync_versions.py` to sync all 4:

```bash
python scripts/sync_versions.py           # check only
python scripts/sync_versions.py --fix     # fix all to match pyproject.toml
python scripts/sync_versions.py --set 1.2.0  # set specific version
```

**Important**: If GitHub release tags drift from manifest versions, sync manifests TO the tags
(not the other way around):

```bash
LATEST_TAG=$(git tag -l "v*.*.*" --sort=-version:refname | head -1)
python scripts/sync_versions.py --set "${LATEST_TAG#v}"
```

## Automated Release Scripts

Use the release script to automate version bumping, changelog generation, and tagging.
It calls `sync_versions.py --set` internally, so all 4 files stay in sync:

### Patch release (0.1.0 → 0.1.1)

```bash
./scripts/release.sh patch          # interactive
./scripts/release.sh patch --yes    # non-interactive (AI agents / automation)
```

### Minor release (0.1.1 → 0.2.0)

```bash
./scripts/release.sh minor
./scripts/release.sh minor --yes
```

### Major release (0.2.0 → 1.0.0)

```bash
./scripts/release.sh major
./scripts/release.sh major --yes
```

### Specific version

```bash
./scripts/release.sh 1.2.3
./scripts/release.sh 1.2.3 --yes
```

## Automated Release Proposals

`do-harness`-style automation: after the green main gate (`CI` + `CI UI`
required checks), `.github/workflows/auto-release.yml` derives the bump from
conventional commits since the last release tag and opens (or refreshes) one
`release/vX.Y.Z` proposal. A maintainer merges the proposal; `ship` then tags
the version on `main` after tag-time preflight (manifests in sync, changelog
section present, gate still green), then dispatches `release.yml` to build and
publish the GitHub Release. A tag pushed with `GITHUB_TOKEN` does not trigger
`push` workflows, so the dispatch is required.

If a release tag exists without a published GitHub Release, recover it with:

```bash
gh workflow run release.yml -f tag=vX.Y.Z
```

`release-retry.yml` retries a failed release run when a job was cancelled
before any step ran (a GitHub-hosted runner was never acquired), up to 5
attempts. Other failures need a manual rerun:

```bash
gh run rerun <release-run-id> --failed
```

Policy (`scripts/release_derive.py`, tested by
`tests/test_release_derive.py`):

- Release-worthy: breaking (`type!:` / `BREAKING CHANGE:` footer), `feat`,
  `fix` / `perf` → major / minor / patch. Docs, chore, and friends never
  propose a release on their own.
- A proposal needs three release-worthy commits; `workflow_dispatch` with
  `force: true` bypasses the threshold, never the green gate.
- At most one automation-owned proposal is open; superseded ones are closed.
- A basis tag with no published GitHub Release holds new proposals until the
  previous release finishes (fail-closed, with an operator message).

Manual `workflow_dispatch` of `auto-release.yml` runs the same two jobs: the
hand lever for "propose it now" and "cut the untagged version on main".
`scripts/release.sh` keeps working unchanged for fully manual releases.

## Changelog Generation

Generate a changelog for a specific version:

```bash
./scripts/changelog.sh v0.2.0
```

## Release Workflow

1. Ensure all tests pass: `./scripts/verify.sh --full`
2. Run the release script for the desired version bump.
3. Push tags: `git push --tags`
4. The GitHub Actions `release.yml` workflow will:
   - Build binaries for Linux, macOS, and Windows.
   - Create a GitHub Release with the generated changelog and assets.

## Version Regression Guard

CI enforces a `validate-version` job on every PR: the manifest version in
`pyproject.toml` MUST be >= the latest git tag. This prevents old branches
from overwriting release versions when merged.

If CI fails with "Version regression detected":

```bash
LATEST_TAG=$(git tag -l "v*.*.*" --sort=-version:refname | head -1)
python scripts/sync_versions.py --set "${LATEST_TAG#v}"
```

## History of Version Drift

A previous version regression (PR #270, commit `c283dfa`) merged an old branch
onto v0.3.3, reverting all 4 manifests back to 0.3.1 and deleting CHANGELOG
entries. The regression guard prevents this from recurring.

See [`do-wdr-release` skill](.agents/skills/do-wdr-release/SKILL.md) for more details.
