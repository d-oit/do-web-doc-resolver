// Decide which issues a merged pull request may close.
//
// GitHub only auto-closes linked issues when the merge lands on the default
// branch, so this mirrors that rule: a PR merged anywhere else closes nothing.
// Only the PR body is inspected for closing keywords; the title is prose and
// frequently quotes "Fixes #12" examples that must not become instructions.

const CLOSING_KEYWORDS = [
  'close',
  'closes',
  'closed',
  'fix',
  'fixes',
  'fixed',
  'resolve',
  'resolves',
  'resolved',
];

const CLOSING_PATTERN = new RegExp(
  `\\b(?:${CLOSING_KEYWORDS.join('|')})\\s+#(\\d+)\\b`,
  'gi',
);

/**
 * Extract issue numbers referenced with a closing keyword in a PR body.
 * PR numbers and duplicates are dropped; results are sorted ascending.
 *
 * @param {string} body Pull request body.
 * @param {number} prNumber Number of the pull request itself.
 * @returns {number[]} Referenced issue numbers.
 */
export function extractClosingReferences(body, prNumber) {
  const found = new Set();
  const text = typeof body === 'string' ? body : '';

  for (const match of text.matchAll(CLOSING_PATTERN)) {
    const number = Number.parseInt(match[1], 10);
    if (Number.isInteger(number) && number > 0 && number !== prNumber) {
      found.add(number);
    }
  }

  return [...found].sort((a, b) => a - b);
}

/**
 * Issue numbers the merged PR may affect.
 *
 * @param {object} input
 * @param {object} input.pr Pull request payload (`merged`, `number`, `body`,
 *   `base.ref`).
 * @param {string} input.defaultBranch Repository default branch name.
 * @returns {{issueNumbers: number[], reason: string}} Decision and rationale.
 */
export function selectIssuesToClose({ pr, defaultBranch }) {
  if (!pr) {
    return { issueNumbers: [], reason: 'Missing pull_request payload.' };
  }
  if (pr.merged !== true) {
    return { issueNumbers: [], reason: 'Pull request is not merged.' };
  }
  if (!defaultBranch) {
    return { issueNumbers: [], reason: 'Default branch is unknown.' };
  }

  const baseRef = pr.base?.ref;
  if (baseRef !== defaultBranch) {
    return {
      issueNumbers: [],
      reason: `Merged into ${baseRef ?? 'unknown'}, not the default branch ${defaultBranch}.`,
    };
  }

  return {
    issueNumbers: extractClosingReferences(pr.body, pr.number),
    reason: 'Parsed closing keywords from the PR body.',
  };
}

/**
 * Hidden marker that makes audit comments idempotent across reruns.
 *
 * @param {number} prNumber Pull request number.
 * @returns {string} HTML comment marker.
 */
export function commentMarker(prNumber) {
  return `<!-- close-resolved-issues:pr-${prNumber} -->`;
}
