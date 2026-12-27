"""Contract tests for .github/workflows/release.yml.

Regression guard for #834: one job resolves and validates the requested tag
against the manifests on its own commit, every other job checks out that peeled
SHA, the staged binary is smoke-tested before it is attested, and publication
re-confirms the tag still names the built commit.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml

WORKFLOW = Path(__file__).resolve().parent.parent / ".github" / "workflows" / "release.yml"
CHECKOUT = "actions/checkout@"
GH_RELEASE = "softprops/action-gh-release@"
ATTEST = "actions/attest-build-provenance@"
PREFLIGHT = "scripts/release_preflight.py"
RESOLVE_JOB = "resolve-version"
SHA_REF = "${{ needs.resolve-version.outputs.revision }}"
TAG_REF = "${{ needs.resolve-version.outputs.tag }}"
PUBLISHED_ASSETS = [
    "dist/do-wdr-linux-x86_64",
    "dist/do-wdr-macos-aarch64",
    "dist/do-wdr-windows-x86_64.exe",
]

JOBS: dict[str, Any] = (yaml.safe_load(WORKFLOW.read_text(encoding="utf-8")) or {})["jobs"]


def steps(job: str) -> list[dict[str, Any]]:
    """Every step of a job, as parsed from the workflow."""
    return [step for step in JOBS[job].get("steps") or [] if isinstance(step, dict)]


def step_index(job: str, fragment: str) -> int:
    """Index of the first step in job whose name contains fragment."""
    for index, step in enumerate(steps(job)):
        if fragment.lower() in str(step.get("name") or "").lower():
            return index
    raise AssertionError(f"{job} has no step named like {fragment!r}")


def step_named(job: str, fragment: str) -> dict[str, Any]:
    """The first step in job whose name contains fragment."""
    return steps(job)[step_index(job, fragment)]


def checkouts(job: str) -> list[dict[str, Any]]:
    """Every checkout step of a job."""
    return [step for step in steps(job) if str(step.get("uses") or "").startswith(CHECKOUT)]


def ref_of(job: str) -> Any:
    """The ref the job's checkout asks for."""
    found = checkouts(job)
    assert len(found) == 1, f"{job} should check out exactly once"
    return (found[0].get("with") or {}).get("ref")


def test_resolution_job_gates_the_test_and_build_jobs():
    assert RESOLVE_JOB in JOBS, "release.yml must resolve the tag in its own job"
    for job in ("python-test", "rust-test", "build-binaries", "release"):
        needs = JOBS[job].get("needs") or []
        assert RESOLVE_JOB in needs, f"{job} must wait for {RESOLVE_JOB}"
    outputs = JOBS[RESOLVE_JOB].get("outputs") or {}
    assert {"tag", "version", "revision"} <= set(outputs)


def test_only_the_resolution_job_checks_out_a_tag():
    assert "refs/tags/" in str(ref_of(RESOLVE_JOB)), "the resolution job checks out the tag once"
    for job in ("python-test", "rust-test", "build-binaries", "release"):
        assert "refs/tags/" not in str(ref_of(job)), f"{job} must build a SHA, not a tag name"


def test_every_build_job_checks_out_the_resolved_sha():
    for job in ("python-test", "rust-test", "build-binaries", "release"):
        assert ref_of(job) == SHA_REF, f"{job} must check out the resolved commit"


def test_resolution_validates_the_tag_against_the_manifests():
    run = str(step_named(RESOLVE_JOB, "validate tag").get("run") or "")
    assert f"{PREFLIGHT} resolve" in run
    for flag in ("--tag", "--event-name", "--event-sha", "--github-output"):
        assert flag in run, f"the resolution step must pass {flag}"


def test_publication_reconfirms_the_tag_before_publishing():
    release = step_index("release", "confirm the tag")
    publish = step_index("release", "create github release")
    assert release < publish, "the tag must be re-checked before the release is created"
    run = str(step_named("release", "confirm the tag").get("run") or "")
    assert f"{PREFLIGHT} verify" in run
    assert "--expect-sha" in run


def test_release_publishes_the_resolved_tag():
    with_input = step_named("release", "create github release").get("with") or {}
    assert with_input.get("tag_name") == TAG_REF


def test_builds_use_the_checked_in_lockfile():
    run = str(step_named("build-binaries", "build release").get("run") or "")
    assert "cargo build --release --locked" in run


def test_staged_binary_is_smoke_tested_before_attestation():
    smoke = step_index("build-binaries", "smoke-test")
    attest = step_index("build-binaries", "attestation")
    assert smoke < attest, "the staged executable must be verified before it is attested"
    step = step_named("build-binaries", "smoke-test")
    assert (step.get("env") or {}).get(
        "RELEASE_VERSION"
    ) == "${{ needs.resolve-version.outputs.version }}"
    run = str(step.get("run") or "")
    assert "--version" in run
    assert "${RELEASE_VERSION}" in run


def test_matrix_builds_every_published_platform():
    matrix = JOBS["build-binaries"].get("strategy", {}).get("matrix", {})
    runners = {entry["os"] for entry in matrix.get("include") or []}
    assert runners == {"ubuntu-24.04", "macos-latest", "windows-latest"}
    files = str(
        (step_named("release", "create github release").get("with") or {}).get("files") or ""
    )
    assert [line.strip() for line in files.splitlines() if line.strip()] == PUBLISHED_ASSETS


def test_version_validation_is_not_a_shell_pattern():
    for step in steps(RESOLVE_JOB) + steps("release"):
        run = str(step.get("run") or "")
        assert 'case "$RELEASE_TAG"' not in run, "tag grammar belongs to the preflight script"
        assert "v*.*.*" not in run, "a broad shell pattern cannot validate the tag version"
