import { NextRequest, NextResponse } from "next/server";
import { ResolutionBudget, planProviderOrder, detectJsHeavy, isPaidProvider, hasProviderKey } from "@/lib/routing";
import { CircuitBreakerRegistry } from "@/lib/circuit-breaker";
import { scoreContent, QualityScore } from "@/lib/quality";

import * as cache from "@/lib/cache";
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

interface CachedResolution {
  markdown: string;
  provider: string;
  quality: QualityScore;
}

function isCachedResolution(value: unknown): value is CachedResolution {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.markdown === "string" &&
    typeof record.provider === "string" &&
    !!record.quality &&
    typeof record.quality === "object"
  );
}

function withEnvKeys(keys: ProviderKeys): ProviderKeys {
  const merged: ProviderKeys = { ...keys };
  if (!merged.EXA_API_KEY && process.env.EXA_API_KEY) merged.EXA_API_KEY = process.env.EXA_API_KEY;
  if (!merged.SERPER_API_KEY && process.env.SERPER_API_KEY) merged.SERPER_API_KEY = process.env.SERPER_API_KEY;
  if (!merged.BRAVE_API_KEY && process.env.BRAVE_API_KEY) merged.BRAVE_API_KEY = process.env.BRAVE_API_KEY;
  if (!merged.MOJEEK_API_KEY && process.env.MOJEEK_API_KEY) merged.MOJEEK_API_KEY = process.env.MOJEEK_API_KEY;
  if (!merged.TAVILY_API_KEY && process.env.TAVILY_API_KEY) merged.TAVILY_API_KEY = process.env.TAVILY_API_KEY;
  if (!merged.FIRECRAWL_API_KEY && process.env.FIRECRAWL_API_KEY) merged.FIRECRAWL_API_KEY = process.env.FIRECRAWL_API_KEY;
  if (!merged.MISTRAL_API_KEY && process.env.MISTRAL_API_KEY) merged.MISTRAL_API_KEY = process.env.MISTRAL_API_KEY;
  return merged;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function extractUserKeys(body: unknown): ProviderKeys {
  const bodyRecord = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const keys: ProviderKeys = {};

  const serper = readString(bodyRecord.serper_api_key);
  if (serper) keys.SERPER_API_KEY = serper;
  const brave = readString(bodyRecord.brave_api_key);
  if (brave) keys.BRAVE_API_KEY = brave;
  const mojeek = readString(bodyRecord.mojeek_api_key);
  if (mojeek) keys.MOJEEK_API_KEY = mojeek;
  const tavily = readString(bodyRecord.tavily_api_key);
  if (tavily) keys.TAVILY_API_KEY = tavily;
  const exa = readString(bodyRecord.exa_api_key);
  if (exa) keys.EXA_API_KEY = exa;
  const firecrawl = readString(bodyRecord.firecrawl_api_key);
  if (firecrawl) keys.FIRECRAWL_API_KEY = firecrawl;
  const mistral = readString(bodyRecord.mistral_api_key);
  if (mistral) keys.MISTRAL_API_KEY = mistral;

  return keys;
}

function hasCallerSuppliedKeys(keys: ProviderKeys): boolean {
  return Object.values(keys).some((value) => typeof value === "string" && value.length > 0);
}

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
  const mergedKeys = withEnvKeys(keys);

  // Special case: exa_mcp_mistral combo not in shared map
  if (provider === "exa_mcp_mistral") {
    return searchViaExaMcpWithMistral(query, mergedKeys.MISTRAL_API_KEY || "", log, maxChars);
  }
  // Validate provider against allowlist before dynamic dispatch
  const allowedProviders = ["exa_mcp", "exa", "serper", "brave", "mojeek", "wikipedia", "tavily", "duckduckgo", "mistral_websearch"];
  if (!allowedProviders.includes(provider)) return null;
  const fn = queryProviders[provider];
  if (!fn) return null;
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
  return fn(url, withEnvKeys(keys), log, maxChars);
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
  const mergedKeys = withEnvKeys(keys);
  for (const name of providerNames) {
    const paid = isPaidProvider(name);
    if (!budget.hasCapacity()) break;
    if (paid && !budget.canAffordPaid()) continue;
    if (!hasProviderKey(name, mergedKeys as Record<string, string | undefined>)) continue;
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
  const mergedKeys = withEnvKeys(keys);
  if (!budget.hasCapacity()) {
    throw new Error("No search results found for query. Try adding API keys for better results.");
  }
  const eligible = providerNames.filter((name) => {
    const paid = isPaidProvider(name);
    if (paid && !budget.canAffordPaid()) return false;
    if (!hasProviderKey(name, mergedKeys as Record<string, string | undefined>)) return false;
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
  log: Logger,
  providerOrder: string[]
): Promise<string> {
  const mergedKeys = withEnvKeys(keys);
  for (const name of providerOrder) {
    const paid = isPaidProvider(name);
    if (!budget.hasCapacity()) break;
    if (paid && !budget.canAffordPaid()) continue;
    if (!hasProviderKey(name, mergedKeys as Record<string, string | undefined>)) continue;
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
  log: Logger,
  providerOrder: string[]
): Promise<string> {
  const result = await runProvidersSequential(query, keys, providerOrder, maxChars, budget, log);
  return result.content;
}

function normalizeQueryProviders(providerIds: string[], keys: ProviderKeys): string[] {
  const normalized = providerIds.map((id) => (id === "mistral" ? "mistral_websearch" : id));
  const hasMistral = !!(keys.MISTRAL_API_KEY || process.env.MISTRAL_API_KEY);
  if (hasMistral && normalized.includes("exa_mcp") && normalized.includes("mistral_websearch")) {
    return normalized
      .filter((id) => id !== "mistral_websearch")
      .map((id) => (id === "exa_mcp" ? "exa_mcp_mistral" : id));
  }
  if (!hasMistral) return normalized;
  if (normalized.includes("mistral_websearch")) {
    return normalized.filter((id) => id !== "duckduckgo");
  }
  return normalized;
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

    // SSRF protection: validate URL before fetching
    if (urlMode) {
      const urlCheck = await validateUrlForFetchAsync(rawInput);
      if (!urlCheck.valid) {
        return NextResponse.json({ error: urlCheck.error || "URL not allowed" }, { status: 400 });
      }
    }

    // Extract caller keys before the cache lookup: a request that carries
    // credentials must never read or write the shared cache. The keys are
    // never part of the descriptor, so they cannot leak into keys or logs.
    const userKeys = extractUserKeys(body);
    const effectiveKeys = withEnvKeys(userKeys);
    const callerSuppliedKeys = hasCallerSuppliedKeys(userKeys);

    // Resolve the effective provider order once. The cache descriptor and the
    // execution path must use the same order, or a hit could return content
    // from a provider the caller did not request.
    const normalizedProviders = urlMode ? [] : normalizeQueryProviders(providers, effectiveKeys);
    const providerOrder = urlMode
      ? planProviderOrder({ isUrl: true, jsHeavy: detectJsHeavy(rawInput) })
      : normalizedProviders.length > 0
        ? normalizedProviders
        : planProviderOrder({ isUrl: false, keys: effectiveKeys });

    const descriptor = cache.createResolutionDescriptor({
      sessionId: session.sessionId,
      input: rawInput,
      mode: source,
      providers: providerOrder,
      profile,
      deepResearch,
      maxChars,
    });

    // The budget belongs to this request, not to the cached result. A hit
    // therefore reports zero new attempts instead of replaying the original
    // execution counters.
    const budget = new ResolutionBudget(profile);

    // skipCache means "refresh": bypass the read, still write the fresh
    // result. Caller-supplied credentials bypass both directions because no
    // explicit isolation option exists.
    const cacheReadEnabled = !callerSuppliedKeys && !skipCache;
    const cacheWriteEnabled = !callerSuppliedKeys;

    if (cacheReadEnabled) {
      const cached = await cache.get(descriptor);
      if (isCachedResolution(cached)) {
        const markdown = cached.markdown.slice(0, maxChars);
        return applySessionCookie(
          NextResponse.json({
            markdown,
            provider: cached.provider,
            quality: cached.quality,
            budget: budget.getState(),
            cache_hit: true,
          }),
          session
        );
      }
    }

    let markdown: string;
    let provider: string;

    if (urlMode) {
      markdown = await resolveUrl(rawInput, effectiveKeys, maxChars, budget, log, providerOrder);
      provider = "cascade";
    } else if (normalizedProviders.length === 0) {
      markdown = await resolveQuery(rawInput, effectiveKeys, maxChars, budget, log, providerOrder);
      provider = "cascade";
    } else if (deepResearch) {
      const res = await runProvidersParallel(rawInput, effectiveKeys, providerOrder, maxChars, budget, log);
      markdown = res.content;
      provider = res.provider;
    } else {
      const res = await runProvidersSequential(rawInput, effectiveKeys, providerOrder, maxChars, budget, log);
      markdown = res.content;
      provider = res.provider;
    }

    // Enforce the requested output limit for every mode, including parallel
    // fan-out where each provider already truncated but the combined result
    // can exceed the limit.
    const finalMarkdown = markdown.slice(0, maxChars);

    // Match the Python cascade: score against the query for query mode;
    // a plain URL resolve has no relevance context to score against.
    const quality: QualityScore = scoreContent(finalMarkdown, undefined, urlMode ? undefined : rawInput);
    const budgetState = budget.getState();

    const response = {
      markdown: finalMarkdown,
      provider,
      quality,
      budget: budgetState,
      cache_hit: false,
    };

    // Store provenance only. Budget counters describe this execution, not the
    // cached result, so they must not be replayed on a later hit.
    if (cacheWriteEnabled) {
      await cache.set(descriptor, { markdown: finalMarkdown, provider, quality });
    }

    // Auto-save as a record in the caller's session partition
    saveRecord(session.sessionId, {
      query: rawInput,
      url: urlMode ? rawInput : null,
      content: finalMarkdown,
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
