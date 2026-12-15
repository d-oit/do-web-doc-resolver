import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("../../lib/rate-limit", () => ({
  checkRateLimit: vi.fn(),
  getClientIdentifier: vi.fn(),
  enforceRateLimit: vi.fn(),
}));

vi.mock("../../lib/records", () => ({
  save: vi.fn(),
}));

vi.mock("../../lib/resolvers/index", () => ({
  isUrl: vi.fn(),
  queryProviders: {
    exa_mcp: vi.fn(),
    exa: vi.fn(),
    serper: vi.fn(),
    tavily: vi.fn(),
    duckduckgo: vi.fn(),
    mistral_websearch: vi.fn(),
  },
  urlProviders: {
    llms_txt: vi.fn(),
    jina: vi.fn(),
    firecrawl: vi.fn(),
    direct_fetch: vi.fn(),
    mistral_browser: vi.fn(),
  },
}));

import { POST } from "../../app/api/resolve/route";
import * as cache from "../../lib/cache";
import { scoreContent } from "../../lib/quality";
import { buildCacheDescriptor } from "../../lib/resolve-cache";
import { SESSION_COOKIE, createSessionToken } from "../../lib/session";
import { isUrl, queryProviders } from "../../lib/resolvers/index";
import * as rateLimit from "../../lib/rate-limit";
import { save as saveRecord } from "../../lib/records";

