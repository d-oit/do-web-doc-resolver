import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const providerCalls = vi.hoisted(() => ({
  calls: [] as string[],
  queryContent: new Map<string, string | null>(),
  urlContent: new Map<string, string | null>(),
}));

vi.mock("../../lib/resolvers/index", async () => {
  const { acceptableContent } = await import("../helpers/acceptable-content");

  function isUrl(input: string): boolean {
    return /^https?:\/\//i.test(input.trim());
  }

  async function trackQuery(name: string, query: string): Promise<string | null> {
    providerCalls.calls.push(name);
    if (providerCalls.queryContent.has(name)) {
      return providerCalls.queryContent.get(name) ?? null;
    }
    return acceptableContent(`${name} result`, query);
  }

  async function trackUrl(name: string, url: string): Promise<string | null> {
    providerCalls.calls.push(name);
    if (providerCalls.urlContent.has(name)) {
      return providerCalls.urlContent.get(name) ?? null;
    }
    return acceptableContent(`${name} result`, url);
  }

  return {
    isUrl,
    queryProviders: {
      exa_mcp: (q: string) => trackQuery("exa_mcp", q),
      exa: (q: string) => trackQuery("exa", q),
      tavily: (q: string) => trackQuery("tavily", q),
      serper: (q: string) => trackQuery("serper", q),
      mistral_websearch: (q: string) => trackQuery("mistral_websearch", q),
      duckduckgo: (q: string) => trackQuery("duckduckgo", q),
    },
    urlProviders: {
      firecrawl: (u: string) => trackUrl("firecrawl", u),
      mistral_browser: (u: string) => trackUrl("mistral_browser", u),
      jina: (u: string) => trackUrl("jina", u),
      direct_fetch: (u: string) => trackUrl("direct_fetch", u),
    },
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
import { ResolutionBudget } from "../../lib/routing";
import { acceptableContent } from "../helpers/acceptable-content";

function request(body: unknown, token?: string): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.cookie = `${SESSION_COOKIE}=${token}`;
  return new NextRequest("http://localhost/api/resolve", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("free cascade skips ineligible providers", () => {
  beforeEach(() => {
    cache.clear();
    providerCalls.calls.length = 0;
    providerCalls.queryContent.clear();
    providerCalls.urlContent.clear();
    vi.stubEnv("EXA_API_KEY", "");
    vi.stubEnv("SERPER_API_KEY", "");
    vi.stubEnv("TAVILY_API_KEY", "");
    vi.stubEnv("FIRECRAWL_API_KEY", "");
    vi.stubEnv("MISTRAL_API_KEY", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("free JS-heavy URL skips paid providers and reaches jina", async () => {
    const { token } = createSessionToken();
    providerCalls.urlContent.set(
      "jina",
      acceptableContent("jina extracted content that is long enough to pass")
    );
    const response = await POST(
      request({ url: "https://notion.so/test-page-123", profile: "free" }, token)
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.markdown).toContain("jina extracted");
    expect(providerCalls.calls).toContain("jina");
    expect(providerCalls.calls).not.toContain("firecrawl");
    expect(providerCalls.calls).not.toContain("mistral_browser");
    expect(data.budget.attempts).toBe(1);
    expect(data.budget.paidAttempts).toBe(0);
  });

  it("free JS-heavy URL falls through to direct_fetch when jina is thin", async () => {
    const { token } = createSessionToken();
    providerCalls.urlContent.set("jina", null);
    providerCalls.urlContent.set(
      "direct_fetch",
      acceptableContent("direct fetch content that is long enough")
    );
    const response = await POST(
      request({ url: "https://notion.so/test-page-123", profile: "free" }, token)
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.markdown).toContain("direct fetch");
    expect(providerCalls.calls).toEqual(["jina", "direct_fetch"]);
    expect(data.budget.attempts).toBe(2);
    expect(data.budget.paidAttempts).toBe(0);
  });

  it("free query with exa_mcp failure reaches duckduckgo past disallowed mistral", async () => {
    vi.stubEnv("MISTRAL_API_KEY", "test-mistral-key");
    const { token } = createSessionToken();
    providerCalls.queryContent.set("exa_mcp", null);
    providerCalls.queryContent.set(
      "duckduckgo",
      acceptableContent("duckduckgo results that are long enough", "free cascade test")
    );
    const response = await POST(request({ query: "free cascade test", profile: "free" }, token));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.markdown).toContain("duckduckgo");
    expect(providerCalls.calls).toContain("exa_mcp");
    expect(providerCalls.calls).toContain("duckduckgo");
    expect(providerCalls.calls).not.toContain("mistral_websearch");
    expect(providerCalls.calls).not.toContain("exa");
    expect(providerCalls.calls).not.toContain("tavily");
    expect(providerCalls.calls).not.toContain("serper");
    expect(data.budget.paidAttempts).toBe(0);
  });

  it("exhausted global budget stops dispatch but paid denial permits free", async () => {
    const budget = new ResolutionBudget("free");
    expect(budget.hasCapacity()).toBe(true);
    expect(budget.canAffordPaid()).toBe(false);

    // Paid-only denial must not exhaust capacity for a later free candidate.
    expect(budget.hasCapacity()).toBe(true);

    budget.recordAttempt(false, 10);
    budget.recordAttempt(false, 10);
    budget.recordAttempt(false, 10);
    expect(budget.hasCapacity()).toBe(false);
    expect(budget.getState().stopReason).toBe("max_provider_attempts");
  });
});
