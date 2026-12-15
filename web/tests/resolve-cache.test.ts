import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildCacheDescriptor,
  effectiveProviderOrder,
  hasCallerCredentials,
  shouldReadCache,
  shouldWriteCache,
  zeroBudgetState,
} from "../lib/resolve-cache";

describe("resolve cache scope", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("builds a descriptor from scope fields only", () => {
    vi.stubEnv("MISTRAL_API_KEY", "");
    const scope = {
      sessionId: "session-a",
      input: "query text",
      mode: "query" as const,
      providers: ["duckduckgo"],
      profile: "balanced",
      deepResearch: false,
      maxChars: 8000,
    };
    const withExtra = { ...scope, serper_api_key: "sk-secret-value" };

    const descriptor = buildCacheDescriptor(withExtra);

    expect(descriptor).toEqual({
      sessionId: "session-a",
      input: "query text",
      mode: "query",
      providers: ["duckduckgo"],
      profile: "balanced",
      deepResearch: false,
      maxChars: 8000,
    });
    expect(descriptor).not.toHaveProperty("serper_api_key");
    expect(JSON.stringify(descriptor)).not.toContain("sk-secret-value");
  });

  it("computes the effective provider order before lookup", () => {
    vi.stubEnv("MISTRAL_API_KEY", "");

    expect(
      effectiveProviderOrder({
        urlMode: false,
        input: "query",
        providers: [],
        keys: {},
      }).effectiveProviders
    ).toEqual(["exa_mcp", "exa", "tavily", "serper", "mistral_websearch", "duckduckgo"]);

    expect(
      effectiveProviderOrder({
        urlMode: false,
        input: "query",
        providers: ["duckduckgo", "serper"],
        keys: {},
      })
    ).toEqual({
      effectiveProviders: ["duckduckgo", "serper"],
      normalizedProviders: ["duckduckgo", "serper"],
    });

    expect(
      effectiveProviderOrder({
        urlMode: false,
        input: "query",
        providers: ["exa_mcp", "mistral"],
        keys: { MISTRAL_API_KEY: "caller-secret" },
      }).effectiveProviders
    ).toEqual(["exa_mcp_mistral"]);

    expect(
      effectiveProviderOrder({
        urlMode: true,
        input: "https://example.com/page",
        providers: [],
        keys: {},
      })
    ).toEqual({
      effectiveProviders: ["jina", "firecrawl", "direct_fetch", "mistral_browser"],
      normalizedProviders: [],
    });
  });

  it("skips cache reads for caller credentials and skipCache, but only credentials skip writes", () => {
    expect(hasCallerCredentials({})).toBe(false);
    expect(hasCallerCredentials({ SERPER_API_KEY: "" })).toBe(false);
    expect(hasCallerCredentials({ SERPER_API_KEY: "sk-caller" })).toBe(true);

    expect(shouldReadCache(false, false)).toBe(true);
    expect(shouldReadCache(true, false)).toBe(false);
    expect(shouldReadCache(false, true)).toBe(false);
    expect(shouldReadCache(true, true)).toBe(false);

    expect(shouldWriteCache(false)).toBe(true);
    expect(shouldWriteCache(true)).toBe(false);
  });

  it("returns fresh zero counters for a cache hit", () => {
    const first = zeroBudgetState();
    const second = zeroBudgetState();

    expect(first).toEqual({ attempts: 0, paidAttempts: 0, elapsedMs: 0, stopReason: null });
    expect(first).not.toBe(second);
  });
});
