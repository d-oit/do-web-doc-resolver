#!/usr/bin/env python3
"""Auto-fixers for documentation validation (split from doc_validator.py)."""

from __future__ import annotations

import re
from pathlib import Path

from scripts.doc_models import Report

REPO_ROOT = Path(__file__).resolve().parent.parent


def fix_cargo_features(report: Report) -> int:
    """Auto-update RUST_CLI.md with missing Cargo features."""
    fixed = 0
    issues = [i for i in report.issues if i.category == "feature-sync"]
    if not issues:
        return 0

    cargo_toml = REPO_ROOT / "cli/Cargo.toml"
    rust_cli_md = REPO_ROOT / ".agents/skills/do-web-doc-resolver/references/RUST_CLI.md"

    toml_content = cargo_toml.read_text()
    features_section = toml_content.split("[features]")[1].split("[")[0]
    all_features = [
        f.split("=")[0].strip() for f in features_section.strip().splitlines() if "=" in f
    ]

    md_content = rust_cli_md.read_text()
    if "## Features" in md_content:
        lines = md_content.splitlines()
        feature_idx = -1
        for i, line in enumerate(lines):
            if "## Features" in line:
                feature_idx = i
                break

        if feature_idx != -1:
            for feature in all_features:
                if feature not in md_content:
                    lines.insert(feature_idx + 2, f"- `{feature}`: [Description needed]")
                    fixed += 1

            if fixed > 0:
                rust_cli_md.write_text("\n".join(lines))

    return fixed


def fix_duplicate_links(report: Report, doc: str = "README.md") -> int:
    """Remove duplicate markdown links from a doc, keeping the first occurrence.

    Only whole-line duplicate links are removed (a line whose trimmed content is
    exactly a single markdown link), so prose containing a link is never touched.
    """
    fixed = 0
    path = REPO_ROOT / doc
    if not path.exists():
        return fixed

    issues = [i for i in report.issues if i.category == "duplicate-link" and i.doc == doc]
    if not issues:
        return fixed

    content = path.read_text(encoding="utf-8")
    lines = content.splitlines(keepends=True)
    seen: set[tuple[str, str]] = set()
    # A line whose trimmed content is exactly one markdown link: [text](target)
    whole_line_link = re.compile(r"^\[([^\]]+)\]\(([^)]+)\)$")
    new_lines = []

    for line in lines:
        trimmed = line.strip()
        match = whole_line_link.match(trimmed)
        if match:
            key = (match.group(1), match.group(2))
            if key in seen:
                fixed += 1
                continue
            seen.add(key)
        new_lines.append(line)

    if fixed > 0:
        path.write_text("".join(new_lines), encoding="utf-8")
    return fixed


def fix_rust_architecture(report: Report) -> int:
    """Sync RUST_CLI.md architecture with actual file tree."""
    fixed = 0
    issues = [i for i in report.issues if i.category == "arch-sync"]
    if not issues:
        return 0

    return fixed
