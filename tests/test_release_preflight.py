"""Hermetic tests for scripts/release_preflight.py.

Regression guard for #834: the release tag is resolved once, compared with the
manifests on its own commit, and re-read before publication. Each test builds a
scratch bare remote plus a working clone, so tag pushes, manual dispatch and a
tag moved mid-run are exercised with real temporary Git refs.
"""

import json
import subprocess  # nosec B404 - hermetic git fixtures use fixed argv, never shell=True
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent
SCRIPT = REPO / "scripts" / "release_preflight.py"
SYNC_SCRIPT = REPO / "scripts" / "sync_versions.py"
VERSION = "0.6.0"
TAG = f"v{VERSION}"

VERSION_FILES = {
    "pyproject.toml": f'[project]\nname = "do-web-doc-resolver"\nversion = "{VERSION}"\n',
    "cli/Cargo.toml": f'[package]\nname = "do-wdr"\nversion = "{VERSION}"\n',
    "web/package.json": f'{{\n  "name": "web",\n  "version": "{VERSION}"\n}}\n',
    "cli/src/cli.rs": f'#[command(version = "{VERSION}")]\npub struct Cli {{}}\n',
    "cli/Cargo.lock": f'[[package]]\nname = "do-wdr"\nversion = "{VERSION}"\n',
}


def git(repo: Path, *args: str) -> str:
    """Run git in repo and return stdout."""
    proc = subprocess.run(  # nosec B603  # nosemgrep
        ["git", "-C", str(repo), *args],
        check=True,
        capture_output=True,
        text=True,
    )
    return proc.stdout


def preflight(repo: Path, remote: Path, *args: str) -> subprocess.CompletedProcess:
    """Drive the script against a scratch repository and its bare remote."""
    return subprocess.run(  # nosec B603  # nosemgrep
        [
            sys.executable,
            str(SCRIPT),
            "--root",
            str(repo),
            "--remote",
            str(remote),
            *args,
        ],
        capture_output=True,
        text=True,
    )


def write_tree(repo: Path) -> None:
    """Write every manifest the release reads, all in sync."""
    for name, content in VERSION_FILES.items():
        path = repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
    (repo / "scripts").mkdir(exist_ok=True)
    (repo / "scripts" / "sync_versions.py").write_text(SYNC_SCRIPT.read_text())


def commit(repo: Path, subject: str) -> str:
    """Commit the working tree and return the new commit SHA."""
    git(repo, "add", "-A")
    git(repo, "commit", "-m", subject)
    return git(repo, "rev-parse", "HEAD").strip()


@pytest.fixture
def release_repo(tmp_path: Path) -> tuple[Path, Path]:
    """A bare remote holding one annotated tag on a synchronized tree."""
    remote = tmp_path / "remote.git"
    repo = tmp_path / "repo"
    subprocess.run(  # nosec B603  # nosemgrep
        ["git", "init", "-q", "--bare", str(remote)],
        check=True,
        capture_output=True,
    )
    subprocess.run(  # nosec B603  # nosemgrep
        ["git", "init", "-q", "-b", "main", str(repo)],
        check=True,
        capture_output=True,
    )
    git(repo, "config", "user.email", "test@example.com")
    git(repo, "config", "user.name", "test")
    git(repo, "config", "commit.gpgsign", "false")
    git(repo, "config", "tag.gpgsign", "false")
    write_tree(repo)
    commit(repo, "chore: initial")
    git(repo, "tag", "-a", TAG, "-m", f"Release {TAG}")
    git(repo, "push", "-q", str(remote), "main", TAG)
    return repo, remote


def test_matching_tag_passes(release_repo):
    repo, remote = release_repo
    proc = preflight(repo, remote, "resolve", "--tag", TAG)
    assert proc.returncode == 0, proc.stderr
    report = json.loads(proc.stdout)
    assert report["version"] == VERSION
    assert report["sha"] == git(repo, "rev-parse", "HEAD").strip()
    assert report["tag_object"] != report["sha"]


def test_missing_tag_fails(release_repo):
    repo, remote = release_repo
    proc = preflight(repo, remote, "resolve", "--tag", "v0.9.9")
    assert proc.returncode == 1
    assert "does not exist" in proc.stderr


@pytest.mark.parametrize("tag", ["0.6.0", "v0.6", "v0.6.0-rc1", "v0.6.0.1", "release-v0.6.0"])
def test_malformed_tag_fails(release_repo, tag):
    repo, remote = release_repo
    proc = preflight(repo, remote, "resolve", "--tag", tag)
    assert proc.returncode == 1
    assert "not a vMAJOR.MINOR.PATCH release tag" in proc.stderr


