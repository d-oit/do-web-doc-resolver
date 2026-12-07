"""Hermetic tests for scripts/release_derive.py.

Each test builds a scratch git repository and drives the script with --root,
so nothing touches the real checkout. Mirrors the do-harness release-manager
self-test discipline: derivation policy is pure and testable, not hidden in
workflow YAML.
"""

import json
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "release_derive.py"


def git(repo, *args):
    subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True)


def commit(repo, subject, body=""):
    (repo / "f.txt").write_text(subject)
    git(repo, "add", "-A")
    if body:
        git(repo, "commit", "-m", subject, "-m", body)
    else:
        git(repo, "commit", "-m", subject)


@pytest.fixture
def repo(tmp_path):
    root = tmp_path / "repo"
    root.mkdir()
    git(root, "init", "-b", "main")
    git(root, "config", "user.email", "test@example.com")
    git(root, "config", "user.name", "test")
    (root / "pyproject.toml").write_text('[project]\nname = "x"\nversion = "0.1.0"\n')
    commit(root, "chore: initial")
    git(root, "tag", "v0.1.0")
    return root


def derive(repo, *extra):
    proc = subprocess.run(
        ["python", str(SCRIPT), "--root", str(repo), "next", "--format", "json", *extra],
        capture_output=True,
        text=True,
    )
    assert proc.returncode == 0, proc.stderr
    return json.loads(proc.stdout)


def test_feat_derives_minor(repo):
    commit(repo, "feat(cli): add something")
    report = derive(repo)
    assert (report["bump"], report["next"]) == ("minor", "0.2.0")
    assert report["release_worthy"] == 1


def test_fix_derives_patch(repo):
    commit(repo, "fix: repair edge case")
    commit(repo, "perf: faster path")
    report = derive(repo)
    assert (report["bump"], report["next"]) == ("patch", "0.1.1")
    assert report["release_worthy"] == 2


def test_breaking_marker_derives_major(repo):
    commit(repo, "feat(api)!: drop legacy flag")
    assert derive(repo)["bump"] == "major"


def test_breaking_footer_derives_major(repo):
    commit(repo, "fix: change default", "BREAKING CHANGE: default flipped")
    assert derive(repo)["bump"] == "major"


def test_prose_breaking_is_not_breaking(repo):
    commit(repo, "fix: calm change", "this introduces no breaking changes")
    report = derive(repo)
    assert report["breaking"] == 0
    assert report["bump"] == "patch"


def test_docs_only_derives_none(repo):
    commit(repo, "docs: refresh guide")
    commit(repo, "chore(deps): bump something")
    report = derive(repo)
    assert report["bump"] == "none"
    assert report["next"] == ""


def test_pending_when_manifest_ahead_untagged(repo):
    commit(repo, "feat: already applied")
    (repo / "pyproject.toml").write_text('[project]\nname = "x"\nversion = "0.2.0"\n')
    git(repo, "add", "-A")
    git(repo, "commit", "-m", "chore(release): v0.2.0")
    report = derive(repo)
    assert report["bump"] == "pending"
    assert report["current"] == "0.2.0"


def test_tagged_anywhere_is_not_pending(repo):
    # The manual release.sh flow can leave a tag unreachable from main while
    # the merged PR carries the same version; that version was cut, so the
    # derivation moves on instead of proposing it again.
    git(repo, "checkout", "-b", "side")
    (repo / "pyproject.toml").write_text('[project]\nname = "x"\nversion = "0.2.0"\n')
    commit(repo, "chore(release): v0.2.0")
    git(repo, "tag", "v0.2.0")
    git(repo, "checkout", "main")
    (repo / "pyproject.toml").write_text('[project]\nname = "x"\nversion = "0.2.0"\n')
    commit(repo, "chore(release): v0.2.0 (#1)")
    commit(repo, "fix: post-release work")
    report = derive(repo, "--published", "v0.1.0,v0.2.0")
    assert report["bump"] == "patch"
    assert report["next"] == "0.2.1"


def test_pending_release_hold(repo):
    commit(repo, "fix: something")
    report = derive(repo, "--published", "")
    assert report["bump"] == "pending-release"


def test_eligible_threshold():
    def eligible(count, bump, force=False):
        cmd = ["python", str(SCRIPT), "eligible", str(count), bump]
        if force:
            cmd.append("--force")
        proc = subprocess.run(cmd, capture_output=True, text=True)
        assert proc.returncode == 0, proc.stderr
        return proc.stdout.strip()

    assert eligible(2, "patch") == "false"
    assert eligible(3, "patch") == "true"
    assert eligible(1, "minor", force=True) == "true"
    assert eligible(9, "none") == "false"


def test_prepare_rejects_foreign_root(repo, tmp_path):
    other = tmp_path / "other"
    other.mkdir()
    proc = subprocess.run(
        ["python", str(SCRIPT), "--root", str(other), "prepare", "0.2.0"],
        capture_output=True,
        text=True,
    )
    assert proc.returncode != 0


def test_prepare_rejects_bad_version(repo):
    before = (repo / "pyproject.toml").read_text()
    proc = subprocess.run(
        ["python", str(SCRIPT), "--root", str(repo), "prepare", "01.2.3"],
        capture_output=True,
        text=True,
    )
    assert proc.returncode != 0
    assert (repo / "pyproject.toml").read_text() == before
