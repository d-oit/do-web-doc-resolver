import { afterEach, describe, expect, it, vi } from "vitest";
import { PROVIDERS, PROFILES } from "../app/constants";
import { Logger } from "../lib/log";
import { searchViaBrave, searchViaMojeek, searchViaWikipedia } from "../lib/resolvers/query";

const mockFetch = vi.fn();
global.fetch = mockFetch;

const log = new Logger("error");

const LONG_TEXT = "Detailed documentation for Python asyncio and concurrent code. ".repeat(4);

afterEach(() => {
  mockFetch.mockReset();
});

describe("searchViaWikipedia", () => {
  it("returns markdown results without an API key", async () => {
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          query: {
            search: [
              {
                title: "Python (programming language)",
                snippet: `<span class="searchmatch">Python</span> is a &quot;high-level&quot; language. ${LONG_TEXT}`,
              },
              { title: "Asyncio", snippet: `Asyncio is a Python library. ${LONG_TEXT}` },
            ],
          },
        }),
        { status: 200 }
      )
    );

    const content = await searchViaWikipedia("python asyncio", log);
    expect(content).not.toBeNull();
    expect(content).toContain("## Python (programming language)");
    expect(content).toContain('Python is a "high-level" language.');
    expect(content).toContain(
      "https://en.wikipedia.org/wiki/Python_%28programming_language%29"
    );
    const url = String(mockFetch.mock.calls[0]?.[0]);
    expect(url).toContain("action=query");
    expect(url).toContain("list=search");
    expect(url).toContain("srsearch=python+asyncio");
  });

  it("strips nested tags and never decodes entities twice", async () => {
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          query: {
            search: [
              {
                title: "Entity test",
                snippet:
                  `<b>Bold</b> &amp;lt;script&amp;gt; <<script>script> ` +
                  `&quot;quoted&quot; &#39;single&#39; &lt;i&gt;italic&lt;/i&gt; ${LONG_TEXT}`,
              },
            ],
          },
        }),
        { status: 200 }
      )
    );

    const content = await searchViaWikipedia("entities", log);
    expect(content).not.toBeNull();
    expect(content).toContain('Bold &lt;script&gt; script "quoted" \'single\' italic');
    expect(content).not.toContain("<script");
    expect(content).not.toContain("<b>");
  });

  it("returns null on HTTP error and on thin results", async () => {
    mockFetch.mockResolvedValueOnce(new Response("Rate limited", { status: 429 }));
    expect(await searchViaWikipedia("python asyncio", log)).toBeNull();

    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ query: { search: [] } }), { status: 200 })
    );
    expect(await searchViaWikipedia("python asyncio", log)).toBeNull();
  });
});

describe("searchViaBrave", () => {
  it("sends the subscription token and formats results", async () => {
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          web: {
            results: [
              {
                title: "Python asyncio",
                url: "https://docs.python.org/3/library/asyncio.html",
                description: LONG_TEXT,
              },
            ],
          },
        }),
        { status: 200 }
      )
    );

    const content = await searchViaBrave("python asyncio", "brave-key", log);
    expect(content).not.toBeNull();
    expect(content).toContain("## Python asyncio");
    expect(content).toContain("[https://docs.python.org/3/library/asyncio.html]");
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("api.search.brave.com/res/v1/web/search");
    expect((init.headers as Record<string, string>)["X-Subscription-Token"]).toBe("brave-key");
  });

  it("returns null without a key and on HTTP error", async () => {
    expect(await searchViaBrave("python asyncio", "", log)).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();

    mockFetch.mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }));
    expect(await searchViaBrave("python asyncio", "bad-key", log)).toBeNull();
  });
});

describe("searchViaMojeek", () => {
  it("passes the API key and formats results", async () => {
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          response: {
            status: "OK",
            results: [
              {
                title: "Python asyncio",
                url: "https://docs.python.org/3/library/asyncio.html",
                desc: LONG_TEXT,
              },
            ],
          },
        }),
        { status: 200 }
      )
    );

    const content = await searchViaMojeek("python asyncio", "mojeek-key", log);
    expect(content).not.toBeNull();
    expect(content).toContain("## Python asyncio");
    const url = String(mockFetch.mock.calls[0]?.[0]);
    expect(url).toContain("api.mojeek.com/search");
    expect(url).toContain("api_key=mojeek-key");
    expect(url).toContain("fmt=json");
  });

  it("returns null without a key, on API error, and on empty results", async () => {
    expect(await searchViaMojeek("python asyncio", "", log)).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();

    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ response: { status: "ERROR: Daily Limit Reached" } }),
        { status: 200 }
      )
    );
    expect(await searchViaMojeek("python asyncio", "mojeek-key", log)).toBeNull();

    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ response: { status: "OK", results: [] } }), { status: 200 })
    );
    expect(await searchViaMojeek("python asyncio", "mojeek-key", log)).toBeNull();
  });
});

describe("web provider registration", () => {
  it("registers wikipedia as free and brave/mojeek as keyed providers", () => {
    const byId = Object.fromEntries(PROVIDERS.map((p) => [p.id, p]));
    expect(byId.wikipedia?.free).toBe(true);
    expect(byId.wikipedia?.type).toBe("query");
    expect(byId.brave?.free).toBe(false);
    expect(byId.mojeek?.free).toBe(false);
  });

  it("includes wikipedia in the free profile and brave/mojeek in balanced", () => {
    const free = PROFILES.find((p) => p.id === "free");
    expect(free?.providers).toContain("wikipedia");
    expect(free?.providers).not.toContain("brave");
    expect(free?.providers).not.toContain("mojeek");

    const balanced = PROFILES.find((p) => p.id === "balanced");
    expect(balanced?.providers).toContain("brave");
    expect(balanced?.providers).toContain("mojeek");
    expect(balanced?.providers).toContain("wikipedia");
  });
});
