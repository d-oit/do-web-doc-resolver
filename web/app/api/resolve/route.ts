import { NextRequest, NextResponse } from "next/server";
import { ResolutionBudget, planProviderOrder, detectJsHeavy, isPaidProvider } from "@/lib/routing";
import { CircuitBreakerRegistry } from "@/lib/circuit-breaker";
import { scoreContent, QualityScore } from "@/lib/quality";

import * as cache from "@/lib/cache";
import {
  buildCacheDescriptor,
  effectiveProviderOrder,
  hasCallerCredentials,
  shouldReadCache,
  shouldWriteCache,
  zeroBudgetState,
} from "@/lib/resolve-cache";
import type { CachedResolution } from "@/lib/resolve-cache";
import { save as saveRecord } from "@/lib/records";
import { Logger } from "@/lib/log";
import { searchViaExaMcpWithMistral } from "@/lib/resolvers/query";
import { isUrl, queryProviders, urlProviders, ProviderKeys } from "@/lib/resolvers/index";
import { validateResolveRequest, validateUrlForFetchAsync } from "@/lib/validation";
import { enforceRateLimit, getClientIdentifier } from "@/lib/rate-limit";
import { BodyTooLargeError, readJsonWithLimit } from "@/lib/body-limit";
import { applySessionCookie, resolveSession } from "@/lib/session";

// Allow up to 60 seconds for resolver operations
export const maxDuration = 60;

const DEFAULT_MAX_CHARS = parseInt(process.env.WEB_RESOLVER_MAX_CHARS || "8000");

function retryAfterSeconds(resetAt: number): string {
  return String(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000)));
}

// Singleton circuit breaker registry (survives across warm invocations)
const circuitBreakers = new CircuitBreakerRegistry();

// Query provider functions using Logger
async function runQueryProvider(
  provider: string,
  query: string,
  keys: ProviderKeys,
  log: Logger,
  maxChars: number
): Promise<string | null> {
  // Special case: exa_mcp_mistral combo not in shared map
  if (provider === "exa_mcp_mistral") {
    return searchViaExaMcpWithMistral(query, keys.MISTRAL_API_KEY || process.env.MISTRAL_API_KEY || "", log, maxChars);
  }
  // Validate provider against allowlist before dynamic dispatch
  const allowedProviders = ["exa_mcp", "exa", "serper", "tavily", "duckduckgo", "mistral_websearch"];
  if (!allowedProviders.includes(provider)) return null;
  const fn = queryProviders[provider];
  if (!fn) return null;
  // Merge process.env fallbacks into keys
  const mergedKeys: ProviderKeys = { ...keys };
  if (!mergedKeys.EXA_API_KEY && process.env.EXA_API_KEY) mergedKeys.EXA_API_KEY = process.env.EXA_API_KEY;
  if (!mergedKeys.SERPER_API_KEY && process.env.SERPER_API_KEY) mergedKeys.SERPER_API_KEY = process.env.SERPER_API_KEY;
  if (!mergedKeys.TAVILY_API_KEY && process.env.TAVILY_API_KEY) mergedKeys.TAVILY_API_KEY = process.env.TAVILY_API_KEY;
  if (!mergedKeys.FIRECRAWL_API_KEY && process.env.FIRECRAWL_API_KEY) mergedKeys.FIRECRAWL_API_KEY = process.env.FIRECRAWL_API_KEY;
  if (!mergedKeys.MISTRAL_API_KEY && process.env.MISTRAL_API_KEY) mergedKeys.MISTRAL_API_KEY = process.env.MISTRAL_API_KEY;
  return fn(query, mergedKeys, log, maxChars);
}

// URL provider functions using Logger
async function runUrlProvider(
  provider: string,
  url: string,
  keys: ProviderKeys,
  log: Logger,
  maxChars: number
): Promise<string | null> {
  // Validate provider against allowlist before dynamic dispatch
  const allowedProviders = ["llms_txt", "jina", "firecrawl", "direct_fetch", "mistral_browser"];
  if (!allowedProviders.includes(provider)) return null;
  const fn = urlProviders[provider];
  if (!fn) return null;
  // Merge process.env fallbacks into keys
  const mergedKeys: ProviderKeys = { ...keys };
  if (!mergedKeys.EXA_API_KEY && process.env.EXA_API_KEY) mergedKeys.EXA_API_KEY = process.env.EXA_API_KEY;
  if (!mergedKeys.SERPER_API_KEY && process.env.SERPER_API_KEY) mergedKeys.SERPER_API_KEY = process.env.SERPER_API_KEY;
  if (!mergedKeys.TAVILY_API_KEY && process.env.TAVILY_API_KEY) mergedKeys.TAVILY_API_KEY = process.env.TAVILY_API_KEY;
  if (!mergedKeys.FIRECRAWL_API_KEY && process.env.FIRECRAWL_API_KEY) mergedKeys.FIRECRAWL_API_KEY = process.env.FIRECRAWL_API_KEY;
  if (!mergedKeys.MISTRAL_API_KEY && process.env.MISTRAL_API_KEY) mergedKeys.MISTRAL_API_KEY = process.env.MISTRAL_API_KEY;
  return fn(url, mergedKeys, log, maxChars);
}

