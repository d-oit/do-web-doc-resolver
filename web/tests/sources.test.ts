import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  extractSourcesFromMarkdown,
  formatMarkdownWithSources,
  normalizeProviderOutput,
  resolveSources,
  sanitizeSourceLinks,
} from "../lib/results";
import SourceLinks from "../app/components/SourceLinks";

describe("source link helpers", () => {
  it("sanitizes, deduplicates, and preserves source order and provider attribution", () => {
    const links = sanitizeSourceLinks(
      [
        { title: "First", url: "https://example.com/a", provider: "tavily" },
        { title: "Duplicate", url: "https://example.com/a", provider: "serper" },
        { title: "Unsafe", url: "javascript:alert(1)", provider: "serper" },
        { title: "", url: "https://example.com/b", provider: "exa" },
        { title: "No provider", url: "https://example.com/c" },
      ],
      "fallback"
    );

    expect(links).toEqual([
      { title: "First", url: "https://example.com/a", provider: "tavily" },
      { title: "example.com", url: "https://example.com/b", provider: "exa" },
      { title: "No provider", url: "https://example.com/c", provider: "fallback" },
    ]);
  });

  it("extracts legacy markdown sources with provider sections and does not invent URLs", () => {
    const markdown = [
      "Title: Legacy result",
      "URL: https://legacy.example/page",
      "",
      "Highlights:",
      "Legacy snippet",
      "---",
      "## Results from serper",
      "",
      "## Serper result",
      "",
      "[https://serper.example/result](https://serper.example/result)",
      "",
      "Unsafe [link](ftp://example.com/file).",
    ].join("\n");

    expect(extractSourcesFromMarkdown(markdown, "legacy")).toEqual([
      { title: "Legacy result", url: "https://legacy.example/page", provider: "legacy" },
      {
        title: "Serper result",
        url: "https://serper.example/result",
        provider: "serper",
      },
    ]);
    expect(extractSourcesFromMarkdown("No links in this content.", "serper")).toEqual([]);
  });

  it("preserves parentheses in markdown and bare source URLs", () => {
    const markdown = [
      "## Wikipedia result",
      "[Rust (programming language)](https://en.wikipedia.org/wiki/Rust_(programming_language))",
      "Bare: https://en.wikipedia.org/wiki/C_(programming_language).",
    ].join("\n");

    expect(extractSourcesFromMarkdown(markdown, "serper")).toEqual([
      {
        title: "Rust (programming language)",
        url: "https://en.wikipedia.org/wiki/Rust_(programming_language)",
        provider: "serper",
      },
      {
        title: "Wikipedia result",
        url: "https://en.wikipedia.org/wiki/C_(programming_language)",
        provider: "serper",
      },
    ]);
  });

  it("prefers structured metadata and falls back to markdown for old records", () => {
    const markdown = "## Old title\n\n[Old](https://old.example/page)";
    expect(
      resolveSources(
        [{ title: "Structured", url: "https://new.example/page", provider: "tavily" }],
        markdown,
        "wikipedia"
      )
    ).toEqual([{ title: "Structured", url: "https://new.example/page", provider: "tavily" }]);

    expect(resolveSources(undefined, markdown, "wikipedia")).toEqual([
      { title: "Old", url: "https://old.example/page", provider: "wikipedia" },
    ]);
  });

  it("appends distinct safe source links to copied markdown and preserves empty input", () => {
    const markdown = "Main result";
    const formatted = formatMarkdownWithSources(markdown, [
      { title: "One", url: "https://example.com/one", provider: "tavily" },
      { title: "One again", url: "https://example.com/one", provider: "serper" },
      { title: "Bad", url: "javascript:alert(1)", provider: "serper" },
      { title: "Two", url: "https://example.com/two", provider: "serper" },
    ]);

    expect(formatted).toBe(
      [
        "Main result",
        "",
        "## Sources",
        "",
        "- [One](https://example.com/one) — tavily",
        "- [Two](https://example.com/two) — serper",
      ].join("\n")
    );
    expect(formatMarkdownWithSources(markdown, [])).toBe(markdown);
  });

  it("normalizes provider outputs and rejects empty content", () => {
    expect(normalizeProviderOutput("text", "wikipedia")).toEqual({ markdown: "text" });
    expect(normalizeProviderOutput("", "wikipedia")).toBeNull();
    expect(
      normalizeProviderOutput(
        { markdown: "text", sources: [{ title: "T", url: "https://example.com", provider: "exa" }] },
        "exa"
      )
    ).toEqual({
      markdown: "text",
      sources: [{ title: "T", url: "https://example.com", provider: "exa" }],
    });
  });
});

describe("SourceLinks", () => {
  it("renders safe source links with provider labels", () => {
    const html = renderToStaticMarkup(
      createElement(SourceLinks, {
        sources: [
          { title: "Docs", url: "https://example.com/docs", provider: "tavily" },
          { title: "Bad", url: "javascript:alert(1)", provider: "serper" },
        ],
      })
    );

    expect(html).toContain('data-testid="source-links"');
    expect(html).toContain('href="https://example.com/docs"');
    expect(html).toContain("Docs");
    expect(html).toContain("tavily");
    expect(html).not.toContain("javascript:");
  });

  it("renders the empty state when no safe sources exist", () => {
    const html = renderToStaticMarkup(createElement(SourceLinks, { sources: [] }));

    expect(html).toContain('data-testid="source-links-empty"');
    expect(html).toContain("No source links available.");
  });
});
