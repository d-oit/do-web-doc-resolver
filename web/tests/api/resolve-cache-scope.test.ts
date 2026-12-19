import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const providerState = vi.hoisted(() => ({
  calls: [] as Array<{
    provider: string;
    query: string;
    maxChars: number;
    hasSerperKey: boolean;
  }>,
  content: new Map<string, string>(),
}));

vi.mock("../../lib/resolvers/index", async () => {
  const { acceptableContent } = await import("../helpers/acceptable-content");

  function makeProvider(name: string) {
    return async function provider(
      query: string,
      keys: { SERPER_API_KEY?: string; TAVILY_API_KEY?: string },
      _log: unknown,
      maxChars: number
    ): Promise<string | null> {
      const callerKey =
        keys.SERPER_API_KEY === "caller-secret" || keys.TAVILY_API_KEY === "caller-secret";
      providerState.calls.push({
        provider: name,
        query,
        maxChars,
        hasSerperKey: callerKey,
      });
      const base = providerState.content.get(name) ?? acceptableContent(name, query);
      return callerKey ? acceptableContent(`${name} caller key`, query) : base;
    };
  }

  function isUrl(input: string): boolean {
    return /^https?:\/\//i.test(input.trim());
  }

  return {
    isUrl,
    queryProviders: {
      serper: makeProvider("serper"),
      tavily: makeProvider("tavily"),
    },
    urlProviders: {},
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
  save: vi.fn(),
}));

import { POST } from "../../app/api/resolve/route";
import * as cache from "../../lib/cache";
import { createSessionToken, SESSION_COOKIE } from "../../lib/session";
import { acceptableContent } from "../helpers/acceptable-content";

interface ResolveBody {
  query?: string;
  providers?: string[];
  profile?: string;
  deepResearch?: boolean;
  maxChars?: number;
  skipCache?: boolean;
  serper_api_key?: string;
}

const QUERY = "cache scope test";
const BASE_OPTIONS: ResolveBody = {
  query: QUERY,
  providers: ["serper"],
  maxChars: 500,
};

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