function postWith(
  sessionToken: string | undefined,
  body: Record<string, unknown>
): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (sessionToken) headers.cookie = `${SESSION_COOKIE}=${sessionToken}`;
  return new NextRequest("http://localhost/api/resolve", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

async function resolve(
  sessionToken: string,
  body: Record<string, unknown>
): Promise<{ status: number; body: Record<string, any> }> {
  const response = await POST(postWith(sessionToken, body));
  return { status: response.status, body: await response.json() };
}

const duckduckgo = vi.mocked(queryProviders.duckduckgo!);
const serper = vi.mocked(queryProviders.serper!);

describe("POST /api/resolve cache scope", () => {
  beforeEach(() => {
    cache.clear();
    vi.clearAllMocks();
    vi.mocked(isUrl).mockReturnValue(false);
    vi.mocked(rateLimit.getClientIdentifier).mockReturnValue("test-ip");
    vi.mocked(rateLimit.enforceRateLimit).mockResolvedValue({
      allowed: true,
      remaining: 10,
      resetAt: Date.now() + 60_000,
    });
    vi.stubEnv("EXA_API_KEY", "");
    vi.stubEnv("SERPER_API_KEY", "");
    vi.stubEnv("TAVILY_API_KEY", "");
    vi.stubEnv("FIRECRAWL_API_KEY", "");
    vi.stubEnv("MISTRAL_API_KEY", "");
    for (const fn of Object.values(queryProviders)) {
      vi.mocked(fn).mockResolvedValue(null);
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    cache.clear();
  });

  it("hits for the same session and equivalent options", async () => {
    const token = createSessionToken().token;
    duckduckgo.mockImplementation(async (_query, _keys, _log, maxChars) =>
      "a".repeat(maxChars ?? 0)
    );
    const body = {
      query: "scoped query",
      profile: "free",
      providers: ["duckduckgo"],
      maxChars: 1000,
    };

    const first = await resolve(token, body);
    expect(first.status).toBe(200);
    expect(first.body.cache_hit).toBe(false);
    expect(first.body.provider).toBe("duckduckgo");
    expect(first.body.budget.attempts).toBe(1);

    const second = await resolve(token, body);
    expect(second.body.cache_hit).toBe(true);
    expect(second.body.provider).toBe("duckduckgo");
    expect(duckduckgo).toHaveBeenCalledTimes(1);
  });

  it("misses for a different session with the same options", async () => {
    duckduckgo.mockResolvedValue("same-session content");
    const body = { query: "session scoped", profile: "free", providers: ["duckduckgo"] };
    const tokenA = createSessionToken().token;
    const tokenB = createSessionToken().token;

    expect((await resolve(tokenA, body)).body.cache_hit).toBe(false);
    const other = await resolve(tokenB, body);
    expect(other.body.cache_hit).toBe(false);
    expect(duckduckgo).toHaveBeenCalledTimes(2);
  });

  it("misses when maxChars changes", async () => {
    duckduckgo.mockImplementation(async (_query, _keys, _log, maxChars) =>
      "a".repeat(maxChars ?? 0)
    );
    const token = createSessionToken().token;
    const body = { query: "option maxChars", profile: "free", providers: ["duckduckgo"], maxChars: 1000 };

    expect((await resolve(token, body)).body.cache_hit).toBe(false);
    const changed = await resolve(token, { ...body, maxChars: 500 });
    expect(changed.body.cache_hit).toBe(false);
    expect(changed.body.markdown).toHaveLength(500);
    expect(duckduckgo).toHaveBeenCalledTimes(2);
  });

  it("misses when the profile changes", async () => {
    duckduckgo.mockResolvedValue("profile content");
    const token = createSessionToken().token;
    const body = { query: "option profile", profile: "free", providers: ["duckduckgo"] };

    expect((await resolve(token, body)).body.cache_hit).toBe(false);
    const changed = await resolve(token, { ...body, profile: "fast" });
    expect(changed.body.cache_hit).toBe(false);
    expect(duckduckgo).toHaveBeenCalledTimes(2);
  });

  it("misses when deepResearch changes", async () => {
    duckduckgo.mockResolvedValue("research content");
    const token = createSessionToken().token;
    const body = { query: "option deep", profile: "free", providers: ["duckduckgo"] };

    expect((await resolve(token, body)).body.cache_hit).toBe(false);
    const changed = await resolve(token, { ...body, deepResearch: true });
    expect(changed.body.cache_hit).toBe(false);
    expect(duckduckgo).toHaveBeenCalledTimes(2);
  });

  it("misses when the ordered provider list changes", async () => {
    duckduckgo.mockResolvedValue("duckduckgo content");
    serper.mockResolvedValue("serper content");
    const token = createSessionToken().token;
    const body = { query: "option providers", profile: "fast", maxChars: 1000 };

    const first = await resolve(token, { ...body, providers: ["duckduckgo", "serper"] });
    expect(first.body.cache_hit).toBe(false);
    expect(first.body.provider).toBe("duckduckgo");

    const reordered = await resolve(token, { ...body, providers: ["serper", "duckduckgo"] });
    expect(reordered.body.cache_hit).toBe(false);
    expect(reordered.body.provider).toBe("serper");
    expect(duckduckgo).toHaveBeenCalledTimes(1);
    expect(serper).toHaveBeenCalledTimes(1);
  });

  it("treats skipCache as an explicit refresh that still updates the entry", async () => {
    const token = createSessionToken().token;
    const body = { query: "refresh query", profile: "free", providers: ["duckduckgo"] };

    duckduckgo.mockResolvedValue("first content");
    expect((await resolve(token, body)).body.markdown).toBe("first content");

    duckduckgo.mockResolvedValue("refreshed content");
    const refreshed = await resolve(token, { ...body, skipCache: true });
    expect(refreshed.body.cache_hit).toBe(false);
    expect(refreshed.body.markdown).toBe("refreshed content");
    expect(duckduckgo).toHaveBeenCalledTimes(2);

    duckduckgo.mockResolvedValue("should not run");
    const hit = await resolve(token, body);
    expect(hit.body.cache_hit).toBe(true);
    expect(hit.body.markdown).toBe("refreshed content");
    expect(duckduckgo).toHaveBeenCalledTimes(2);
  });

  it("does not let a caller-supplied key seed a default request", async () => {
    const token = createSessionToken().token;
    serper.mockImplementation(async (_query, keys) =>
      keys.SERPER_API_KEY ? "caller result" : "default result"
    );
    const base = { query: "keyed first", profile: "fast", providers: ["serper"] };

    const caller = await resolve(token, { ...base, serper_api_key: "sk-caller-secret" });
    expect(caller.body.cache_hit).toBe(false);
    expect(caller.body.markdown).toBe("caller result");
    expect(serper.mock.calls[0]?.[1].SERPER_API_KEY).toBe("sk-caller-secret");

    const plain = await resolve(token, base);
    expect(plain.body.cache_hit).toBe(false);
    expect(plain.body.markdown).toBe("default result");
    expect(serper).toHaveBeenCalledTimes(2);
  });

  it("does not serve a default cache entry to a caller-key request", async () => {
    const token = createSessionToken().token;
    serper.mockImplementation(async (_query, keys) =>
      keys.SERPER_API_KEY ? "caller result" : "default result"
    );
    const base = { query: "default first", profile: "fast", providers: ["serper"] };

    const plain = await resolve(token, base);
    expect(plain.body.cache_hit).toBe(false);
    expect(plain.body.markdown).toBe("default result");

    const caller = await resolve(token, { ...base, serper_api_key: "sk-caller-secret" });
    expect(caller.body.cache_hit).toBe(false);
    expect(caller.body.markdown).toBe("caller result");
    expect(serper).toHaveBeenCalledTimes(2);

    const plainAgain = await resolve(token, base);
    expect(plainAgain.body.cache_hit).toBe(true);
    expect(plainAgain.body.markdown).toBe("default result");
    expect(serper).toHaveBeenCalledTimes(2);
  });

  it("reports zero new attempts, keeps the original source and respects the current limit on a hit", async () => {
    const token = createSessionToken().token;
    duckduckgo.mockImplementation(async (_query, _keys, _log, maxChars) =>
      "a".repeat(maxChars ?? 0)
    );
    const base = { query: "hit counters", profile: "free", providers: ["duckduckgo"], maxChars: 1000 };

    const first = await resolve(token, base);
    expect(first.body.cache_hit).toBe(false);
    expect(first.body.provider).toBe("duckduckgo");
    expect(first.body.budget.attempts).toBe(1);
    expect(first.body.markdown).toHaveLength(1000);

    const hit = await resolve(token, base);
    expect(hit.body.cache_hit).toBe(true);
    expect(hit.body.provider).toBe("duckduckgo");
    expect(hit.body.budget).toEqual({
      attempts: 0,
      paidAttempts: 0,
      elapsedMs: 0,
      stopReason: null,
    });
    expect(hit.body.markdown).toHaveLength(1000);
    expect(duckduckgo).toHaveBeenCalledTimes(1);

    const smaller = await resolve(token, { ...base, maxChars: 500 });
    expect(smaller.body.cache_hit).toBe(false);
    expect(smaller.body.markdown).toHaveLength(500);
    expect(duckduckgo).toHaveBeenCalledTimes(2);
  });

  it("truncates a cached body to the current output limit on a hit", async () => {
    const session = createSessionToken();
    const descriptor = buildCacheDescriptor({
      sessionId: session.sessionId,
      input: "seeded query",
      mode: "query",
      providers: ["duckduckgo"],
      profile: "free",
      deepResearch: false,
      maxChars: 500,
    });
    const markdown = "x".repeat(2000);
    await cache.set(descriptor, {
      markdown,
      provider: "seeded-provider",
      quality: scoreContent(markdown),
    });

    const hit = await resolve(session.token, {
      query: "seeded query",
      profile: "free",
      providers: ["duckduckgo"],
      maxChars: 500,
    });

    expect(hit.body.cache_hit).toBe(true);
    expect(hit.body.provider).toBe("seeded-provider");
    expect(hit.body.markdown).toHaveLength(500);
    expect(hit.body.budget.attempts).toBe(0);
    expect(duckduckgo).not.toHaveBeenCalled();
  });
  it("limits fresh output before scoring, caching and saving so cache hits match", async () => {
    const session = createSessionToken();
    const oversized = "bounded content " + "x".repeat(1200);
    const expectedMarkdown = oversized.slice(0, 500);
    duckduckgo.mockResolvedValue(oversized);
    const body = {
      query: "bounded content",
      profile: "free",
      providers: ["duckduckgo"],
      maxChars: 500,
    };

    const first = await resolve(session.token, body);
    expect(first.body.cache_hit).toBe(false);
    expect(first.body.markdown).toBe(expectedMarkdown);
    expect(first.body.quality).toEqual(scoreContent(expectedMarkdown, undefined, "bounded content"));
    expect(saveRecord).toHaveBeenLastCalledWith(
      session.sessionId,
      expect.objectContaining({ content: expectedMarkdown })
    );

    const hit = await resolve(session.token, body);
    expect(hit.body.cache_hit).toBe(true);
    expect(hit.body.markdown).toBe(expectedMarkdown);
    expect(hit.body.quality).toEqual(first.body.quality);
    expect(duckduckgo).toHaveBeenCalledTimes(1);
  });

});
