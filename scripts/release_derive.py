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
import re
import subprocess
import sys
from pathlib import Path
from typing import Any, NoReturn

ROOT = Path(__file__).resolve().parent.parent
WORK = ROOT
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
    print(f"release_derive: {msg}", file=sys.stderr)
    sys.exit(1)


def git(*args: str) -> str:
    try:
        return subprocess.run(
            ["git", "-C", str(WORK), *args],
            capture_output=True,
            text=True,
            check=True,
        ).stdout
    except subprocess.CalledProcessError as e:
        die(f"git {' '.join(args)} failed: {e.stderr.strip()}")


def require_version(value: str, origin: str) -> str:
    if not RE_VERSION.match(value or ""):
        die(f"'{value}' is not a MAJOR.MINOR.PATCH version (from {origin})")
    return value


def latest_tag(ref: str) -> str:
    """Highest vMAJOR.MINOR.PATCH tag reachable from ref, or ''."""
    out = git("tag", "--merged", ref, "-l", "v[0-9]*.[0-9]*.[0-9]*")
    best = None
    for line in out.splitlines():
        m = RE_VERSION.match(line.strip().lstrip("v"))
        if not m:
            continue
        key = tuple(int(g) for g in m.groups())
        if best is None or key > best[0]:
            best = (key, line.strip())
    return best[1] if best else ""


def manifest_version() -> str:
    m = re.search(
        r'^version\s*=\s*"([^"]+)"',
        (WORK / "pyproject.toml").read_text(),
        re.MULTILINE,
    )
    if not m:
        die("no [project] version in pyproject.toml")
    return require_version(m.group(1), "pyproject.toml")


def classify(ref: str, basis: str) -> tuple[int, int, int, int, int]:
    """Return (breaking, feature, fix, release_worthy, total) for basis..ref."""
    rng = f"{basis}..{ref}" if basis else ref
    out = git("log", "--no-merges", "--format=%H%x1f%s%x1f%b%x1e", rng or "HEAD")
    breaking = feature = fix = worthy = total = 0
    for record in out.split("\x1e"):
        record = record.strip()
        if not record:
            continue
        parts = record.split("\x1f")
        subject = parts[1] if len(parts) > 1 else ""
        body = parts[2] if len(parts) > 2 else ""
        total += 1
        lowered = subject.lower()
        is_breaking = bool(
            RE_BREAKING.match(lowered)
            or RE_BREAKING_BARE.match(lowered)
            or RE_BREAKING_FOOTER.search(body)
        )
        if is_breaking:
            breaking += 1
            worthy += 1
        elif RE_FEAT.match(lowered):
            feature += 1
            worthy += 1
        elif RE_FIX.match(lowered):
            fix += 1
            worthy += 1
    return breaking, feature, fix, worthy, total


def bump_version(base: str, bump: str) -> str:
    major, minor, patch = (int(x) for x in base.split("."))
    if bump == "major":
        return f"{major + 1}.0.0"
    if bump == "minor":
        return f"{major}.{minor + 1}.0"
    return f"{major}.{minor}.{patch + 1}"


def ver_tuple(ver: str) -> tuple[int, ...]:
    return tuple(int(x) for x in ver.split("."))


def tag_exists(tag: str) -> bool:
    return bool(git("tag", "-l", tag).strip())


def derive(ref: str, published: list[str] | None) -> dict[str, Any]:
    basis = latest_tag(ref)
    current = manifest_version()
    if basis:
        basis_ver = basis.lstrip("v")
        # Pending only when the manifest version was never tagged anywhere:
        # the manual `release.sh` flow tags a local commit while the merged
        # PR carries the same version (e.g. v0.3.10), leaving the tag
        # unreachable from main. A version tagged anywhere was cut; move on.
        if ver_tuple(current) > ver_tuple(basis_ver) and not tag_exists(f"v{current}"):
            return {
                "bump": "pending",
                "next": "",
                "current": current,
                "basis": basis,
                "commits": 0,
                "release_worthy": 0,
                "breaking": 0,
                "feature": 0,
                "fix": 0,
            }
        if published is not None and basis not in published:
            return {
                "bump": "pending-release",
                "next": "",
                "current": current,
                "basis": basis,
                "commits": 0,
                "release_worthy": 0,
                "breaking": 0,
                "feature": 0,
                "fix": 0,
            }
        # The next version always moves forward from what is on main, which
        # may be ahead of the reachable basis after a manual release.
        base = basis_ver if ver_tuple(basis_ver) >= ver_tuple(current) else current
    else:
        base = current
    breaking, feature, fix, worthy, total = classify(ref, basis)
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


def cmd_next(args: argparse.Namespace) -> None:
    published = None
    if args.published is not None:
        published = [t for t in args.published.split(",") if t]
    report = derive(args.ref, published)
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
    if not re.match(r"^[0-9]+$", args.count):
        die("eligible commit count must be numeric")
    if args.bump not in ("major", "minor", "patch"):
        print("false")
        return
    ok = args.force or int(args.count) >= MIN_RELEASE_COMMITS
    print("true" if ok else "false")


def cmd_prepare(args: argparse.Namespace) -> None:
    version = require_version(args.version, "command line")
    basis = latest_tag(args.ref)
    res = subprocess.run(
        [sys.executable, str(ROOT / "scripts/sync_versions.py"), "--set", version],
        cwd=str(WORK),
    )
    if res.returncode != 0:
        die("sync_versions.py --set failed")
    cmd = [
        sys.executable,
        str(ROOT / "scripts/generate_changelog.py"),
        "--version",
        version,
    ]
    if basis:
        cmd += ["--from-tag", basis]
    proc = subprocess.run(cmd, capture_output=True, text=True, cwd=str(WORK))
    if proc.returncode != 0:
        die(f"generate_changelog.py failed: {proc.stderr.strip()}")
    section = proc.stdout.strip() + "\n"
    changelog = WORK / "CHANGELOG.md"
    old = changelog.read_text() if changelog.exists() else ""
    changelog.write_text(section + ("\n" + old if old else ""))
    print(f"prepared v{version} (basis {basis or 'none'})")


def main(argv: list[str] | None = None) -> None:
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
    global WORK
    WORK = Path(args.root)
    if args.command == "next":
        cmd_next(args)
    elif args.command == "eligible":
        cmd_eligible(args)
    else:
        cmd_prepare(args)


if __name__ == "__main__":
    main()
