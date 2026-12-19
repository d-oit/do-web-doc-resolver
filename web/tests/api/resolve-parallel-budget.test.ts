import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

type ProviderHandler = (query: string, signal?: AbortSignal) => Promise<string | null>;

const providerState = vi.hoisted(() => ({
  calls: [] as Array<{ provider: string; signal: AbortSignal | undefined }>,
  handlers: new Map<string, ProviderHandler>(),
}));

vi.mock("../../lib/resolvers/index", async () => {
  const { acceptableContent } = await import("../helpers/acceptable-content");

  function isUrl(input: string): boolean {
    return /^https?:\/\//i.test(input.trim());
  }

  function makeProvider(name: string) {
    return async function provider(
      query: string,
      _keys: unknown,
      _log: unknown,
      _maxChars?: number,
      signal?: AbortSignal
    ): Promise<string | null> {
      providerState.calls.push({ provider: name, signal });
      const handler = providerState.handlers.get(name);
      if (handler) return handler(query, signal);
      return acceptableContent(`${name} usable documentation content`, query);
    };
  }

  return {
    isUrl,
    queryProviders: {
      exa: makeProvider("exa"),
      serper: makeProvider("serper"),
      tavily: makeProvider("tavily"),
      exa_mcp: makeProvider("exa_mcp"),
      wikipedia: makeProvider("wikipedia"),
      duckduckgo: makeProvider("duckduckgo"),
      brave: makeProvider("brave"),
      mojeek: makeProvider("mojeek"),
      mistral_websearch: makeProvider("mistral_websearch"),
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

import { Logger } from "../../lib/log";
import { ResolutionBudget } from "../../lib/routing";
import { runProvidersSequential } from "../../lib/provider-runner";
import { POST } from "../../app/api/resolve/route";
import * as cache from "../../lib/cache";
import { createSessionToken, SESSION_COOKIE } from "../../lib/session";
import { acceptableContent } from "../helpers/acceptable-content";

interface ResolveBody {
  query: string;
  providers?: string[];
  profile?: string;
  deepResearch?: boolean;
  maxChars?: number;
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

async function resolve(body: ResolveBody) {
  const { token } = createSessionToken();
  const response = await POST(request(body, token));
  const data = await response.json();
  return { response, data };
}

describe("parallel provider budget reservations", () => {
  beforeEach(() => {
    cache.clear();
    providerState.calls.length = 0;
    providerState.handlers.clear();
    vi.stubEnv("EXA_API_KEY", "test-exa");
    vi.stubEnv("SERPER_API_KEY", "test-serper");
    vi.stubEnv("TAVILY_API_KEY", "test-tavily");
    vi.stubEnv("BRAVE_API_KEY", "");
    vi.stubEnv("MOJEEK_API_KEY", "");
    vi.stubEnv("FIRECRAWL_API_KEY", "");
    vi.stubEnv("MISTRAL_API_KEY", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it.each([
    ["fast", ["exa", "serper", "tavily", "wikipedia"], ["exa", "wikipedia"], 2, 1],
    ["balanced", ["exa", "serper", "tavily"], ["exa", "serper"], 2, 2],
    ["free", ["exa", "serper", "wikipedia"], ["wikipedia"], 1, 0],
  ])(
    "%s profile starts only the reserved slots",
    async (profile, providers, expectedCalls, attempts, paidAttempts) => {
      const { response, data } = await resolve({
        query: `reservation ${profile}`,
        providers,
        profile,
        deepResearch: true,
      });

      expect(response.status).toBe(200);
      expect(providerState.calls.map((c) => c.provider)).toEqual(expectedCalls);
      expect(data.budget.attempts).toBe(attempts);
      expect(data.budget.paidAttempts).toBe(paidAttempts);
      expect(data.provider).toBe(expectedCalls.join("+"));
    }
  );

  it("dispatches duplicate provider IDs once", async () => {
    const { response, data } = await resolve({
      query: "duplicate providers",
      providers: ["exa", "exa", "wikipedia", "wikipedia"],
      profile: "balanced",
      deepResearch: true,
    });

    expect(response.status).toBe(200);
    expect(providerState.calls.map((c) => c.provider)).toEqual(["exa", "wikipedia"]);
    expect(data.budget.attempts).toBe(2);
  });

  it("dispatches duplicate provider IDs once in sequential mode", async () => {
    const { response } = await resolve({
      query: "duplicate providers sequential",
      providers: ["wikipedia", "wikipedia"],
      profile: "balanced",
    });

    expect(response.status).toBe(200);
    expect(providerState.calls.map((c) => c.provider)).toEqual(["wikipedia"]);
  });

  it("counts a rejected dispatch once and keeps completed results", async () => {
    providerState.handlers.set("exa", async () => {
      throw new Error("provider rejected");
    });

    const { response, data } = await resolve({
      query: "rejected dispatch",
      providers: ["exa", "wikipedia"],
      profile: "balanced",
      deepResearch: true,
    });

    expect(response.status).toBe(200);
    expect(data.provider).toBe("wikipedia");
    expect(data.budget.attempts).toBe(2);
    expect(data.budget.paidAttempts).toBe(1);
    expect(data.markdown).toContain("wikipedia usable documentation content");
  });

  it("enforces the shared deadline and preserves partial results", async () => {
    const realSetTimeout = globalThis.setTimeout.bind(globalThis);
    vi.useFakeTimers();

    providerState.handlers.set("exa", () => new Promise<string | null>(() => undefined));
    providerState.handlers.set(
      "wikipedia",
      (query) =>
        new Promise<string | null>((resolve) => {
          setTimeout(
            () => resolve(acceptableContent("wikipedia completed before deadline", query)),
            1500
          );
        })
    );

    const pending = resolve({
      query: "parallel deadline",
      providers: ["exa", "wikipedia"],
      profile: "fast",
      deepResearch: true,
    });

    // Let real pre-dispatch work (cache digest, session) finish before moving
    // the fake clock, so the budget deadline timer starts only after dispatch.
    for (let i = 0; i < 100 && providerState.calls.length < 2; i++) {
      await vi.advanceTimersByTimeAsync(0);
      await new Promise((resolve) => realSetTimeout(resolve, 1));
    }
    expect(providerState.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1500);
    await vi.advanceTimersByTimeAsync(2500);
    const { response, data } = await pending;

    expect(response.status).toBe(200);
    expect(data.provider).toBe("wikipedia");
    expect(data.markdown).toContain("wikipedia completed before deadline");
    expect(data.budget.attempts).toBe(2);
    expect(data.budget.paidAttempts).toBe(1);
    expect(data.budget.elapsedMs).toBe(4000);
    expect(data.budget.stopReason).toBe("max_total_latency_ms");
    const exaCall = providerState.calls.find((c) => c.provider === "exa");
    expect(exaCall?.signal?.aborted).toBe(true);
  });

  it("does not start a provider after the deadline expires", async () => {
    vi.useFakeTimers();

    providerState.handlers.set("exa_mcp", () => new Promise<string | null>(() => undefined));
    const budget = new ResolutionBudget("fast");
    const log = new Logger("error");
    const pending = runProvidersSequential(
      "sequential deadline",
      {},
      ["exa_mcp", "wikipedia"],
      8000,
      budget,
      log
    );
    const assertion = expect(pending).rejects.toThrow(/No search results/);

    await vi.advanceTimersByTimeAsync(4000);
    await assertion;

    expect(providerState.calls.map((c) => c.provider)).toEqual(["exa_mcp"]);
    expect(budget.getState().attempts).toBe(1);
    expect(budget.getState().elapsedMs).toBe(4000);
    expect(budget.getState().stopReason).toBe("max_total_latency_ms");
    budget.dispose();
  });
  describe("provider normalization", () => {
    beforeEach(() => {
      vi.stubEnv("FIRECRAWL_API_KEY", "test-firecrawl");
    });

    it.each([false, true])(
      "drops URL-only Firecrawl and keeps Serper (deepResearch=%s)",
      async (deepResearch) => {
        const { response, data } = await resolve({
          query: "normalize url-only provider",
          providers: ["firecrawl", "serper"],
          profile: "fast",
          deepResearch,
        });

        expect(response.status).toBe(200);
        expect(providerState.calls.map((c) => c.provider)).toEqual(["serper"]);
        expect(data.budget.attempts).toBe(1);
        expect(data.budget.paidAttempts).toBe(1);
      }
    );

    it.each([false, true])(
      "keeps only Exa MCP for a Free exa_mcp+mistral selection (deepResearch=%s)",
      async (deepResearch) => {
        vi.stubEnv("MISTRAL_API_KEY", "test-mistral");
        const { response, data } = await resolve({
          query: "normalize free selection",
          providers: ["exa_mcp", "mistral"],
          profile: "free",
          deepResearch,
        });

        expect(response.status).toBe(200);
        expect(providerState.calls.map((c) => c.provider)).toEqual(["exa_mcp"]);
        expect(data.budget.paidAttempts).toBe(0);
      }
    );

    it.each([false, true])(
      "falls back to DuckDuckGo for a Free mistral+duckduckgo selection (deepResearch=%s)",
      async (deepResearch) => {
        vi.stubEnv("MISTRAL_API_KEY", "test-mistral");
        const { response, data } = await resolve({
          query: "normalize free fallback",
          providers: ["mistral", "duckduckgo"],
          profile: "free",
          deepResearch,
        });

        expect(response.status).toBe(200);
        expect(providerState.calls.map((c) => c.provider)).toEqual(["duckduckgo"]);
        expect(data.budget.paidAttempts).toBe(0);
      }
    );

    it.each([false, true])(
      "rejects a Firecrawl-only query selection without calling providers (deepResearch=%s)",
      async (deepResearch) => {
        const { response, data } = await resolve({
          query: "firecrawl only",
          providers: ["firecrawl"],
          profile: "balanced",
          deepResearch,
        });

        expect(response.status).toBe(400);
        expect(data.error).toBe("No eligible query providers selected");
        expect(providerState.calls).toHaveLength(0);
      }
    );

    it.each([false, true])(
      "rejects a paid-only Free selection before cache lookup (deepResearch=%s)",
      async (deepResearch) => {
        const { response, data } = await resolve({
          query: "paid only free",
          providers: ["exa", "tavily"],
          profile: "free",
          deepResearch,
        });

        expect(response.status).toBe(400);
        expect(data.error).toBe("No eligible query providers selected");
        expect(providerState.calls).toHaveLength(0);
      }
    );
  });
});
