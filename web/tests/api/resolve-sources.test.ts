import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const providerState = vi.hoisted(() => ({
  structured: new Map<string, { markdown: string; sources: Array<{ title: string; url: string; provider: string }> }>(),
  savedRecords: [] as unknown[],
}));

vi.mock("../../lib/resolvers/index", async () => {
  const { acceptableContent } = await import("../helpers/acceptable-content");
  function isUrl(input: string): boolean {
    return /^https?:\/\//i.test(input.trim());
  }
  function makeProvider(name: string) {
    return async function provider(input: string) {
      const structured = providerState.structured.get(name);
      if (structured) return structured;
      return acceptableContent(`${name} result`, input);
    };
  }
  return {
    isUrl,
    queryProviders: {
      exa_mcp: makeProvider("exa_mcp"),
      wikipedia: makeProvider("wikipedia"),
      duckduckgo: makeProvider("duckduckgo"),
    },
    urlProviders: {
      llms_txt: makeProvider("llms_txt"),
      jina: makeProvider("jina"),
      direct_fetch: makeProvider("direct_fetch"),
    },
  };
});

vi.mock("../../lib/validation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/validation")>();
  return {
    ...actual,
    validateUrlForFetchAsync: vi.fn().mockResolvedValue({ valid: true }),
  };
});

vi.mock("../../lib/rate-limit", () => ({
  enforceRateLimit: vi.fn().mockResolvedValue({
    allowed: true,
    remaining: 10,
    resetAt: Date.now() + 60_000,
  }),
  getClientIdentifier: vi.fn().mockReturnValue("test-ip"),
}));

vi.mock("../../lib/records", () => ({
  save: vi.fn((_sessionId: string, record: unknown) => {
    providerState.savedRecords.push(record);
  }),
}));

import { POST } from "../../app/api/resolve/route";
import * as cache from "../../lib/cache";
import { createSessionToken, SESSION_COOKIE } from "../../lib/session";
import { acceptableContent } from "../helpers/acceptable-content";

function request(body: unknown, token: string): NextRequest {
  return new NextRequest("http://localhost/api/resolve", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: `${SESSION_COOKIE}=${token}`,
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/resolve provider and source attribution", () => {
  beforeEach(() => {
    cache.clear();
    providerState.structured.clear();
    providerState.savedRecords.length = 0;
    vi.stubEnv("EXA_API_KEY", "");
    vi.stubEnv("SERPER_API_KEY", "");
    vi.stubEnv("TAVILY_API_KEY", "");
    vi.stubEnv("FIRECRAWL_API_KEY", "");
    vi.stubEnv("MISTRAL_API_KEY", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns the actual winning provider and structured sources for default query resolution", async () => {
    const { token } = createSessionToken();
    const query = "default winner query";
    const markdown = acceptableContent("exa mcp result", query);
    providerState.structured.set("exa_mcp", {
      markdown,
      sources: [{ title: "Exa source", url: "https://exa.example/source", provider: "exa_mcp" }],
    });

    const response = await POST(request({ query, profile: "free" }, token));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.provider).toBe("exa_mcp");
    expect(data.sources).toEqual([
      { title: "Exa source", url: "https://exa.example/source", provider: "exa_mcp" },
    ]);
    expect(providerState.savedRecords.at(-1)).toMatchObject({
      source: "exa_mcp",
      sources: [{ title: "Exa source", url: "https://exa.example/source", provider: "exa_mcp" }],
    });

    const cached = await POST(request({ query, profile: "free" }, token));
    const cachedData = await cached.json();
    expect(cachedData.cache_hit).toBe(true);
    expect(cachedData.provider).toBe("exa_mcp");
    expect(cachedData.sources).toEqual(data.sources);
  });

  it("returns the actual winning provider and target URL source for default URL resolution", async () => {
    const { token } = createSessionToken();
    const url = "https://example.com/docs/page";
    const response = await POST(request({ url, profile: "free" }, token));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.provider).not.toBe("cascade");
    expect(data.sources).toEqual([
      expect.objectContaining({ url: "https://example.com/docs/page", provider: data.provider }),
    ]);
  });

  it("preserves per-provider source attribution for parallel results", async () => {
    const { token } = createSessionToken();
    const query = "parallel source query";
    providerState.structured.set("exa_mcp", {
      markdown: acceptableContent("exa parallel", query),
      sources: [{ title: "Exa", url: "https://exa.example/parallel", provider: "exa_mcp" }],
    });
    providerState.structured.set("wikipedia", {
      markdown: acceptableContent("wikipedia parallel", query),
      sources: [{ title: "Wiki", url: "https://wikipedia.example/parallel", provider: "wikipedia" }],
    });

    const response = await POST(
      request(
        { query, providers: ["exa_mcp", "wikipedia"], profile: "free", deepResearch: true },
        token
      )
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.provider).toBe("exa_mcp+wikipedia");
    expect(data.sources).toEqual([
      { title: "Exa", url: "https://exa.example/parallel", provider: "exa_mcp" },
      { title: "Wiki", url: "https://wikipedia.example/parallel", provider: "wikipedia" },
    ]);
  });

  it("derives sources from legacy cached entries without source metadata", async () => {
    const { token, sessionId } = createSessionToken();
    const query = "legacy cached query";
    const descriptor = cache.createResolutionDescriptor({
      sessionId,
      input: query,
      mode: "query",
      providers: ["wikipedia"],
      profile: "free",
      deepResearch: false,
      maxChars: 8000,
    });
    await cache.set(descriptor, {
      markdown:
        "Title: Legacy title\nURL: https://legacy.example/page\n\nHighlights:\nLegacy content.",
      provider: "wikipedia",
      quality: {
        score: 80,
        tooShort: false,
        missingLinks: false,
        duplicateHeavy: false,
        noisy: false,
        acceptable: true,
        relevance: 1,
      },
    });

    const response = await POST(
      request({ query, providers: ["wikipedia"], profile: "free" }, token)
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.cache_hit).toBe(true);
    expect(data.provider).toBe("wikipedia");
    expect(data.sources).toEqual([
      { title: "Legacy title", url: "https://legacy.example/page", provider: "wikipedia" },
    ]);
  });
});
