"""Guard artifact upload settings in GitHub Actions workflows.

Regression guard for #797: hidden paths must opt in to hidden-file uploads,
upload steps must state what happens when no files match, and always-running
uploads must be safe to rerun.
"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import yaml

WORKFLOW_DIR = Path(__file__).resolve().parent.parent / ".github" / "workflows"
UPLOAD_ACTION_PREFIX = "actions/upload-artifact@"


def _artifact_uploads(workflow_dir: Path | None = None) -> Iterator[tuple[str, dict[str, Any]]]:
    root = workflow_dir or WORKFLOW_DIR
    workflows = sorted((*root.glob("*.yml"), *root.glob("*.yaml")))
    for workflow in workflows:
        data = yaml.safe_load(workflow.read_text(encoding="utf-8")) or {}
        if not isinstance(data, dict):
            continue
        for job in (data.get("jobs") or {}).values():
            for step in (job or {}).get("steps") or []:
                if not isinstance(step, dict):
                    continue
                if str(step.get("uses") or "").startswith(UPLOAD_ACTION_PREFIX):
                    yield workflow.name, step


def _with(step: dict[str, Any]) -> dict[str, Any]:
    value = step.get("with")
    return value if isinstance(value, dict) else {}


def _label(workflow: str, step: dict[str, Any]) -> str:
    return f"{workflow}: {step.get('name') or step.get('uses') or 'upload-artifact'}"


def _paths(step: dict[str, Any]) -> list[str]:
    path = str(_with(step).get("path") or "")
    return [line.strip() for line in path.splitlines() if line.strip()]


def _is_hidden(path: str) -> bool:
    parts = path.replace("\\", "/").split("/")
    return any(part.startswith(".") for part in parts if part not in {"", ".", ".."})


def _is_true(value: Any) -> bool:
    return value is True or str(value).strip().lower() == "true"


def _is_always(step: dict[str, Any]) -> bool:
    condition = str(step.get("if") or "").replace("${{", "").replace("}}", "")
    return "".join(condition.split()) == "always()"


def test_upload_steps_declare_missing_file_behavior():
    missing = []
    for workflow, step in _artifact_uploads():
        if _with(step).get("if-no-files-found") not in {"error", "warn", "ignore"}:
            missing.append(_label(workflow, step))
    assert not missing, "upload-artifact steps must set if-no-files-found: " + ", ".join(missing)


def test_hidden_upload_paths_set_include_hidden_files():
    for workflow, step in _artifact_uploads():
        if not any(_is_hidden(path) for path in _paths(step)):
            continue
        message = f"{_label(workflow, step)} must set include-hidden-files: true"
        assert _is_true(_with(step).get("include-hidden-files")), message


def test_always_running_uploads_are_safe_to_rerun():
    for workflow, step in _artifact_uploads():
        if not _is_always(step):
            continue
        with_map = _with(step)
        name = str(with_map.get("name") or "")
        rerun_safe = _is_true(with_map.get("overwrite")) or "github.run_attempt" in name
        assert rerun_safe, (
            f"{_label(workflow, step)} uses always() and a fixed artifact name; "
            "set overwrite: true or include github.run_attempt in the name"
        )


def test_do_harness_evidence_upload_keeps_contract():
    matches = [
        (workflow, step)
        for workflow, step in _artifact_uploads()
        if workflow == "do-harness.yml" and _with(step).get("name") == "do-harness-evidence"
    ]
    assert len(matches) == 1, "expected one Do Harness evidence upload step"
    _, step = matches[0]
    with_map = _with(step)
    assert _is_always(step)
    assert _paths(step) == [".do-harness/"]
    assert _is_true(with_map.get("include-hidden-files"))
    assert with_map.get("if-no-files-found") == "error"
    assert _is_true(with_map.get("overwrite"))


def test_upload_discovery_reads_steps_not_shell_text(tmp_path: Path):
    workflow = tmp_path / "fixture.yml"
    workflow.write_text(
        """jobs:
  check:
    steps:
      - name: Mention upload in shell text
        run: |
          echo "uses: actions/upload-artifact@v7"
      - name: Quoted flow-style upload
        uses: "actions/upload-artifact@v7"
        with: {name: example, path: ".do-harness/",
          include-hidden-files: true, if-no-files-found: error,
          overwrite: true}
""",
        encoding="utf-8",
    )
    uploads = list(_artifact_uploads(tmp_path))
    assert [(name, step.get("name")) for name, step in uploads] == [
        ("fixture.yml", "Quoted flow-style upload")
    ]
