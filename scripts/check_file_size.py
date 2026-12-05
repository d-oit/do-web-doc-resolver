#!/usr/bin/env python3
"""Enforce the 500-line source-file limit (AGENTS.md MAX_LINES_PER_SOURCE_FILE).

Covers Python (scripts/), TypeScript/TSX (web/) and Rust (cli/src/).
Test fixtures, generated lockfiles and vendored skill mirrors are excluded;
the six grandfathered violations from Plan 22 are reported but do not fail
until D15/D29 land.
"""

from __future__ import annotations

import sys
from pathlib import Path

LIMIT = 500

# Six known violations (Plan 22 D15/D29) — reported but exempt from failure.
GRANDFATHERED = {
    "cli/src/providers/direct_fetch.rs",
    "cli/src/resolver/url.rs",
    "web/app/page.tsx",
    "cli/src/semantic_cache/ops.rs",
    "cli/src/resolver/query/mod.rs",
    "scripts/doc_validator.py",
}

PATTERNS = [
    ("scripts", "*.py"),
    ("web/app", "*.ts"),
    ("web/app", "*.tsx"),
    ("web/lib", "*.ts"),
    ("web/lib", "*.tsx"),
    ("cli/src", "*.rs"),
]


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    violations: list[str] = []
    for subdir, glob in PATTERNS:
        base = root / subdir
        if not base.exists():
            continue
        for path in sorted(base.rglob(glob)):
            # Skip tests, fixtures and mirrors — limit applies to source.
            parts = set(path.parts)
            if {"tests", "fixtures", "node_modules", "target"}.intersection(parts):
                continue
            if ".agents" in parts or ".claude" in parts or ".blackbox" in parts:
                continue
            try:
                lines = sum(1 for _ in path.open(encoding="utf-8", errors="ignore"))
            except OSError:
                continue
            if lines > LIMIT:
                rel = str(path.relative_to(root))
                flag = " (grandfathered)" if rel in GRANDFATHERED else ""
                print(f"{rel}: {lines} lines > {LIMIT}{flag}")
                if rel not in GRANDFATHERED:
                    violations.append(rel)
    if violations:
        print(f"\nFAIL: {len(violations)} new file-size violation(s).")
        return 1
    print("OK: no new file-size violations.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
