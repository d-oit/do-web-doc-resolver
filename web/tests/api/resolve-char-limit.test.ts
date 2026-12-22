import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  queryContent: new Map<string, string | null>(),
  urlContent: new Map<string, string | null>(),
  save: vi.fn(),
}));

vi.mock("../../lib/resolvers/index", () => {
  function isUrl(input: string): boolean {
    return /^https?:\/\//i.test(input.trim());
  }

  function makeQueryProvider(name: string) {
    return async function provider(): Promise<string | null> {
      return state.queryContent.get(name) ?? null;
    };
  }

  function makeUrlProvider(name: string) {
    return async function provider(): Promise<string | null> {
      return state.urlContent.get(name) ?? null;
    };
  }

  return {
    isUrl,
    queryProviders: {
      exa: makeQueryProvider("exa"),
      serper: makeQueryProvider("serper"),
      tavily: makeQueryProvider("tavily"),
      wikipedia: makeQueryProvider("wikipedia"),
      exa_mcp: makeQueryProvider("exa_mcp"),
      brave: makeQueryProvider("brave"),
      mojeek: makeQueryProvider("mojeek"),
      duckduckgo: makeQueryProvider("duckduckgo"),
      mistral_websearch: makeQueryProvider("mistral_websearch"),
    },
    urlProviders: {
      llms_txt: makeUrlProvider("llms_txt"),
      jina: makeUrlProvider("jina"),
      firecrawl: makeUrlProvider("firecrawl"),
      direct_fetch: makeUrlProvider("direct_fetch"),
      mistral_browser: makeUrlProvider("mistral_browser"),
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
  save: state.save,
}));

import { POST } from "../../app/api/resolve/route";
import * as cache from "../../lib/cache";
import { createSessionToken, SESSION_COOKIE } from "../../lib/session";
import { Logger } from "../../lib/log";
import { searchViaSerper } from "../../lib/resolvers/query";
import { acceptableContent } from "../helpers/acceptable-content";

const LIMIT = 100;

interface ResolveBody {
  query?: string;
  url?: string;
  providers?: string[];
  profile?: string;
  deepResearch?: boolean;
  maxChars?: number;
  skipCache?: boolean;
}

function request(body: ResolveBody, token?: string): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.cookie = `${SESSION_COOKIE}=${token}`;
  return new NextRequest("http://localhost/api/resolve", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

async function resolve(body: ResolveBody, token?: string) {
  const response = await POST(request(body, token));
  const data = await response.json();
  return { response, data };
}

function codePoints(text: string): number {
  return Array.from(text).length;
}

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function lastSavedContent(): string {
  const call = state.save.mock.calls.at(-1);
  if (!call) throw new Error("expected a saved record");
  const record = call[1] as { content: string };
  return record.content;
}

function withEmojiPrefix(prefix: string, topic: string): string {
  const lines = Array.from(
    { length: 14 },
    (_, index) => `${topic} boundary detail ${index + 1} for quality checks.`
  );
  return `${prefix}\n\n${lines.join("\n")}\n\n[Reference](https://example.com/docs)`;
}

describe("requested character limit", () => {
  beforeEach(() => {
    cache.clear();
    state.queryContent.clear();
    state.urlContent.clear();
    state.save.mockClear();
    vi.stubEnv("EXA_API_KEY", "");
    vi.stubEnv("SERPER_API_KEY", "");
    vi.stubEnv("TAVILY_API_KEY", "");
    vi.stubEnv("FIRECRAWL_API_KEY", "");
    vi.stubEnv("MISTRAL_API_KEY", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("limits parallel results and shares the budget across headings", async () => {
    vi.stubEnv("EXA_API_KEY", "test-exa");
    vi.stubEnv("TAVILY_API_KEY", "test-tavily");
    state.queryContent.set("exa", acceptableContent("exa content", "parallel limit"));
    state.queryContent.set(
      "wikipedia",
      acceptableContent("wikipedia content", "parallel limit")
    );
    state.queryContent.set("tavily", acceptableContent("tavily content", "parallel limit"));

    const { response, data } = await resolve({
      query: "parallel limit",
      providers: ["exa", "wikipedia", "tavily"],
      profile: "quality",
      deepResearch: true,
      maxChars: LIMIT,
    });

    expect(response.status).toBe(200);
    expect(codePoints(data.markdown)).toBeLessThanOrEqual(LIMIT);
    expect(data.markdown).toContain("## Results from exa");
    expect(data.markdown).toContain("## Results from wikipedia");
    expect(data.markdown).toContain("## Results from tavily");

    const sections = data.markdown.split("\n\n---\n\n");
    expect(sections.length).toBe(3);
    for (const section of sections) {
      const [heading, ...body] = section.split("\n\n");
      expect(heading.startsWith("## Results from ")).toBe(true);
      expect(body.join("\n\n").trim().length).toBeGreaterThan(0);
    }

    expect(lastSavedContent()).toBe(data.markdown);
  });

  it("limits a single Serper response at the character boundary", async () => {
    vi.stubEnv("SERPER_API_KEY", "test-serper");
    state.queryContent.set(
      "serper",
      withEmojiPrefix("s".repeat(49) + "😀".repeat(60), "single serper limit")
    );

    const { response, data } = await resolve({
      query: "single serper limit",
      providers: ["serper"],
      profile: "balanced",
      maxChars: LIMIT,
    });

    expect(response.status).toBe(200);
    expect(codePoints(data.markdown)).toBeLessThanOrEqual(LIMIT);
    expect(hasLoneSurrogate(data.markdown)).toBe(false);
    expect(data.markdown).toContain("😀");
    expect(lastSavedContent()).toBe(data.markdown);
  });

  it("limits a URL response without splitting an emoji", async () => {
    state.urlContent.set(
      "direct_fetch",
      withEmojiPrefix("u".repeat(49) + "😀".repeat(60), "documentation page extraction")
    );

    const { token } = createSessionToken();
    const { response, data } = await resolve(
      {
        url: "https://notion.so/test-page-char-limit",
        profile: "free",
        maxChars: LIMIT,
      },
      token
    );

    expect(response.status).toBe(200);
    expect(codePoints(data.markdown)).toBeLessThanOrEqual(LIMIT);
    expect(hasLoneSurrogate(data.markdown)).toBe(false);
    expect(data.markdown).toContain("😀");
    expect(lastSavedContent()).toBe(data.markdown);
  });

  it("limits a cached response without splitting an emoji", async () => {
    const { token, sessionId } = createSessionToken();
    const query = "cached limit query";
    const descriptor = cache.createResolutionDescriptor({
      sessionId,
      input: query,
      mode: "query",
      providers: ["serper"],
      profile: "balanced",
      deepResearch: false,
      maxChars: LIMIT,
    });
    const cachedMarkdown = "c".repeat(49) + "😀".repeat(80);
    await cache.set(descriptor, {
      markdown: cachedMarkdown,
      provider: "serper",
      quality: {
        score: 1,
        tooShort: false,
        missingLinks: false,
        duplicateHeavy: false,
        noisy: false,
        acceptable: true,
        relevance: 1,
      },
    });

    const { response, data } = await resolve(
      { query, providers: ["serper"], profile: "balanced", maxChars: LIMIT },
      token
    );

    expect(response.status).toBe(200);
    expect(data.cache_hit).toBe(true);
    expect(codePoints(data.markdown)).toBeLessThanOrEqual(LIMIT);
    expect(hasLoneSurrogate(data.markdown)).toBe(false);
    expect(data.markdown).toContain("😀");
    expect(state.save).not.toHaveBeenCalled();
  });

  it("counts the Serper prefix toward the limit", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              organic: [{ snippet: "s".repeat(49) + "😀".repeat(60) }],
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
      )
    );

    const result = await searchViaSerper("serper query", "test-key", new Logger("error"), LIMIT);

    expect(result).not.toBeNull();
    if (!result) return;
    expect(result.startsWith("Search results for: serper query")).toBe(true);
    expect(codePoints(result)).toBeLessThanOrEqual(LIMIT);
    expect(hasLoneSurrogate(result)).toBe(false);
  });
});
