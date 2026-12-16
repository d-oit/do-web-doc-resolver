import { ResolutionBudget, isPaidProvider, hasProviderKey } from "@/lib/routing";
import { CircuitBreakerRegistry } from "@/lib/circuit-breaker";
import type { Logger } from "@/lib/log";
import { searchViaExaMcpWithMistral } from "@/lib/resolvers/query";
import { queryProviders, urlProviders, type ProviderKeys } from "@/lib/resolvers/index";

export interface CascadeObserver {
  onProviderStart?(provider: string, paid: boolean): void;
  onProviderResult?(provider: string, ok: boolean, latencyMs: number, paid: boolean): void;
  onContent?(provider: string, content: string): void;
}

export function withEnvKeys(keys: ProviderKeys): ProviderKeys {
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

export function extractUserKeys(body: unknown): ProviderKeys {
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

export function hasCallerSuppliedKeys(keys: ProviderKeys): boolean {
  return Object.values(keys).some((value) => typeof value === "string" && value.length > 0);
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
export async function runProvidersSequential(
  query: string,
  keys: ProviderKeys,
  providerNames: string[],
  maxChars: number,
  budget: ResolutionBudget,
  log: Logger,
  observer?: CascadeObserver
): Promise<{ content: string; provider: string }> {
  const mergedKeys = withEnvKeys(keys);
  for (const name of providerNames) {
    const paid = isPaidProvider(name);
    if (!budget.hasCapacity()) break;
    if (paid && !budget.canAffordPaid()) continue;
    if (!hasProviderKey(name, mergedKeys as Record<string, string | undefined>)) continue;
    if (circuitBreakers.isOpen(name)) continue;

    observer?.onProviderStart?.(name, paid);
    const start = performance.now();
    try {
      const result = await runQueryProvider(name, query, keys, log, maxChars);
      const latency = Math.round(performance.now() - start);
      budget.recordAttempt(paid, latency);
      if (result) {
        circuitBreakers.recordSuccess(name);
        observer?.onProviderResult?.(name, true, latency, paid);
        observer?.onContent?.(name, result);
        return { content: result, provider: name };
      }
      circuitBreakers.recordFailure(name);
      observer?.onProviderResult?.(name, false, latency, paid);
    } catch {
      const latency = Math.round(performance.now() - start);
      budget.recordAttempt(paid, latency);
      circuitBreakers.recordFailure(name);
      observer?.onProviderResult?.(name, false, latency, paid);
    }
  }
  throw new Error("No search results found for query. Try adding API keys for better results.");
}

// Run multiple providers in parallel with budget and circuit breaker
export async function runProvidersParallel(
  query: string,
  keys: ProviderKeys,
  providerNames: string[],
  maxChars: number,
  budget: ResolutionBudget,
  log: Logger,
  observer?: CascadeObserver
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
      const paid = isPaidProvider(name);
      observer?.onProviderStart?.(name, paid);
      const start = performance.now();
      try {
        const result = await runQueryProvider(name, query, keys, log, maxChars);
        const latency = Math.round(performance.now() - start);
        budget.recordAttempt(paid, latency);
        if (result) {
          circuitBreakers.recordSuccess(name);
          observer?.onProviderResult?.(name, true, latency, paid);
          observer?.onContent?.(name, result);
          return { content: result, provider: name };
        }
        circuitBreakers.recordFailure(name);
        observer?.onProviderResult?.(name, false, latency, paid);
        return null;
      } catch {
        const latency = Math.round(performance.now() - start);
        budget.recordAttempt(paid, latency);
        circuitBreakers.recordFailure(name);
        observer?.onProviderResult?.(name, false, latency, paid);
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

export async function resolveUrl(
  url: string,
  keys: ProviderKeys,
  maxChars: number,
  budget: ResolutionBudget,
  log: Logger,
  providerOrder: string[],
  observer?: CascadeObserver
): Promise<string> {
  const mergedKeys = withEnvKeys(keys);
  for (const name of providerOrder) {
    const paid = isPaidProvider(name);
    if (!budget.hasCapacity()) break;
    if (paid && !budget.canAffordPaid()) continue;
    if (!hasProviderKey(name, mergedKeys as Record<string, string | undefined>)) continue;
    if (circuitBreakers.isOpen(name)) continue;

    observer?.onProviderStart?.(name, paid);
    const start = performance.now();
    try {
      const result = await runUrlProvider(name, url, keys, log, maxChars);
      const latency = Math.round(performance.now() - start);
      budget.recordAttempt(paid, latency);
      if (result) {
        circuitBreakers.recordSuccess(name);
        observer?.onProviderResult?.(name, true, latency, paid);
        observer?.onContent?.(name, result);
        return result;
      }
      circuitBreakers.recordFailure(name);
      observer?.onProviderResult?.(name, false, latency, paid);
    } catch {
      const latency = Math.round(performance.now() - start);
      budget.recordAttempt(paid, latency);
      circuitBreakers.recordFailure(name);
      observer?.onProviderResult?.(name, false, latency, paid);
    }
  }

  throw new Error("Failed to extract content from URL");
}

export async function resolveQuery(
  query: string,
  keys: ProviderKeys,
  maxChars: number,
  budget: ResolutionBudget,
  log: Logger,
  providerOrder: string[],
  observer?: CascadeObserver
): Promise<string> {
  const result = await runProvidersSequential(query, keys, providerOrder, maxChars, budget, log, observer);
  return result.content;
}

export function normalizeQueryProviders(providerIds: string[], keys: ProviderKeys): string[] {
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
