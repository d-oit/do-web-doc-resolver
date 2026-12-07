"""Hermetic tests for scripts/release_derive.py.

Each test builds a scratch git repository and drives the script with --root,
so nothing touches the real checkout. Mirrors the do-harness release-manager
self-test discipline: derivation policy is pure and testable, not hidden in
workflow YAML.
"""

import json
import subprocess  # nosec B404 - hermetic git fixtures use fixed argv, never shell=True
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "release_derive.py"


def git(repo_dir, *args):
    subprocess.run(["git", "-C", str(repo_dir), *args], check=True, capture_output=True)


def commit(repo_dir, subject, body=""):
    (repo_dir / "f.txt").write_text(subject)
    git(repo_dir, "add", "-A")
    if body:
        git(repo_dir, "commit", "-m", subject, "-m", body)
    else:
        git(repo_dir, "commit", "-m", subject)


@pytest.fixture
def repo_dir(tmp_path):
    root = tmp_path / "repo_dir"
    root.mkdir()
    git(root, "init", "-b", "main")
    git(root, "config", "user.email", "test@example.com")
    git(root, "config", "user.name", "test")
    (root / "pyproject.toml").write_text('[project]\nname = "x"\nversion = "0.1.0"\n')
    commit(root, "chore: initial")
    git(root, "tag", "v0.1.0")
    return root


def derive(repo_dir, *extra):
    # Fixed python argv, no shell; paths are hermetic test fixtures.
    proc = subprocess.run(  # nosec B603  # nosemgrep
        ["python", str(SCRIPT), "--root", str(repo_dir), "next", "--format", "json", *extra],
        capture_output=True,
        text=True,
    )
    assert proc.returncode == 0, proc.stderr
    return json.loads(proc.stdout)


def test_feat_derives_minor(repo_dir):
    commit(repo_dir, "feat(cli): add something")
    report = derive(repo_dir)
    assert (report["bump"], report["next"]) == ("minor", "0.2.0")
    assert report["release_worthy"] == 1


def test_fix_derives_patch(repo_dir):
    commit(repo_dir, "fix: repair edge case")
    commit(repo_dir, "perf: faster path")
    report = derive(repo_dir)
    assert (report["bump"], report["next"]) == ("patch", "0.1.1")
    assert report["release_worthy"] == 2


def test_breaking_marker_derives_major(repo_dir):
    commit(repo_dir, "feat(api)!: drop legacy flag")
    assert derive(repo_dir)["bump"] == "major"


def test_breaking_footer_derives_major(repo_dir):
    commit(repo_dir, "fix: change default", "BREAKING CHANGE: default flipped")
    assert derive(repo_dir)["bump"] == "major"


def test_prose_breaking_is_not_breaking(repo_dir):
    commit(repo_dir, "fix: calm change", "this introduces no breaking changes")
    report = derive(repo_dir)
    assert report["breaking"] == 0
    assert report["bump"] == "patch"


def test_docs_only_derives_none(repo_dir):
    commit(repo_dir, "docs: refresh guide")
    commit(repo_dir, "chore(deps): bump something")
    report = derive(repo_dir)
    assert report["bump"] == "none"
    assert report["next"] == ""


def test_pending_when_manifest_ahead_untagged(repo_dir):
    commit(repo_dir, "feat: already applied")
    (repo_dir / "pyproject.toml").write_text('[project]\nname = "x"\nversion = "0.2.0"\n')
    git(repo_dir, "add", "-A")
    git(repo_dir, "commit", "-m", "chore(release): v0.2.0")
    report = derive(repo_dir)
    assert report["bump"] == "pending"
    assert report["current"] == "0.2.0"


def test_tagged_anywhere_is_not_pending(repo_dir):
    # The manual release.sh flow can leave a tag unreachable from main while
    # the merged PR carries the same version; that version was cut, so the
    # derivation moves on instead of proposing it again.
    git(repo_dir, "checkout", "-b", "side")
    (repo_dir / "pyproject.toml").write_text('[project]\nname = "x"\nversion = "0.2.0"\n')
    commit(repo_dir, "chore(release): v0.2.0")
    git(repo_dir, "tag", "v0.2.0")
    git(repo_dir, "checkout", "main")
    (repo_dir / "pyproject.toml").write_text('[project]\nname = "x"\nversion = "0.2.0"\n')
    commit(repo_dir, "chore(release): v0.2.0 (#1)")
    commit(repo_dir, "fix: post-release work")
    report = derive(repo_dir, "--published", "v0.1.0,v0.2.0")
    assert report["bump"] == "patch"
    assert report["next"] == "0.2.1"


def test_pending_release_hold(repo_dir):
    commit(repo_dir, "fix: something")
    report = derive(repo_dir, "--published", "")
    assert report["bump"] == "pending-release"


def test_eligible_threshold():
    def eligible(count, bump, force=False):
        cmd = ["python", str(SCRIPT), "eligible", str(count), bump]
        if force:
            cmd.append("--force")
        # Fixed python argv, no shell.
        proc = subprocess.run(cmd, capture_output=True, text=True)  # nosec B603  # nosemgrep
        assert proc.returncode == 0, proc.stderr
        return proc.stdout.strip()

    assert eligible(2, "patch") == "false"
    assert eligible(3, "patch") == "true"
    assert eligible(1, "minor", force=True) == "true"
    assert eligible(9, "none") == "false"


def test_prepare_rejects_foreign_root(repo_dir, tmp_path):
    other = tmp_path / "other"
    other.mkdir()
    # Fixed python argv, no shell.
    proc = subprocess.run(  # nosec B603  # nosemgrep
        ["python", str(SCRIPT), "--root", str(other), "prepare", "0.2.0"],
        capture_output=True,
        text=True,
    )
    assert proc.returncode != 0


def test_prepare_rejects_bad_version(repo_dir):
    before = (repo_dir / "pyproject.toml").read_text()
    # Fixed python argv, no shell.
    proc = subprocess.run(  # nosec B603  # nosemgrep
        ["python", str(SCRIPT), "--root", str(repo_dir), "prepare", "01.2.3"],
        capture_output=True,
        text=True,
    )
    assert proc.returncode != 0
    assert (repo_dir / "pyproject.toml").read_text() == before
