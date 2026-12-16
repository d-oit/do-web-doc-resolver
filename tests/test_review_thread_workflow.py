from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW_PATH = ROOT / ".github" / "workflows" / "auto-resolve-comments.yml"
AGENTS_PATH = ROOT / "AGENTS.md"


def test_outdated_review_thread_workflow_is_read_only_and_never_mutates() -> None:
    text = WORKFLOW_PATH.read_text()
    workflow = yaml.safe_load(text)

    assert workflow["permissions"] == {
        "contents": "read",
        "pull-requests": "read",
    }
    assert "resolveReviewThread" not in text
    assert "mutation" not in text

    script = workflow["jobs"]["list-outdated"]["steps"][0]["with"]["script"]
    assert "reviewThreads(first: 100, after: $cursor)" in script
    assert "hasNextPage" in script
    assert "thread.isOutdated && !thread.isResolved" in script
    assert "core.summary" in script


def test_agents_documents_reviewer_resolution_for_outdated_threads() -> None:
    text = AGENTS_PATH.read_text()

    assert "Outdated review threads stay open until their feedback is addressed." in text
    assert "A reviewer confirms that the feedback is addressed and resolves the thread." in text
    assert "read-only permissions" in text
