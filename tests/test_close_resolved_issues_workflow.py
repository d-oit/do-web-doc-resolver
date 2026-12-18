from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW_PATH = ROOT / ".github" / "workflows" / "close-resolved-issues.yml"


def test_close_resolved_issues_never_closes_on_its_own() -> None:
    text = WORKFLOW_PATH.read_text()
    workflow = yaml.safe_load(text)

    assert workflow["permissions"] == {
        "contents": "read",
        "issues": "write",
        "pull-requests": "read",
    }

    steps = workflow["jobs"]["comment-on-linked-issues"]["steps"]
    script = steps[-1]["with"]["script"]

    # GitHub's own default-branch scoped linking closes the issue; the workflow
    # only annotates it.
    assert "issues.update" not in script
    assert "state: 'closed'" not in script
    assert "pull_request.merged" in text or "merged == true" in text
    assert "selectIssuesToClose" in script
    assert "commentMarker" in script
    assert "github.paginate(github.rest.issues.listComments" in script


def test_close_resolved_issues_reads_body_not_merged_payload_text() -> None:
    workflow = yaml.safe_load(WORKFLOW_PATH.read_text())
    script = workflow["jobs"]["comment-on-linked-issues"]["steps"][-1]["with"]["script"]

    # Title text must never become a closure/annotation instruction.
    assert "pr.title" not in script
    assert "prBody" not in script


def test_checkout_does_not_persist_credentials() -> None:
    workflow = yaml.safe_load(WORKFLOW_PATH.read_text())
    checkout = workflow["jobs"]["comment-on-linked-issues"]["steps"][0]

    assert checkout["with"]["persist-credentials"] is False
