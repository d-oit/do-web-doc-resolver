#!/usr/bin/env python3
"""Resolve a release tag once and validate the tree it points at.

A release tag is the only input the release workflow trusts, so it is resolved
exactly once, before any test runs: the remote tag is peeled to its commit, that
commit's `pyproject.toml` is compared with the tag version, and
`scripts/sync_versions.py` must report every manifest in sync. The peeled SHA is
what the workflow hands to every later job, so the build matrix cannot mix
commits and a mismatched tag fails before the matrix starts.

`verify` re-reads the remote tag immediately before publication: if the tag was
moved (or force-pushed) while the matrix was building, the run refuses to
publish assets built from a commit the tag no longer names.

Usage:

    release_preflight.py resolve --tag v1.2.3 [--event-name push --event-sha SHA]
    release_preflight.py verify --tag v1.2.3 --expect-sha SHA
"""

import argparse
import json
import re
import shutil
import subprocess  # nosec B404 -- argv-only git and python calls, never shell=True
import sys
import tomllib
from pathlib import Path
from typing import NoReturn

ROOT = Path(__file__).resolve().parent.parent

RE_TAG = re.compile(r"^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$")
SYNC_SCRIPT = "scripts/sync_versions.py"
MANIFEST = "pyproject.toml"


def die(msg: str) -> NoReturn:
    """Print an error and exit nonzero (never returns)."""
    print(f"release_preflight: {msg}", file=sys.stderr)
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


def tag_version(tag: str) -> str:
    """Validate the documented vMAJOR.MINOR.PATCH grammar and return X.Y.Z."""
    if not RE_TAG.match(tag or ""):
        die(f"'{tag}' is not a vMAJOR.MINOR.PATCH release tag")
    return tag[1:]


def remote_tag(root: Path, remote: str, tag: str) -> tuple[str, str]:
    """Return (tag object SHA, peeled commit SHA) for tag on remote."""
    out = git(
        root,
        "ls-remote",
        "--tags",
        remote,
        f"refs/tags/{tag}",
        f"refs/tags/{tag}^{{}}",
    )
    entries: dict[str, str] = {}
    for line in out.splitlines():
        sha, _, ref = line.partition("\t")
        if ref.strip():
            entries[ref.strip()] = sha.strip()
    tag_object = entries.get(f"refs/tags/{tag}")
    if not tag_object:
        die(f"tag {tag} does not exist on {remote}")
    return tag_object, entries.get(f"refs/tags/{tag}^{{}}", tag_object)


def manifest_version(root: Path) -> str:
    """Read the release version from the checked-out pyproject.toml."""
    manifest = root / MANIFEST
    if not manifest.is_file():
        die(f"{MANIFEST} not found in {root}")
    project = tomllib.loads(manifest.read_text(encoding="utf-8")).get("project")
    version = project.get("version") if isinstance(project, dict) else None
    if not isinstance(version, str):
        die(f"no [project] version in {MANIFEST}")
    return version


def sync_check(root: Path) -> None:
    """Require `scripts/sync_versions.py` to report the tree in sync."""
    script = root / SYNC_SCRIPT
    if not script.is_file():
        die(f"{SYNC_SCRIPT} not found in {root}")
    # Fixed interpreter argv, no shell; the script resolves its own root.
    proc = subprocess.run(  # nosec B603  # nosemgrep
        [sys.executable, str(script)],
        cwd=str(root),
        capture_output=True,
        text=True,
    )
    if proc.returncode != 0:
        print(proc.stdout.strip(), file=sys.stderr)
        die("manifests are out of sync; run python scripts/sync_versions.py --fix and re-tag")


def require_clean_tree(root: Path) -> None:
    """Refuse to validate a tree whose files are not the tagged commit's."""
    if git(root, "status", "--porcelain").strip():
        die("working tree has uncommitted changes; the tag must be validated on its own commit")


def write_github_output(path: str, values: dict[str, str]) -> None:
    """Append step outputs in the GITHUB_OUTPUT format."""
    if not path:
        return
    with open(path, "a", encoding="utf-8") as handle:
        for key, value in values.items():
            handle.write(f"{key}={value}\n")


def cmd_resolve(args: argparse.Namespace) -> None:
    """Resolve and validate the tag, then emit the peeled SHA for later jobs."""
    root = Path(args.root)
    version = tag_version(args.tag)
    tag_object, sha = remote_tag(root, args.remote, args.tag)
    if args.event_name == "push" and args.event_sha and args.event_sha != sha:
        die(f"event commit {args.event_sha} is not what {args.tag} points at ({sha})")
    head = git(root, "rev-parse", "HEAD").strip()
    if head != sha:
        die(f"HEAD is {head} but {args.tag} points at {sha}; check out the tag before validating")
    require_clean_tree(root)
    declared = manifest_version(root)
    if declared != version:
        die(f"{MANIFEST} declares {declared} but {args.tag} requests {version}")
    sync_check(root)
    report = {"tag": args.tag, "version": version, "sha": sha, "tag_object": tag_object}
    write_github_output(
        args.github_output,
        {"tag": args.tag, "version": version, "sha": sha},
    )
    print(json.dumps(report))


def cmd_verify(args: argparse.Namespace) -> None:
    """Refuse to publish when the remote tag no longer names the built commit."""
    root = Path(args.root)
    tag_version(args.tag)
    _, sha = remote_tag(root, args.remote, args.tag)
    if sha != args.expect_sha:
        die(f"{args.tag} now points at {sha} but this run built {args.expect_sha}")
    print(json.dumps({"tag": args.tag, "sha": sha}))


def main(argv: list[str] | None = None) -> None:
    """Parse arguments and dispatch to resolve / verify."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", default=str(ROOT), help="repository to operate on")
    parser.add_argument("--remote", default="origin", help="git remote holding the tag")
    sub = parser.add_subparsers(dest="command", required=True)
    p_resolve = sub.add_parser("resolve", help="resolve and validate the tag")
    p_resolve.add_argument("--tag", required=True)
    p_resolve.add_argument("--event-name", default="")
    p_resolve.add_argument("--event-sha", default="")
    p_resolve.add_argument("--github-output", default="")
    p_verify = sub.add_parser("verify", help="confirm the tag still points at the build")
    p_verify.add_argument("--tag", required=True)
    p_verify.add_argument("--expect-sha", required=True)
    args = parser.parse_args(argv)
    if args.command == "resolve":
        cmd_resolve(args)
    else:
        cmd_verify(args)


if __name__ == "__main__":
    main()
