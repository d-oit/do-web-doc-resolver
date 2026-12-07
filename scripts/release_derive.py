#!/usr/bin/env python3
"""Derive the next release version from conventional commits.

Adapted from the `do-harness` release-manager policy
(`d-o-hub/do-harness`, `scripts/release-manager.sh`):

- A commit is release-worthy when it is breaking (`type!:` / `BREAKING CHANGE`),
  a `feat`, or a `fix` / `perf`. Everything else (docs, chore, ci, ...) never
  triggers a release on its own.
- Bump: breaking -> major, feat -> minor, fix/perf -> patch, else none.
- A derived bump is proposed only once the normal batch threshold is met:
  three release-worthy commits (`--force` bypasses it, like the manual lever).
- When the manifests already carry an untagged version, the derivation is
  `pending`: nothing new is proposed, the `ship` job tags what is on `main`.
- When the basis tag has no published GitHub Release, the derivation is
  `pending-release`: nothing is proposed on top of an unfinished release.

Commands mirror `release-manager.sh`:

    release_derive.py next [--format json|plain] [--ref REV] [--published TAG,...]
    release_derive.py eligible <count> <bump> [--force]
    release_derive.py prepare <version> [--ref REV]

`prepare` only rewrites the working tree (manifests via `sync_versions.py`,
changelog section via `generate_changelog.py`); committing, tagging, and
publishing stay in the workflow / `release.sh`, exactly as before.
"""

import argparse
import json
import os
import re
import shutil
import subprocess  # nosec B404 -- argv-only git calls below, never with shell=True
import sys
from pathlib import Path
from typing import Any, NoReturn

# Sibling tools live beside this script (script mode) and in the `scripts`
# package (repo tooling): the script directory covers the former, the
# invocation directory the latter, mirroring scripts/monitor_providers.py.
sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, os.path.abspath(os.curdir))

from scripts.generate_changelog import (  # noqa: E402 -- path setup above
    generate_changelog as render_changelog,
)
from scripts.sync_versions import fix_versions  # noqa: E402 -- path setup above

