import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decodeDdgUrl,
  formatSearchMarkdown,
  parseDdgHtml,
  scrimEnabled,
} from "../lib/resolvers/scrim";
import { sandboxArgv } from "../lib/resolvers/scrim-sandbox";

const DDG_HTML = `
<html><body>
  <a rel="nofollow" class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fdocs.python.org%2F3%2Flibrary%2Fasyncio.html&rut=abc">asyncio docs</a>
  <a class="result__snippet" href="https://docs.python.org/3/library/asyncio.html">Asynchronous I/O in Python</a>
  <a rel="nofollow" class="result-link" href="https://realpython.com/async-io-python/">Real Python</a>
  <td class="result-snippet">Hands-on walkthrough</td>
</body></html>
`;

describe("scrim web helpers", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is opt-in via DO_WDR_SCRIM_ENABLED=1", () => {
    vi.stubEnv("DO_WDR_SCRIM_ENABLED", "");
    expect(scrimEnabled()).toBe(false);
    vi.stubEnv("DO_WDR_SCRIM_ENABLED", "1");
    expect(scrimEnabled()).toBe(true);
  });

  it("decodes DuckDuckGo redirect links and keeps direct URLs", () => {
    expect(
      decodeDdgUrl("https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com&rut=abc")
    ).toBe("https://example.com");
    expect(decodeDdgUrl("https://example.com/docs")).toBe("https://example.com/docs");
    expect(decodeDdgUrl("/relative")).toBe("");
  });

  it("does not decode redirect params on lookalike DuckDuckGo hosts", () => {
    expect(decodeDdgUrl("https://duckduckgo.com.evil.com/l/?uddg=https%3A%2F%2Fexample.com")).toBe(
      "https://duckduckgo.com.evil.com/l/?uddg=https%3A%2F%2Fexample.com"
    );
    expect(decodeDdgUrl("https://notduckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com")).toBe(
      "https://notduckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com"
    );
    expect(decodeDdgUrl("https://lite.duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com")).toBe(
      "https://example.com"
    );
  });

  it("parses DuckDuckGo HTML and Lite markup", () => {
    const results = parseDdgHtml(DDG_HTML);
    expect(results).toEqual([
      {
        title: "asyncio docs",
        url: "https://docs.python.org/3/library/asyncio.html",
        snippet: "Asynchronous I/O in Python",
      },
      {
        title: "Real Python",
        url: "https://realpython.com/async-io-python/",
        snippet: "Hands-on walkthrough",
      },
    ]);
  });

  it("formats markdown with headings, snippets and links", () => {
    const markdown = formatSearchMarkdown(parseDdgHtml(DDG_HTML));
    expect(markdown).toContain("## asyncio docs");
    expect(markdown).toContain("Asynchronous I/O in Python");
    expect(markdown).toContain(
      "[https://docs.python.org/3/library/asyncio.html](https://docs.python.org/3/library/asyncio.html)"
    );
    expect(markdown).toContain("\n\n---\n\n");
  });

  it("builds the docker compose sandbox argv with no shell", () => {
    expect(sandboxArgv("/repo/scripts/sandbox/compose.yaml", ["fetch", "https://example.com", "--dump", "markdown"])).toEqual([
      "docker",
      "compose",
      "-f",
      "/repo/scripts/sandbox/compose.yaml",
      "run",
      "--rm",
      "-T",
      "scrim",
      "fetch",
      "https://example.com",
      "--dump",
      "markdown",
    ]);
  });
});