def test_synchronized_tree_under_a_wrong_tag_fails(release_repo):
    repo, remote = release_repo
    git(repo, "tag", "-a", "v0.6.1", "-m", "Release v0.6.1")
    git(repo, "push", "-q", str(remote), "v0.6.1")
    proc = preflight(repo, remote, "resolve", "--tag", "v0.6.1")
    assert proc.returncode == 1
    assert "pyproject.toml declares 0.6.0" in proc.stderr


def test_manifest_drift_on_the_tagged_commit_fails(release_repo):
    repo, remote = release_repo
    (repo / "pyproject.toml").write_text(VERSION_FILES["pyproject.toml"].replace(VERSION, "0.6.1"))
    commit(repo, "chore: bump pyproject only")
    git(repo, "tag", "-a", "v0.6.1", "-m", "Release v0.6.1")
    git(repo, "push", "-q", str(remote), "v0.6.1")
    proc = preflight(repo, remote, "resolve", "--tag", "v0.6.1")
    assert proc.returncode == 1
    assert "out of sync" in proc.stderr


def test_push_event_must_match_the_tagged_commit(release_repo):
    repo, remote = release_repo
    earlier = "0" * 40
    proc = preflight(
        repo, remote, "resolve", "--tag", TAG, "--event-name", "push", "--event-sha", earlier
    )
    assert proc.returncode == 1
    assert "is not what" in proc.stderr


def test_push_event_on_the_tagged_commit_passes(release_repo):
    repo, remote = release_repo
    head = git(repo, "rev-parse", "HEAD").strip()
    proc = preflight(
        repo, remote, "resolve", "--tag", TAG, "--event-name", "push", "--event-sha", head
    )
    assert proc.returncode == 0, proc.stderr
    assert json.loads(proc.stdout)["sha"] == head


def test_manual_dispatch_ignores_the_branch_tip(release_repo):
    repo, remote = release_repo
    (repo / "notes.txt").write_text("later work\n")
    commit(repo, "feat: later work on main")
    branch_tip = git(repo, "rev-parse", "HEAD").strip()
    git(repo, "checkout", "-q", TAG)
    proc = preflight(
        repo,
        remote,
        "resolve",
        "--tag",
        TAG,
        "--event-name",
        "workflow_dispatch",
        "--event-sha",
        branch_tip,
    )
    assert proc.returncode == 0, proc.stderr
    assert json.loads(proc.stdout)["sha"] != branch_tip


def test_dirty_tree_fails(release_repo):
    repo, remote = release_repo
    (repo / "pyproject.toml").write_text(VERSION_FILES["pyproject.toml"] + "\n# local edit\n")
    proc = preflight(repo, remote, "resolve", "--tag", TAG)
    assert proc.returncode == 1
    assert "uncommitted changes" in proc.stderr


def test_github_output_carries_the_resolved_values(release_repo, tmp_path):
    repo, remote = release_repo
    out = tmp_path / "github-output"
    out.write_text("")
    proc = preflight(repo, remote, "resolve", "--tag", TAG, "--github-output", str(out))
    assert proc.returncode == 0, proc.stderr
    values = dict(line.split("=", 1) for line in out.read_text().splitlines())
    assert values["tag"] == TAG
    assert values["version"] == VERSION
    assert values["sha"] == git(repo, "rev-parse", "HEAD").strip()


def test_verify_accepts_an_unmoved_tag(release_repo):
    repo, remote = release_repo
    head = git(repo, "rev-parse", "HEAD").strip()
    proc = preflight(repo, remote, "verify", "--tag", TAG, "--expect-sha", head)
    assert proc.returncode == 0, proc.stderr
    assert json.loads(proc.stdout)["sha"] == head


def test_verify_fails_when_the_tag_moved_during_the_run(release_repo):
    repo, remote = release_repo
    built = git(repo, "rev-parse", "HEAD").strip()
    (repo / "notes.txt").write_text("moved\n")
    commit(repo, "feat: land something else")
    git(repo, "tag", "-f", "-a", TAG, "-m", f"Release {TAG}")
    git(repo, "push", "-q", "--force", str(remote), f"refs/tags/{TAG}")
    proc = preflight(repo, remote, "verify", "--tag", TAG, "--expect-sha", built)
    assert proc.returncode == 1
    assert "now points at" in proc.stderr