ROOT = Path(__file__).resolve().parent.parent
MIN_RELEASE_COMMITS = 3
RE_VERSION = re.compile(r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$")
RE_BREAKING = re.compile(r"^[a-z]+\([^)]*\)!:", re.IGNORECASE)
RE_BREAKING_BARE = re.compile(r"^[a-z]+!:", re.IGNORECASE)
RE_FEAT = re.compile(r"^feat(\([^)]*\))?:", re.IGNORECASE)
RE_FIX = re.compile(r"^(fix|perf)(\([^)]*\))?:", re.IGNORECASE)
# Conventional-commit footer token (`BREAKING CHANGE: ...`), matched as a
# footer line — never as a prose substring, so "no breaking changes" in a
# body does not count as a breaking release.
RE_BREAKING_FOOTER = re.compile(r"(?m)^BREAKING[ -]CHANGE\s*:")


def die(msg: str) -> NoReturn:
    """Print an error and exit nonzero (never returns)."""
    print(f"release_derive: {msg}", file=sys.stderr)
    sys.exit(1)


def git(root: Path, *args: str) -> str:
    """Run git in root and return stdout; fail closed on any git error."""
    git_bin = shutil.which("git")
    if git_bin is None:
        die("git not found on PATH")
    try:
        # Fixed git argv, no shell; refs validated before use.
        return subprocess.run(  # nosec B603  # nosemgrep
            [git_bin, "-C", str(root), *args],
            capture_output=True,
            text=True,
            check=True,
        ).stdout
    except subprocess.CalledProcessError as e:
        die(f"git {' '.join(args)} failed: {e.stderr.strip()}")


def require_version(value: str, origin: str) -> str:
    """Validate a MAJOR.MINOR.PATCH version, failing closed on anything else."""
    if not RE_VERSION.match(value or ""):
        die(f"'{value}' is not a MAJOR.MINOR.PATCH version (from {origin})")
    return value


def latest_tag(root: Path, ref: str) -> str:
    """Highest vMAJOR.MINOR.PATCH tag reachable from ref, or ''."""
    out = git(root, "tag", "--merged", ref, "-l", "v[0-9]*.[0-9]*.[0-9]*")
    best = None
    for line in out.splitlines():
        m = RE_VERSION.match(line.strip().lstrip("v"))
        if not m:
            continue
        key = tuple(int(g) for g in m.groups())
        if best is None or key > best[0]:
            best = (key, line.strip())
    return best[1] if best else ""


def manifest_version(root: Path) -> str:
    """Read the release version from pyproject.toml in root."""
    m = re.search(
        r'^version\s*=\s*"([^"]+)"',
        (root / "pyproject.toml").read_text(),
        re.MULTILINE,
    )
    if not m:
        die("no [project] version in pyproject.toml")
    return require_version(m.group(1), "pyproject.toml")


def classify_record(record: str) -> str | None:
    """Classify one git log record: breaking, feat, fix, or None."""
    parts = record.split("\x1f")
    subject = parts[1] if len(parts) > 1 else ""
    body = parts[2] if len(parts) > 2 else ""
    lowered = subject.lower()
    if (
        RE_BREAKING.match(lowered)
        or RE_BREAKING_BARE.match(lowered)
        or RE_BREAKING_FOOTER.search(body)
    ):
        return "breaking"
    if RE_FEAT.match(lowered):
        return "feat"
    if RE_FIX.match(lowered):
        return "fix"
    return None


def classify(root: Path, ref: str, basis: str) -> tuple[int, int, int, int, int]:
    """Classify non-merge commits in basis..ref.

    Return (breaking, feature, fix, release_worthy, total).
    """
    rng = f"{basis}..{ref}" if basis else ref
    out = git(root, "log", "--no-merges", "--format=%H%x1f%s%x1f%b%x1e", rng or "HEAD")
    breaking = feature = fix = worthy = total = 0
    for record in out.split("\x1e"):
        if not record.strip():
            continue
        total += 1
        kind = classify_record(record)
        if kind is None:
            continue
        worthy += 1
        if kind == "breaking":
            breaking += 1
        elif kind == "feat":
            feature += 1
        else:
            fix += 1
    return breaking, feature, fix, worthy, total


def bump_version(base: str, bump: str) -> str:
    """Apply a major/minor/patch bump to a version string."""
    major, minor, patch = (int(x) for x in base.split("."))
    if bump == "major":
        return f"{major + 1}.0.0"
    if bump == "minor":
        return f"{major}.{minor + 1}.0"
    return f"{major}.{minor}.{patch + 1}"


def ver_tuple(ver: str) -> tuple[int, ...]:
    """Version string as a comparable int tuple."""
    return tuple(int(x) for x in ver.split("."))


def tag_exists(root: Path, tag: str) -> bool:
    """Whether any tag with this name exists (reachable or not)."""
    return bool(git(root, "tag", "-l", tag).strip())


def derive(root: Path, ref: str, published: list[str] | None) -> dict[str, Any]:
    """Derive the release state for ref: bump/pending/pending-release/none."""
    basis = latest_tag(root, ref)
    current = manifest_version(root)
    if basis:
        basis_ver = basis.lstrip("v")
        # Pending only when the manifest version was never tagged anywhere:
        # the manual `release.sh` flow tags a local commit while the merged
        # PR carries the same version (e.g. v0.3.10), leaving the tag
        # unreachable from main. A version tagged anywhere was cut; move on.
        if ver_tuple(current) > ver_tuple(basis_ver) and not tag_exists(root, f"v{current}"):
            return _idle("pending", current, basis)
        if published is not None and basis not in published:
            return _idle("pending-release", current, basis)
        # The next version always moves forward from what is on main, which
        # may be ahead of the reachable basis after a manual release.
        base = basis_ver if ver_tuple(basis_ver) >= ver_tuple(current) else current
    else:
        base = current
    breaking, feature, fix, worthy, total = classify(root, ref, basis)
    if breaking:
        bump = "major"
    elif feature:
        bump = "minor"
    elif fix:
        bump = "patch"
    else:
        bump = "none"
    return {
        "bump": bump,
        "next": bump_version(base, bump) if bump in ("major", "minor", "patch") else "",
        "current": current,
        "basis": basis or "none",
        "commits": total,
        "release_worthy": worthy,
        "breaking": breaking,
        "feature": feature,
        "fix": fix,
    }


def _idle(bump: str, current: str, basis: str) -> dict[str, Any]:
    """Idle derivation report (pending / pending-release carry no version)."""
    return {
        "bump": bump,
        "next": "",
        "current": current,
        "basis": basis,
        "commits": 0,
        "release_worthy": 0,
        "breaking": 0,
        "feature": 0,
        "fix": 0,
    }


def cmd_next(args: argparse.Namespace) -> None:
    """Print the derivation for --ref as JSON or key=value lines."""
    published = None
    if args.published is not None:
        published = [t for t in args.published.split(",") if t]
    report = derive(Path(args.root), args.ref, published)
    if args.format == "json":
        print(json.dumps(report))
    else:
        for key in (
            "bump",
            "next",
            "current",
            "basis",
            "commits",
            "release_worthy",
            "breaking",
            "feature",
            "fix",
        ):
            print(f"{key}={report[key]}")


def cmd_eligible(args: argparse.Namespace) -> None:
    """Print whether a release-worthy count meets the batch threshold."""
    if not re.match(r"^[0-9]+$", args.count):
        die("eligible commit count must be numeric")
    if args.bump not in ("major", "minor", "patch"):
        print("false")
        return
    ok = args.force or int(args.count) >= MIN_RELEASE_COMMITS
    print("true" if ok else "false")


def cmd_prepare(args: argparse.Namespace) -> None:
    """Apply a version to the tree: manifests plus changelog section."""
    root = Path(args.root)
    # The helpers below resolve state from their own location (sync_versions)
    # or the invocation directory (generate_changelog): preparing anywhere
    # else would silently rewrite the wrong tree.
    if root.resolve() != ROOT:
        die(f"prepare runs in the repository checkout ({ROOT}), not {root}")
    # generate_changelog shells out to git in the invocation directory.
    os.chdir(root)
    version = require_version(args.version, "command line")
    basis = latest_tag(root, args.ref)
    if not fix_versions(version):
        die("sync_versions fix_versions failed")
    section = render_changelog(basis if basis else None, version)
    if section.strip():
        changelog = root / "CHANGELOG.md"
        old = changelog.read_text() if changelog.exists() else ""
        changelog.write_text(section + ("\n" + old if old else ""))
    print(f"prepared v{version} (basis {basis or 'none'})")


def main(argv: list[str] | None = None) -> None:
    """Parse arguments and dispatch to next / eligible / prepare."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", default=str(ROOT), help="repository to operate on")
    sub = parser.add_subparsers(dest="command", required=True)
    p_next = sub.add_parser("next", help="derive the release from commits")
    p_next.add_argument("--format", default="plain", choices=("plain", "json"))
    p_next.add_argument("--ref", default="HEAD")
    p_next.add_argument(
        "--published",
        default=None,
        help="comma-separated tags with a published GitHub Release",
    )
    p_elig = sub.add_parser("eligible", help="batch-threshold check")
    p_elig.add_argument("count")
    p_elig.add_argument("bump")
    p_elig.add_argument("--force", action="store_true")
    p_prep = sub.add_parser("prepare", help="apply a version to the tree")
    p_prep.add_argument("version")
    p_prep.add_argument("--ref", default="HEAD")
    args = parser.parse_args(argv)
    if args.command == "next":
        cmd_next(args)
    elif args.command == "eligible":
        cmd_eligible(args)
    else:
        cmd_prepare(args)


if __name__ == "__main__":
    main()
