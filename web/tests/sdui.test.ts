import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  resolveValue,
  resolveProps,
  readPath,
} from "../lib/sdui/resolve";
import { validateSduiPage } from "../lib/sdui/schema";
import { HOME_PAGE } from "../lib/sdui/descriptors/home-page";
import { HELP_PAGE } from "../lib/sdui/descriptors/help-page";
import { SETTINGS_PAGE } from "../lib/sdui/descriptors/settings-page";
import { SduiRenderer } from "../app/components/SduiRenderer";
import SourceLinks from "../app/components/SourceLinks";

describe("SDUI expression resolution", () => {
  const runtime = {
    state: {
      query: "rust",
      count: 2,
      items: [{ id: "a" }, { id: "b" }],
      nested: { deep: { value: 42 } },
    },
    actions: {
      setQuery: (value: unknown) => value,
    },
    helpers: {
      double: (value: unknown) => Number(value) * 2,
    },
    refs: { input: { current: null } },
  };

  it("reads dotted paths and array indices", () => {
    expect(readPath(runtime.state, "nested.deep.value")).toBe(42);
    expect(readPath(runtime.state, "items.1.id")).toBe("b");
    expect(readPath(runtime.state, "missing.path")).toBeUndefined();
  });

  it("resolves bindings, calls, refs and actions", () => {
    expect(resolveValue({ $bind: "query" }, runtime)).toBe("rust");
    expect(resolveValue({ $call: "double", args: [{ $bind: "count" }] }, runtime)).toBe(4);
    expect(resolveValue({ $ref: "input" }, runtime)).toBe(runtime.refs.input);
    const bound = resolveValue({ $action: "setQuery" }, runtime) as (v: unknown) => unknown;
    expect(typeof bound).toBe("function");
    expect(bound("hello")).toBe("hello");
  });

  it("evaluates logical and comparison operators", () => {
    expect(resolveValue({ $if: { $gt: { $bind: "count" }, to: 1 }, then: "many", else: "one" }, runtime)).toBe("many");
    expect(resolveValue({ $and: [{ $bind: "query" }, { $eq: { $bind: "count" }, to: 2 }] }, runtime)).toBe(true);
    expect(resolveValue({ $or: [false, { $not: { $bind: "query" } }] }, runtime)).toBe(false);
    expect(resolveValue({ $includes: { $bind: "items" }, needle: { $bind: "count" } }, runtime)).toBe(false);
    expect(resolveValue({ $length: { $bind: "items" } }, runtime)).toBe(2);
    expect(resolveValue({ $concat: ["a-", { $bind: "query" }] }, runtime)).toBe("a-rust");
  });

  it("resolves arrays and objects recursively and drops undefined props", () => {
    expect(
      resolveValue([{ $bind: "query" }, { $bind: "missing" }], runtime)
    ).toEqual(["rust", undefined]);
    expect(
      resolveProps(
        {
          value: { $bind: "query" },
          missing: { $bind: "missing" },
        },
        runtime
      )
    ).toEqual({ value: "rust" });
  });
});

describe("SDUI page descriptors", () => {
  it("validates every page descriptor against the schema", () => {
    for (const page of [HOME_PAGE, HELP_PAGE, SETTINGS_PAGE]) {
      const result = validateSduiPage(page);
      expect(result.success, `${page.id}: ${JSON.stringify(result.error?.issues)}`).toBe(true);
    }
  });

  it("rejects malformed descriptors", () => {
    expect(validateSduiPage({ id: "", version: 1, root: {} }).success).toBe(false);
    expect(validateSduiPage({ id: "x", version: 0, root: {} }).success).toBe(false);
    expect(validateSduiPage({ id: "x", version: 1 }).success).toBe(false);
  });

  it("renders a descriptor tree to markup", () => {
    const components = {
      Badge: ({ label }: { label: string }) =>
        createElement("span", { className: "badge" }, label),
    };
    const page = {
      id: "test",
      version: 1,
      state: { label: "Hello" },
      root: {
        el: "div",
        props: { className: "root" },
        children: [
          { c: "Badge", props: { label: { $bind: "label" } } },
          { when: false, text: "hidden" },
          { el: "p", children: [{ text: "World" }] },
        ],
      },
    };

    const html = renderToStaticMarkup(
      createElement(SduiRenderer, { page, components })
    );

    expect(html).toContain('<div class="root">');
    expect(html).toContain('<span class="badge">Hello</span>');
    expect(html).not.toContain("hidden");
    expect(html).toContain("<p>World</p>");
  });

  it("renders the SourceLinks component from its SDUI descriptor", () => {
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
    expect(html).not.toContain("javascript:");
  });
});
