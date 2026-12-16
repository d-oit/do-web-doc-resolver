"""Regression tests for the auto-release CI approval step.

Run the real step script from .github/workflows/auto-release.yml with a stub
`gh` command in PATH, so the branch, bot-author, and fork guards are tested
against GitHub API responses without network access.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess  # nosec B404 - hermetic stub invocation uses fixed argv, never shell=True
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
import yaml

ROOT = Path(__file__).resolve().parent.parent
WORKFLOW = ROOT / ".github" / "workflows" / "auto-release.yml"
REPO = "d-oit/do-web-doc-resolver"
STEP_NAME = "Approve CI runs for the release pull request"
BOT = "github-actions[bot]"
HEAD_SHA = "abc123"
_SAME_REPO = {"full_name": REPO, "fork": False}
_DEFAULT_HEAD_REPO = object()
_PR_GUARD_MSG = "failed the bot release PR guard"

GH_STUB = """#!/usr/bin/env bash
set -euo pipefail
url=""; method="GET"; jqexpr=""
while [ $# -gt 0 ]; do
  case "$1" in
    api) ;;
    -X) shift; method="$1" ;;
    --paginate) ;;
    --jq) shift; jqexpr="$1" ;;
    repos/*) url="$1" ;;
    *) printf 'stub gh: unexpected argument %s\\n' "$1" >&2; exit 2 ;;
  esac
  shift
done
printf '%s %s\\n' "$method" "$url" >> "$GH_CALLS_LOG"
if [ "$method" = "POST" ]; then
  if [[ "$url" =~ /actions/runs/([0-9]+)/approve$ ]]; then
    if [ "${GH_APPROVE_FAIL:-0}" = "1" ]; then
      printf 'HTTP 403 approval denied\\n' >&2
      exit 1
    fi
    printf '%s\\n' "${BASH_REMATCH[1]}" >> "$GH_APPROVED_LOG"
    exit 0
  fi
  printf 'stub gh: unexpected POST %s\\n' "$url" >&2
  exit 2
fi
case "$url" in
  *"/pulls?state=open"*) payload="$(cat "$GH_PULLS_FILE")" ;;
  *"/actions/runs?"*) payload="$(cat "$GH_RUNS_FILE")" ;;
  *) printf 'stub gh: unexpected GET %s\\n' "$url" >&2; exit 2 ;;
esac
if [ -n "$jqexpr" ]; then
  printf '%s' "$payload" | jq -r "$jqexpr"
else
  printf '%s' "$payload"
fi
"""

SLEEP_STUB = "#!/usr/bin/env bash\nexit 0\n"


@dataclass(frozen=True)
class StepResult:
    returncode: int
    output: str
    calls: tuple[str, ...]
    approved: tuple[str, ...]


RunStep = Callable[..., StepResult]


def _write_executable(path: Path, body: str) -> None:
    path.write_text(body, encoding="utf-8")
    path.chmod(0o755)


def _lines(path: Path) -> tuple[str, ...]:
    return tuple(path.read_text(encoding="utf-8").splitlines()) if path.exists() else ()


def _approval_step_script() -> str:
    data = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
    steps = data["jobs"]["prepare"]["steps"]
    step = next((s for s in steps if isinstance(s, dict) and s.get("name") == STEP_NAME), None)
    assert step is not None, f"missing {STEP_NAME!r} step in {WORKFLOW}"
    script = step.get("run")
    assert isinstance(script, str) and script.strip(), f"{STEP_NAME!r} step has no run script"
    return script


def _pr(
    *,
    ref: str = "release/v0.9.9",
    base: str = "main",
    author: str = BOT,
    head_repo: Any = _DEFAULT_HEAD_REPO,
) -> dict[str, Any]:
    if head_repo is _DEFAULT_HEAD_REPO:
        head_repo = _SAME_REPO
    return {
        "number": 802,
        "head": {"ref": ref, "sha": HEAD_SHA, "repo": head_repo},
        "base": {"ref": base},
        "user": {"login": author},
    }


def _held_run(
    run_id: int,
    *,
    sha: str = HEAD_SHA,
    repo: str = REPO,
    actor: str = BOT,
    name: str = "CI",
) -> dict[str, Any]:
    return {
        "id": run_id,
        "name": name,
        "status": "completed",
        "conclusion": "action_required",
        "head_sha": sha,
        "head_repository": {"full_name": repo},
        "actor": {"login": actor},
    }


def _assert_blocked(result: StepResult, reason: str) -> None:
    assert result.returncode == 0, result.output
    assert result.approved == ()
    assert not any(call.startswith("POST ") for call in result.calls)
    assert reason in result.output


@pytest.fixture
def run_step(tmp_path: Path) -> RunStep:
    if shutil.which("bash") is None or shutil.which("jq") is None:
        pytest.skip("approval step test needs bash and jq")
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    _write_executable(bin_dir / "gh", GH_STUB)
    _write_executable(bin_dir / "sleep", SLEEP_STUB)
    step_script = tmp_path / "approve.sh"
    step_script.write_text(_approval_step_script(), encoding="utf-8")
    pulls_file = tmp_path / "pulls.json"
    runs_file = tmp_path / "runs.json"
    calls_file = tmp_path / "calls.log"
    approved_file = tmp_path / "approved.log"

    def _run(
        pr: dict[str, Any],
        *,
        version: str = "0.9.9",
        runs: list[dict[str, Any]] | None = None,
        approve_fail: bool = False,
    ) -> StepResult:
        for path in (calls_file, approved_file):
            path.unlink(missing_ok=True)
        pulls_file.write_text(json.dumps([pr]), encoding="utf-8")
        runs_file.write_text(json.dumps({"workflow_runs": runs or []}), encoding="utf-8")
        env = {
            **os.environ,
            "PATH": f"{bin_dir}{os.pathsep}{os.environ.get('PATH', '')}",
            "GITHUB_REPOSITORY": REPO,
            "VERSION": version,
            "GH_TOKEN": "stub-token",
            "GH_PULLS_FILE": str(pulls_file),
            "GH_RUNS_FILE": str(runs_file),
            "GH_CALLS_LOG": str(calls_file),
            "GH_APPROVED_LOG": str(approved_file),
            "GH_APPROVE_FAIL": "1" if approve_fail else "0",
        }
        proc = subprocess.run(  # nosec B603  # nosemgrep
            ["bash", str(step_script)],
            cwd=tmp_path,
            env=env,
            capture_output=True,
            text=True,
            timeout=30,
        )
        return StepResult(
            proc.returncode, proc.stdout + proc.stderr, _lines(calls_file), _lines(approved_file)
        )

    return _run


def test_approves_only_eligible_held_run(run_step: RunStep) -> None:
    runs = [
        _held_run(101, name="CI"),
        _held_run(102, name="Other SHA", sha="othersha"),
        _held_run(103, name="Fork run", repo="evil/fork"),
        _held_run(104, name="Human run", actor="someone"),
    ]
    result = run_step(_pr(), runs=runs)
    assert result.returncode == 0, result.output
    assert result.approved == ("101",)
    assert "approved run 101 (CI) for abc123" in result.output
    for run_id in ("102", "103", "104"):
        assert not any(f"/actions/runs/{run_id}/approve" in call for call in result.calls)


@pytest.mark.parametrize("ref", ["feature/v0.9.9", "release/v0.8.0"])
def test_branch_guard_blocks_other_branches(run_step: RunStep, ref: str) -> None:
    _assert_blocked(run_step(_pr(ref=ref)), _PR_GUARD_MSG)


def test_invalid_version_blocks_before_api_calls(run_step: RunStep) -> None:
    result = run_step(_pr(), version="0.9")
    _assert_blocked(result, "not a release version")
    assert result.calls == ()


@pytest.mark.parametrize("author", ["d-oit", "dependabot[bot]"])
def test_bot_author_guard_blocks_other_authors(run_step: RunStep, author: str) -> None:
    _assert_blocked(run_step(_pr(author=author)), _PR_GUARD_MSG)


@pytest.mark.parametrize(
    "head_repo",
    [
        {"full_name": "evil/fork", "fork": True},
        {"full_name": REPO, "fork": True},
        {"full_name": "evil/fork", "fork": False},
        None,
    ],
)
def test_fork_guard_blocks_forks_and_missing_head_repo(run_step: RunStep, head_repo: Any) -> None:
    _assert_blocked(run_step(_pr(head_repo=head_repo)), _PR_GUARD_MSG)


def test_base_branch_guard_blocks_non_main(run_step: RunStep) -> None:
    _assert_blocked(run_step(_pr(base="develop")), _PR_GUARD_MSG)


def test_no_held_runs_is_a_noop(run_step: RunStep) -> None:
    result = run_step(_pr(), runs=[])
    assert result.returncode == 0, result.output
    assert result.approved == ()
    assert not any(call.startswith("POST ") for call in result.calls)
    assert "no pending pull_request runs to approve for abc123" in result.output


def test_approval_failure_fails_the_step(run_step: RunStep) -> None:
    result = run_step(_pr(), runs=[_held_run(101)], approve_fail=True)
    assert result.returncode != 0
    assert result.approved == ()
    assert "failed to approve run 101" in result.output
