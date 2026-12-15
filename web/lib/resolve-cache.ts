import type { CacheKeyDescriptor } from "./cache";
import type { QualityScore } from "./quality";
import { detectJsHeavy, planProviderOrder, type BudgetState } from "./routing";
import type { ProviderKeys } from "./resolvers/index";

/** Cached provenance: what produced the content, without request counters. */
export interface CachedResolution {
  markdown: string;
  provider: string;
  quality: QualityScore;
}

export interface ResolveCacheScope {
  sessionId: string;
  input: string;
  mode: "url" | "query";
  providers: string[];
  profile: string;
  deepResearch: boolean;
  maxChars: number;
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

export function effectiveProviderOrder(args: {
  urlMode: boolean;
  input: string;
  providers: string[];
  keys: ProviderKeys;
}): { effectiveProviders: string[]; normalizedProviders: string[] } {
  if (args.urlMode) {
    return {
      effectiveProviders: planProviderOrder({
        isUrl: true,
        jsHeavy: detectJsHeavy(args.input),
      }),
      normalizedProviders: [],
    };
  }
  const normalizedProviders = normalizeQueryProviders(args.providers, args.keys);
  const effectiveProviders =
    normalizedProviders.length > 0
      ? normalizedProviders
      : planProviderOrder({ isUrl: false, keys: args.keys });
  return { effectiveProviders, normalizedProviders };
}

/** Build the single versioned descriptor used for both cache reads and writes. */
export function buildCacheDescriptor(scope: ResolveCacheScope): CacheKeyDescriptor {
  return {
    sessionId: scope.sessionId,
    input: scope.input,
    mode: scope.mode,
    providers: [...scope.providers],
    profile: scope.profile,
    deepResearch: scope.deepResearch,
    maxChars: scope.maxChars,
  };
}

/** Caller-supplied credentials never share cache entries with default requests. */
export function hasCallerCredentials(keys: ProviderKeys): boolean {
  return Object.values(keys).some(
    (value) => typeof value === "string" && value.length > 0
  );
}

/** skipCache refreshes: it skips the read, but the fresh result is still stored. */
export function shouldReadCache(skipCache: boolean, callerCredentials: boolean): boolean {
  return !skipCache && !callerCredentials;
}

export function shouldWriteCache(callerCredentials: boolean): boolean {
  return !callerCredentials;
}

/** Counters for the current request; a cache hit ran no providers. */
export function zeroBudgetState(): BudgetState {
  return { attempts: 0, paidAttempts: 0, elapsedMs: 0, stopReason: null };
}
