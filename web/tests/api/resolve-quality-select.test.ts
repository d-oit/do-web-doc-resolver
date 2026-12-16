import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { acceptableContent } from "../helpers/acceptable-content";

type ProviderHandler = (input: string, maxChars?: number) => Promise<string | null>;

const providerState = vi.hoisted(() => ({
  calls: [] as Array<{ provider: string; maxChars: number | undefined }>,
  handlers: new Map<string, ProviderHandler>(),
}));

vi.mock("../../lib/resolvers/index", async () => {
  const { acceptableContent: buildContent } = await import("../helpers/acceptable-content");

  function isUrl(input: string): boolean {
    return /^https?:\/\//i.test(input.trim());
  }

  function makeProvider(name: string) {
    return async function provider(
      input: string,
      _keys: unknown,
      _log: unknown,
      maxChars?: number
    ): Promise<string | null> {
      providerState.calls.push({ provider: name, maxChars });
      const handler = providerState.handlers.get(name);
      if (handler) return handler(input, maxChars);
      return buildContent(name, input).slice(0, maxChars ?? 8000);
    };
  }

  return {
    isUrl,
    queryProviders: {
      exa_mcp: makeProvider("exa_mcp"),
      exa: makeProvider("exa"),
      serper: makeProvider("serper"),
      tavily: makeProvider("tavily"),
      wikipedia: makeProvider("wikipedia"),
      duckduckgo: makeProvider("duckduckgo"),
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
import { FALLBACK_NOTICE } from "../../lib/provider-select";
import { createSessionToken, SESSION_COOKIE } from "../../lib/session";

interface ResolveBody {
  query: string;
  providers?: string[];
  profile?: string;
  deepResearch?: boolean;
  maxChars?: number;
}

const QUERY = "quality selection test";

function request(body: ResolveBody, token: string): NextRequest {
  return new NextRequest("http://localhost/api/resolve", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: `${SESSION_COOKIE}=${token}`,
    },
    body: JSON.stringify(body),
  });
}

async function resolve(body: ResolveBody) {
  const { token } = createSessionToken();
  const response = await POST(request(body, token));
  const data = await response.json();
  return { response, data };
}

function callerProviders(): string[] {
  return providerState.calls.map((call) => call.provider);
}

describe("POST /api/resolve quality selection", () => {
  beforeEach(() => {
    cache.clear();
    providerState.calls.length = 0;
    providerState.handlers.clear();
    vi.stubEnv("EXA_API_KEY", "");
    vi.stubEnv("SERPER_API_KEY", "");
    vi.stubEnv("TAVILY_API_KEY", "");
    vi.stubEnv("BRAVE_API_KEY", "");
    vi.stubEnv("MOJEEK_API_KEY", "");
    vi.stubEnv("FIRECRAWL_API_KEY", "");
    vi.stubEnv("MISTRAL_API_KEY", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("scores candidates before stopping so an acceptable second provider wins", async () => {
    providerState.handlers.set("exa_mcp", async () =>
      acceptableContent("thin exa_mcp", QUERY).slice(0, 200)
    );
    providerState.handlers.set("duckduckgo", async (query, maxChars) =>
      acceptableContent("duckduckgo full", query).slice(0, maxChars ?? 8000)
    );
    providerState.handlers.set("wikipedia", async (query, maxChars) =>
      acceptableContent("wikipedia later", query).slice(0, maxChars ?? 8000)
    );

    const { response, data } = await resolve({
      query: QUERY,
      providers: ["exa_mcp", "duckduckgo", "wikipedia"],
      profile: "free",
    });

    expect(response.status).toBe(200);
    expect(callerProviders()).toEqual(["exa_mcp", "duckduckgo"]);
    expect(data.provider).toBe("duckduckgo");
    expect(data.fallback).toBe(false);
    expect(data.quality.acceptable).toBe(true);
    expect(data.markdown).toContain("duckduckgo full");
    expect(data.budget.attempts).toBe(2);
    expect(cache.size()).toBe(1);
  });

  it("returns a marked fallback when all sources are low quality and never caches it", async () => {
    providerState.handlers.set("exa_mcp", async () => "very thin");
    providerState.handlers.set("duckduckgo", async () => "also thin");
    providerState.handlers.set("wikipedia", async () => "thin last");

    const body: ResolveBody = {
      query: QUERY,
      providers: ["exa_mcp", "duckduckgo", "wikipedia"],
      profile: "free",
    };
    const first = await resolve(body);

    expect(first.response.status).toBe(200);
    expect(first.data.fallback).toBe(true);
    expect(first.data.markdown.startsWith(FALLBACK_NOTICE)).toBe(true);
    expect(first.data.markdown).toContain("very thin");
    expect(first.data.quality.acceptable).toBe(false);
    expect(cache.size()).toBe(0);

    const second = await resolve(body);
    expect(second.data.cache_hit).toBe(false);
    expect(second.data.fallback).toBe(true);
    expect(callerProviders()).toHaveLength(6);
  });

  it("uses an assessment sample so a short display limit does not trigger a retry", async () => {
    providerState.handlers.set("wikipedia", async (query, maxChars) =>
      acceptableContent("high quality source", query).slice(0, maxChars ?? 8000)
    );

    const { response, data } = await resolve({
      query: "short output test",
      providers: ["wikipedia", "duckduckgo"],
      profile: "free",
      maxChars: 100,
    });

    expect(response.status).toBe(200);
    expect(callerProviders()).toEqual(["wikipedia"]);
    expect(providerState.calls[0]?.maxChars).toBe(8000);
    expect(data.provider).toBe("wikipedia");
    expect(data.fallback).toBe(false);
    expect(data.quality.acceptable).toBe(true);
    expect(data.markdown).toHaveLength(100);
  });

  it("filters low-quality results from parallel deep research", async () => {
    providerState.handlers.set("exa_mcp", async () => "thin parallel result");
    providerState.handlers.set("duckduckgo", async (query, maxChars) =>
      acceptableContent("parallel good result", query).slice(0, maxChars ?? 8000)
    );

    const { response, data } = await resolve({
      query: "parallel quality filter",
      providers: ["exa_mcp", "duckduckgo"],
      profile: "free",
      deepResearch: true,
    });

    expect(response.status).toBe(200);
    expect(callerProviders()).toEqual(["exa_mcp", "duckduckgo"]);
    expect(data.provider).toBe("duckduckgo");
    expect(data.fallback).toBe(false);
    expect(data.quality.acceptable).toBe(true);
    expect(data.markdown).toContain("parallel good result");
    expect(data.markdown).not.toContain("thin parallel result");
  });

  it("returns a marked fallback when the budget is exhausted after rejected candidates", async () => {
    providerState.handlers.set("wikipedia", async () => "thin wikipedia");
    providerState.handlers.set("exa_mcp", async () => "thin exa_mcp");
    providerState.handlers.set("duckduckgo", async () => "thin duckduckgo");

    const { response, data } = await resolve({
      query: QUERY,
      providers: ["wikipedia", "exa_mcp", "duckduckgo"],
      profile: "fast",
    });

    expect(response.status).toBe(200);
    expect(callerProviders()).toEqual(["wikipedia", "exa_mcp"]);
    expect(data.fallback).toBe(true);
    expect(data.markdown.startsWith(FALLBACK_NOTICE)).toBe(true);
    expect(data.budget.attempts).toBe(2);
    expect(data.budget.stopReason).toBe("max_provider_attempts");
    expect(cache.size()).toBe(0);
  });

  it("continues past a transport failure to an acceptable provider", async () => {
    providerState.handlers.set("exa_mcp", async () => {
      throw new Error("provider transport failed");
    });
    providerState.handlers.set("duckduckgo", async (query, maxChars) =>
      acceptableContent("duckduckgo recovered", query).slice(0, maxChars ?? 8000)
    );

    const { response, data } = await resolve({
      query: QUERY,
      providers: ["exa_mcp", "duckduckgo"],
      profile: "free",
    });

    expect(response.status).toBe(200);
    expect(data.provider).toBe("duckduckgo");
    expect(data.fallback).toBe(false);
    expect(data.quality.acceptable).toBe(true);
    expect(data.markdown).toContain("duckduckgo recovered");
  });

  it("reports an explicit error when all providers fail at transport", async () => {
    providerState.handlers.set("exa_mcp", async () => null);
    providerState.handlers.set("duckduckgo", async () => null);

    const { response, data } = await resolve({
      query: QUERY,
      providers: ["exa_mcp", "duckduckgo"],
      profile: "free",
    });

    expect(response.status).toBe(500);
    expect(data.error).toContain("No search results found for query");
    expect(data.fallback).toBeUndefined();
    expect(cache.size()).toBe(0);
  });
});