// Run providers sequentially with budget and circuit breaker
async function runProvidersSequential(
  query: string,
  keys: ProviderKeys,
  providerNames: string[],
  maxChars: number,
  budget: ResolutionBudget,
  log: Logger
): Promise<{ content: string; provider: string }> {
  for (const name of providerNames) {
    const paid = isPaidProvider(name);
    if (!budget.canTry(paid)) break;
    if (circuitBreakers.isOpen(name)) continue;

    const start = Date.now();
    try {
      const result = await runQueryProvider(name, query, keys, log, maxChars);
      const latency = Date.now() - start;
      budget.recordAttempt(paid, latency);
      if (result) {
        circuitBreakers.recordSuccess(name);
        return { content: result, provider: name };
      }
      circuitBreakers.recordFailure(name);
    } catch {
      budget.recordAttempt(paid, Date.now() - start);
      circuitBreakers.recordFailure(name);
    }
  }
  throw new Error("No search results found for query. Try adding API keys for better results.");
}

// Run multiple providers in parallel with budget and circuit breaker
async function runProvidersParallel(
  query: string,
  keys: ProviderKeys,
  providerNames: string[],
  maxChars: number,
  budget: ResolutionBudget,
  log: Logger
): Promise<{ content: string; provider: string }> {
  const eligible = providerNames.filter((name) => {
    if (!budget.canTry(isPaidProvider(name))) return false;
    if (circuitBreakers.isOpen(name)) return false;
    return true;
  });

  const results = await Promise.all(
    eligible.map(async (name) => {
      const start = Date.now();
      try {
        const result = await runQueryProvider(name, query, keys, log, maxChars);
        budget.recordAttempt(isPaidProvider(name), Date.now() - start);
        if (result) {
          circuitBreakers.recordSuccess(name);
          return { content: result, provider: name };
        }
        circuitBreakers.recordFailure(name);
        return null;
      } catch {
        budget.recordAttempt(isPaidProvider(name), Date.now() - start);
        circuitBreakers.recordFailure(name);
        return null;
      }
    })
  );

  const successful = results.filter((r): r is { content: string; provider: string } => r !== null);
  if (successful.length === 0) {
    throw new Error("No search results found for query. Try adding API keys for better results.");
  }
  const combined = successful
    .map((r) => `## Results from ${r.provider}\n\n${r.content}`)
    .join("\n\n---\n\n");
  return { content: combined, provider: successful.map((r) => r.provider).join("+") };
}

async function resolveUrl(
  url: string,
  keys: ProviderKeys,
  maxChars: number,
  budget: ResolutionBudget,
  log: Logger
): Promise<string> {
  const order = planProviderOrder({ isUrl: true, jsHeavy: detectJsHeavy(url) });

  for (const name of order) {
    const paid = isPaidProvider(name);
    if (!budget.canTry(paid)) break;
    if (circuitBreakers.isOpen(name)) continue;

    const start = Date.now();
    try {
      const result = await runUrlProvider(name, url, keys, log, maxChars);
      budget.recordAttempt(paid, Date.now() - start);
      if (result) {
        circuitBreakers.recordSuccess(name);
        return result;
      }
      circuitBreakers.recordFailure(name);
    } catch {
      budget.recordAttempt(paid, Date.now() - start);
      circuitBreakers.recordFailure(name);
    }
  }

  throw new Error("Failed to extract content from URL");
}

async function resolveQuery(
  query: string,
  keys: ProviderKeys,
  maxChars: number,
  budget: ResolutionBudget,
  log: Logger
): Promise<string> {
  const order = planProviderOrder({ isUrl: false, keys });
  const result = await runProvidersSequential(query, keys, order, maxChars, budget, log);
  return result.content;
}

