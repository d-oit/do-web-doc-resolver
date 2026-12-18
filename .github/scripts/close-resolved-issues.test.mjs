import { test } from "node:test";
import assert from "node:assert/strict";

import {
  commentMarker,
  extractClosingReferences,
  selectIssuesToClose,
} from "./close-resolved-issues.mjs";

function mergedPr(overrides = {}) {
  return {
    number: 42,
    merged: true,
    body: "",
    base: { ref: "main" },
    ...overrides,
  };
}

test("extracts closing keywords from the PR body", () => {
  const body = "Fixes #1\nCloses #22\nresolved #333\nRefs #4\nfix #5 and #6";
  assert.deepEqual(extractClosingReferences(body, 42), [1, 5, 22, 333]);
});

test("ignores Refs, bare numbers and the PR number itself", () => {
  const body = "Refs #7\n#8\nFixes #42\nFixed #9";
  assert.deepEqual(extractClosingReferences(body, 42), [9]);
});

test("default-branch merge closes the linked issue once", () => {
  const { issueNumbers } = selectIssuesToClose({
    pr: mergedPr({ body: "Fixes #10" }),
    defaultBranch: "main",
  });
  assert.deepEqual(issueNumbers, [10]);
});

test("staging merge produces no closure", () => {
  const { issueNumbers, reason } = selectIssuesToClose({
    pr: mergedPr({ body: "Fixes #10", base: { ref: "staging" } }),
    defaultBranch: "main",
  });
  assert.deepEqual(issueNumbers, []);
  assert.match(reason, /staging/);
});

test("unmerged PR produces no closure", () => {
  const { issueNumbers } = selectIssuesToClose({
    pr: mergedPr({ merged: false, body: "Fixes #10" }),
    defaultBranch: "main",
  });
  assert.deepEqual(issueNumbers, []);
});

test("title-only text produces no closure", () => {
  // The title is not passed through: only the body is inspected.
  const { issueNumbers } = selectIssuesToClose({
    pr: mergedPr({ title: "Fixes #10", body: "Refs #10" }),
    defaultBranch: "main",
  });
  assert.deepEqual(issueNumbers, []);
});

test("renamed default branch is honoured", () => {
  const { issueNumbers } = selectIssuesToClose({
    pr: mergedPr({ body: "Closes #3", base: { ref: "trunk" } }),
    defaultBranch: "trunk",
  });
  assert.deepEqual(issueNumbers, [3]);
});

test("duplicate references annotate the issue once", () => {
  const { issueNumbers } = selectIssuesToClose({
    pr: mergedPr({ body: "Fixes #10\nFixes #10\nCloses #10" }),
    defaultBranch: "main",
  });
  assert.deepEqual(issueNumbers, [10]);
});

test("audit marker is unique per pull request", () => {
  assert.equal(commentMarker(42), "<!-- close-resolved-issues:pr-42 -->");
  assert.notEqual(commentMarker(42), commentMarker(43));
});

test("missing payload is a no-op", () => {
  assert.deepEqual(selectIssuesToClose({ pr: null, defaultBranch: "main" }).issueNumbers, []);
});

test("unknown default branch is a no-op", () => {
  const { issueNumbers } = selectIssuesToClose({
    pr: mergedPr({ body: "Fixes #10" }),
    defaultBranch: undefined,
  });
  assert.deepEqual(issueNumbers, []);
});
