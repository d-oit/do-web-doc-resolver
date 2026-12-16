import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../lib/log";
import {
  searchViaExaSdkDetailed,
  searchViaSerper,
  searchViaSerperDetailed,
  searchViaTavilyDetailed,
} from "../lib/resolvers/query";

const LONG_TEXT = "Detailed source content. ".repeat(20);

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("structured search adapters", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("retains Serper links in markdown and structured sources", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          organic: [
            {
              title: "Serper result",
              link: "https://serper.example/one",
              snippet: LONG_TEXT,
            },
          ],
        })
      )
    );

    const detailed = await searchViaSerperDetailed("serper query", "key", new Logger("error"));
    expect(detailed?.markdown).toContain("## Serper result");
    expect(detailed?.markdown).toContain("[https://serper.example/one](https://serper.example/one)");
    expect(detailed?.sources).toEqual([
      { title: "Serper result", url: "https://serper.example/one", provider: "serper" },
    ]);

    const stringResult = await searchViaSerper("serper query", "key", new Logger("error"));
    expect(stringResult).toContain("https://serper.example/one");
  });

  it("returns structured Exa sources", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          results: [
            {
              title: "Exa result",
              url: "https://exa.example/page",
              text: LONG_TEXT,
            },
          ],
        })
      )
    );

    const result = await searchViaExaSdkDetailed("exa query", "key", new Logger("error"));
    expect(result?.sources).toEqual([
      { title: "Exa result", url: "https://exa.example/page", provider: "exa" },
    ]);
  });

  it("returns structured Tavily sources", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          results: [
            {
              title: "Tavily result",
              url: "https://tavily.example/page",
              raw_content: LONG_TEXT,
            },
          ],
        })
      )
    );

    const result = await searchViaTavilyDetailed("tavily query", "key", new Logger("error"));
    expect(result?.sources).toEqual([
      { title: "Tavily result", url: "https://tavily.example/page", provider: "tavily" },
    ]);
  });
});