export async function POST(request: NextRequest) {
  const log = new Logger();
  const session = resolveSession(request);
  try {
    let body: unknown;
    try {
      body = await readJsonWithLimit(request);
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        return NextResponse.json(
          { error: `Request body exceeds ${error.limit} bytes` },
          { status: 413 }
        );
      }
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    const validation = validateResolveRequest(body);
    if (!validation.success || !validation.data) {
      return NextResponse.json({ error: validation.error || "Invalid request" }, { status: 400 });
    }

    const data = validation.data;

    // Authoritative cost enforcement at the public route handler: the edge
    // proxy gate is a cheap pre-filter, not the security boundary. This uses
    // its own counter (resolve_route) plus a stricter budget for deep
    // research and a shared global provider ceiling.
    const identifier = getClientIdentifier(request);
    try {
      const clientLimit = await enforceRateLimit(
        identifier,
        data.deepResearch ? "resolve_deep" : "resolve_route"
      );
      if (!clientLimit.allowed) {
        return NextResponse.json(
          { error: "Rate limit exceeded. Try again later." },
          { status: 429, headers: { "Retry-After": retryAfterSeconds(clientLimit.resetAt) } }
        );
      }
      const globalLimit = await enforceRateLimit(identifier, "global_provider");
      if (!globalLimit.allowed) {
        return NextResponse.json(
          { error: "Provider capacity reached. Try again later." },
          { status: 429, headers: { "Retry-After": retryAfterSeconds(globalLimit.resetAt) } }
        );
      }
    } catch {
      return NextResponse.json(
        { error: "Rate limit backend unavailable" },
        { status: 503, headers: { "Retry-After": "30" } }
      );
    }

    const rawInput = (data.query || data.url || "").trim();
    if (!rawInput) {
      return NextResponse.json({ error: "No query or URL provided" }, { status: 400 });
    }

    const maxChars = data.maxChars || DEFAULT_MAX_CHARS;
    const profile = data.profile || "balanced";
    const skipCache = data.skipCache || false;
    const deepResearch = data.deepResearch || false;
    const providers = data.providers || [];

    const urlMode = isUrl(rawInput);
    const source = urlMode ? "url" : "query";

    // Extract optional user-provided API keys before the cache lookup: caller
    // credentials bypass the shared cache, and keys are never logged or keyed.
    const bodyRecord = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    const userKeys: ProviderKeys = {};
    if (typeof bodyRecord.serper_api_key === "string") userKeys.SERPER_API_KEY = bodyRecord.serper_api_key;
    if (typeof bodyRecord.tavily_api_key === "string") userKeys.TAVILY_API_KEY = bodyRecord.tavily_api_key;
    if (typeof bodyRecord.exa_api_key === "string") userKeys.EXA_API_KEY = bodyRecord.exa_api_key;
    if (typeof bodyRecord.firecrawl_api_key === "string") userKeys.FIRECRAWL_API_KEY = bodyRecord.firecrawl_api_key;
    if (typeof bodyRecord.mistral_api_key === "string") userKeys.MISTRAL_API_KEY = bodyRecord.mistral_api_key;
    const callerCredentials = hasCallerCredentials(userKeys);

    const { effectiveProviders, normalizedProviders } = effectiveProviderOrder({
      urlMode,
      input: rawInput,
      providers,
      keys: userKeys,
    });
    const cacheDescriptor = buildCacheDescriptor({
      sessionId: session.sessionId,
      input: rawInput,
      mode: source,
      providers: effectiveProviders,
      profile,
      deepResearch,
      maxChars,
    });

    // SSRF protection: validate URL before fetching
    if (urlMode) {
      const urlCheck = await validateUrlForFetchAsync(rawInput);
      if (!urlCheck.valid) {
        return NextResponse.json({ error: urlCheck.error || "URL not allowed" }, { status: 400 });
      }
    }

    // Session- and option-scoped cache lookup. skipCache skips the read but
    // still refreshes the stored entry after a fresh resolve.
    if (shouldReadCache(skipCache, callerCredentials)) {
      const cached = await cache.get(cacheDescriptor);
      if (cached) {
        const entry = cached as CachedResolution;
        const markdown = entry.markdown.slice(0, maxChars);
        const quality =
          markdown.length === entry.markdown.length
            ? entry.quality
            : scoreContent(markdown, undefined, urlMode ? undefined : rawInput);
        return applySessionCookie(
          NextResponse.json({
            markdown,
            provider: entry.provider,
            quality,
            budget: zeroBudgetState(),
            cache_hit: true,
          }),
          session
        );
      }
    }

    const budget = new ResolutionBudget(profile);

    let markdown: string;
    let provider: string;

    if (urlMode) {
      markdown = await resolveUrl(rawInput, userKeys, maxChars, budget, log);
      provider = "cascade";
    } else {
      if (normalizedProviders.length === 0) {
        markdown = await resolveQuery(rawInput, userKeys, maxChars, budget, log);
        provider = "cascade";
      } else if (deepResearch) {
        const res = await runProvidersParallel(rawInput, userKeys, normalizedProviders, maxChars, budget, log);
        markdown = res.content;
        provider = res.provider;
      } else {
        const res = await runProvidersSequential(rawInput, userKeys, normalizedProviders, maxChars, budget, log);
        markdown = res.content;
        provider = res.provider;
      }
    }

    // Apply the output limit before scoring, caching, returning, or persisting.
    // This keeps fresh responses and subsequent cache hits byte-for-byte equal.
    markdown = markdown.slice(0, maxChars);

    // Match the Python cascade: score against the query for query mode;
    // a plain URL resolve has no relevance context to score against.
    const quality: QualityScore = scoreContent(markdown, undefined, urlMode ? undefined : rawInput);
    const budgetState = budget.getState();

    const response = {
      markdown,
      provider,
      quality,
      budget: budgetState,
      cache_hit: false,
    };

    // Store provenance only (no execution counters) in the scoped cache.
    // Requests with caller-supplied keys never seed the shared cache.
    if (shouldWriteCache(callerCredentials)) {
      await cache.set(cacheDescriptor, { markdown, provider, quality });
    }

    // Auto-save as a record in the caller's session partition
    saveRecord(session.sessionId, {
      query: rawInput,
      url: urlMode ? rawInput : null,
      content: markdown,
      source: provider,
      score: quality.score,
    });

    return applySessionCookie(NextResponse.json(response), session);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Internal error";
    log.error("resolve failed", undefined, { error: message });
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