describe("POST /api/resolve cache scope", () => {
  beforeEach(() => {
    cache.clear();
    providerState.calls.length = 0;
    providerState.content.clear();
    vi.stubEnv("SERPER_API_KEY", "test-env-serper");
    vi.stubEnv("TAVILY_API_KEY", "test-env-tavily");
    vi.stubEnv("EXA_API_KEY", "");
    vi.stubEnv("FIRECRAWL_API_KEY", "");
    vi.stubEnv("MISTRAL_API_KEY", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("hits for the same session and equivalent options", async () => {
    const { token } = createSessionToken();
    const content = acceptableContent("first result", QUERY);
    const display = content.slice(0, 500);
    providerState.content.set("serper", content);

    const first = await resolve(
      { ...BASE_OPTIONS, profile: "balanced", deepResearch: false },
      token
    );
    expect(first.response.status).toBe(200);
    expect(first.data.fallback).toBe(false);
    expect(first.data.cache_hit).toBe(false);
    expect(first.data.markdown).toBe(display);
    expect(providerState.calls).toHaveLength(1);

    const second = await resolve(BASE_OPTIONS, token);
    expect(second.response.status).toBe(200);
    expect(second.data.cache_hit).toBe(true);
    expect(second.data.markdown).toBe(display);
    expect(second.data.provider).toBe("serper");
    expect(second.response.cookies.get(SESSION_COOKIE)).toBeDefined();
    expect(providerState.calls).toHaveLength(1);
  });

  const optionChanges: Array<[string, Partial<ResolveBody>]> = [
    ["profile", { profile: "fast" }],
    ["deep research", { deepResearch: true }],
    ["max chars", { maxChars: 600 }],
    ["provider order", { providers: ["tavily", "serper"] }],
  ];

  it.each(optionChanges)("misses when %s changes", async (_label, change) => {
    const { token } = createSessionToken();
    providerState.content.set("serper", acceptableContent("first result", QUERY));
    providerState.content.set("tavily", acceptableContent("tavily result", QUERY));

    await resolve(BASE_OPTIONS, token);
    const changed = await resolve({ ...BASE_OPTIONS, ...change }, token);

    expect(changed.data.cache_hit).toBe(false);
    expect(providerState.calls.length).toBeGreaterThan(1);
  });

  it("misses for a different session in the same process", async () => {
    const { token: tokenA } = createSessionToken();
    const { token: tokenB } = createSessionToken();
    providerState.content.set("serper", acceptableContent("first result", QUERY));

    await resolve(BASE_OPTIONS, tokenA);
    const other = await resolve(BASE_OPTIONS, tokenB);

    expect(other.data.cache_hit).toBe(false);
    expect(providerState.calls).toHaveLength(2);
  });

  it("does not let a caller key seed a default request", async () => {
    const { token } = createSessionToken();
    const content = acceptableContent("provider result", QUERY);
    const display = content.slice(0, 500);
    providerState.content.set("serper", content);

    const caller = await resolve(
      { ...BASE_OPTIONS, serper_api_key: "caller-secret" },
      token
    );
    expect(caller.data.cache_hit).toBe(false);
    expect(caller.data.markdown).toContain("caller key");
    expect(cache.size()).toBe(0);

    const fallback = await resolve(BASE_OPTIONS, token);
    expect(fallback.data.cache_hit).toBe(false);
    expect(fallback.data.markdown).toBe(display);
    expect(providerState.calls).toHaveLength(2);
  });

  it("does not let a caller key read or overwrite a default cache entry", async () => {
    const { token } = createSessionToken();
    const content = acceptableContent("provider result", QUERY);
    const display = content.slice(0, 500);
    providerState.content.set("serper", content);

    const seeded = await resolve(BASE_OPTIONS, token);
    expect(seeded.data.cache_hit).toBe(false);

    const caller = await resolve(
      { ...BASE_OPTIONS, serper_api_key: "caller-secret" },
      token
    );
    expect(caller.data.cache_hit).toBe(false);
    expect(caller.data.markdown).toContain("caller key");

    const fallback = await resolve(BASE_OPTIONS, token);
    expect(fallback.data.cache_hit).toBe(true);
    expect(fallback.data.markdown).toBe(display);
    expect(providerState.calls).toHaveLength(2);
  });

  it("reports zero new attempts, original source and the current limit on a hit", async () => {
    const { token } = createSessionToken();
    providerState.content.set("serper", acceptableContent("serper", QUERY, 8000));

    const first = await resolve(BASE_OPTIONS, token);
    expect(first.data.markdown).toHaveLength(500);
    expect(first.data.budget.attempts).toBe(1);

    const second = await resolve(BASE_OPTIONS, token);
    expect(second.data.cache_hit).toBe(true);
    expect(second.data.provider).toBe("serper");
    expect(second.data.markdown).toHaveLength(500);
    expect(second.data.budget).toEqual({
      attempts: 0,
      paidAttempts: 0,
      elapsedMs: 0,
      stopReason: null,
    });
    expect(providerState.calls).toHaveLength(1);
  });

  it("truncates a cached result to the current output limit", async () => {
    const { token, sessionId } = createSessionToken();
    const descriptor = cache.createResolutionDescriptor({
      sessionId,
      input: QUERY,
      mode: "query",
      providers: ["serper"],
      profile: "balanced",
      deepResearch: false,
      maxChars: 500,
    });
    await cache.set(descriptor, {
      markdown: "y".repeat(8000),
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

    const hit = await resolve(BASE_OPTIONS, token);

    expect(hit.data.cache_hit).toBe(true);
    expect(hit.data.markdown).toHaveLength(500);
    expect(providerState.calls).toHaveLength(0);
  });

  it("refreshes the cache when skipCache is set", async () => {
    const { token } = createSessionToken();
    providerState.content.set("serper", acceptableContent("first result", QUERY));

    await resolve(BASE_OPTIONS, token);
    const refreshedContent = acceptableContent("refreshed result", QUERY);
    const refreshedDisplay = refreshedContent.slice(0, 500);
    providerState.content.set("serper", refreshedContent);

    const refreshed = await resolve({ ...BASE_OPTIONS, skipCache: true }, token);
    expect(refreshed.data.cache_hit).toBe(false);
    expect(refreshed.data.markdown).toBe(refreshedDisplay);

    const hit = await resolve(BASE_OPTIONS, token);
    expect(hit.data.cache_hit).toBe(true);
    expect(hit.data.markdown).toBe(refreshedDisplay);
    expect(providerState.calls).toHaveLength(2);
  });


  it("hits when a URL-only provider is normalized away from the same selection", async () => {
    const { token } = createSessionToken();
    vi.stubEnv("FIRECRAWL_API_KEY", "test-firecrawl");
    const content = acceptableContent("serper", QUERY);
    providerState.content.set("serper", content);

    const first = await resolve(
      { ...BASE_OPTIONS, providers: ["firecrawl", "serper"], profile: "balanced" },
      token
    );
    expect(first.response.status).toBe(200);
    expect(first.data.cache_hit).toBe(false);
    expect(providerState.calls.map((c) => c.provider)).toEqual(["serper"]);

    const second = await resolve(
      { ...BASE_OPTIONS, providers: ["serper"], profile: "balanced" },
      token
    );
    expect(second.response.status).toBe(200);
    expect(second.data.cache_hit).toBe(true);
    expect(second.data.budget.attempts).toBe(0);
    expect(providerState.calls.map((c) => c.provider)).toEqual(["serper"]);
  });
});
