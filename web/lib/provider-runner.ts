// biome-ignore-all lint/correctness/useQwikValidLexicalScope: Provider callbacks are not Qwik $() scopes.
import { Logger } from "@/lib/log";
import { CircuitBreakerRegistry } from "@/lib/circuit-breaker";
import { ResolutionBudget, hasProviderKey, isPaidProvider } from "@/lib/routing";
import { queryProviders, urlProviders, ProviderFn, ProviderKeys } from "@/lib/resolvers/index";
import { searchViaExaMcpWithMistral } from "@/lib/resolvers/query";
import { truncateChars } from "@/lib/text-limit";
import {
  ensureUrlSource,
  normalizeProviderOutput,
  sanitizeSourceLinks,
  type ProviderOutput,
} from "@/lib/results";
import {
  assessmentLimit,
  createCandidate,
  fallbackCandidate,
  pickBetterRejected,
  type ProviderCandidate,
} from "@/lib/provider-select";

function nowMs(): number {
  return new Date().getTime();
}

const NO_QUERY_RESULTS = "No search results found for query. Try adding API keys for better results.";
const NO_URL_CONTENT = "Failed to extract content from URL";

export interface CascadeObserver {
  onProviderStart?(provider: string, paid: boolean): void;
  onProviderResult?(provider: string, ok: boolean, latencyMs: number, paid: boolean): void;
  onContent?(provider: string, content: string): void;
}

function queryProviderFn(provider: string): ProviderFn | null {
  const {
    scrim_search,
    exa_mcp,
    exa,
    serper,
    brave,
    mojeek,
    wikipedia,
    tavily,
    duckduckgo,
    mistral_websearch,
  } = queryProviders;
  switch (provider) {
    case "scrim_search":
      return scrim_search ?? null;
    case "exa_mcp":
      return exa_mcp ?? null;
    case "exa":
      return exa ?? null;
    case "serper":
      return serper ?? null;
    case "brave":
      return brave ?? null;
    case "mojeek":
      return mojeek ?? null;
    case "wikipedia":
      return wikipedia ?? null;
    case "tavily":
      return tavily ?? null;
    case "duckduckgo":
      return duckduckgo ?? null;
    case "mistral_websearch":
      return mistral_websearch ?? null;
    default:
      return null;
  }
}

function urlProviderFn(provider: string): ProviderFn | null {
  const { scrim, llms_txt, jina, firecrawl, direct_fetch, mistral_browser } = urlProviders;
  switch (provider) {
    case "scrim":
      return scrim ?? null;
    case "llms_txt":
      return llms_txt ?? null;
    case "jina":
      return jina ?? null;
    case "firecrawl":
      return firecrawl ?? null;
    case "direct_fetch":
      return direct_fetch ?? null;
    case "mistral_browser":
      return mistral_browser ?? null;
    default:
      return null;
  }
}

// Singleton circuit breaker registry (survives across warm invocations)
const circuitBreakers = new CircuitBreakerRegistry();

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

function withDeadline<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | null> {
  if (signal.aborted) return Promise.resolve(null);
  return new Promise<T | null>((resolve, reject) => {
    const onAbort = () => resolve(null);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

async function runQueryProvider(
  provider: string,
  query: string,
  keys: ProviderKeys,
  log: Logger,
  maxChars: number,
  signal?: AbortSignal
): Promise<ProviderOutput | null> {
  const mergedKeys = withEnvKeys(keys);

  // Special case: exa_mcp_mistral combo not in shared map
  if (provider === "exa_mcp_mistral") {
    const combined = await searchViaExaMcpWithMistral(
      query,
      mergedKeys.MISTRAL_API_KEY || "",
      log,
      maxChars,
      signal
    );
    return normalizeProviderOutput(combined, provider);
  }
  const fn = queryProviderFn(provider);
  if (!fn) return null;
  const output = await fn(query, mergedKeys, log, maxChars, signal);
  return normalizeProviderOutput(output, provider);
}

async function runUrlProvider(
  provider: string,
  url: string,
  keys: ProviderKeys,
  log: Logger,
  maxChars: number,
  signal?: AbortSignal
): Promise<ProviderOutput | null> {
  const fn = urlProviderFn(provider);
  if (!fn) return null;
  const output = await fn(url, withEnvKeys(keys), log, maxChars, signal);
  return normalizeProviderOutput(output, provider);
}

function budgetStopped(budget: ResolutionBudget): boolean {
  return budget.getState().stopReason !== null;
}

const SECTION_SEPARATOR = "\n\n---\n\n";

function sectionHeading(provider: string): string {
  return `## Results from ${provider}\n\n`;
}

// Share the output limit across all useful providers. Headings and separators
// count toward the limit, and every included heading keeps at least one
// character of content so no heading is left dangling.
function combineProviderResults(
  successful: Array<{ content: string; provider: string }>,
  maxChars: number
): string {
  const headings = successful.map((r) => sectionHeading(r.provider));
  const sectionCount = successful.length;
  let included = sectionCount;
  while (included > 1) {
    const overhead =
      headings.slice(0, included).reduce((sum, h) => sum + h.length, 0) +
      SECTION_SEPARATOR.length * (included - 1);
    if (maxChars - overhead >= included) break;
    included--;
  }

  const overhead =
    headings.slice(0, included).reduce((sum, h) => sum + h.length, 0) +
    SECTION_SEPARATOR.length * (included - 1);
  const remaining = maxChars - overhead;
  if (remaining < included) {
    return truncateChars(successful.map((r) => r.content).join(SECTION_SEPARATOR), maxChars);
  }

  const share = Math.floor(remaining / included);
  const extra = remaining % included;
  const sections = successful.slice(0, included).map((r, index) => {
    const allowance = share + (index < extra ? 1 : 0);
    return headings[index] + truncateChars(r.content, allowance);
  });
  return truncateChars(sections.join(SECTION_SEPARATOR), maxChars);
}

// Run providers sequentially with budget, shared deadline and circuit breaker
export async function runProvidersSequential(
  query: string,
  keys: ProviderKeys,
  providerNames: string[],
  maxChars: number,
  budget: ResolutionBudget,
  log: Logger,
  observer?: CascadeObserver
): Promise<ProviderCandidate> {
  const mergedKeys = withEnvKeys(keys);
  const seen = new Set<string>();
  const providerMaxChars = assessmentLimit(maxChars);
  let bestRejected: ProviderCandidate | null = null;
  for (const name of providerNames) {
    if (seen.has(name)) continue;
    seen.add(name);
    if (!hasProviderKey(name, mergedKeys as Record<string, string | undefined>)) continue;
    if (circuitBreakers.isOpen(name)) continue;
    const paid = isPaidProvider(name);
    if (!budget.reserve(paid)) {
      if (budgetStopped(budget)) break;
      continue;
    }

    const signal = budget.getSignal();
    const start = nowMs();
    observer?.onProviderStart?.(name, paid);
    try {
      const result = await withDeadline(
        runQueryProvider(name, query, keys, log, providerMaxChars, signal),
        signal
      );
      const latency = nowMs() - start;
      budget.complete(latency);
      if (result) {
        circuitBreakers.recordSuccess(name);
        observer?.onProviderResult?.(name, true, latency, paid);
        const candidate = createCandidate(result.markdown, name, query, result.sources);
        if (candidate.quality.acceptable) {
          observer?.onContent?.(name, result.markdown);
          return candidate;
        }
        bestRejected = pickBetterRejected(bestRejected, candidate);
      } else {
        circuitBreakers.recordFailure(name);
        observer?.onProviderResult?.(name, false, latency, paid);
      }
    } catch {
      const latency = nowMs() - start;
      budget.complete(latency);
      circuitBreakers.recordFailure(name);
      observer?.onProviderResult?.(name, false, latency, paid);
    }
  }
  if (bestRejected) return fallbackCandidate(bestRejected);
  throw new Error(NO_QUERY_RESULTS);
}

// Reserve all parallel slots before dispatch, then run them under one deadline
export async function runProvidersParallel(
  query: string,
  keys: ProviderKeys,
  providerNames: string[],
  maxChars: number,
  budget: ResolutionBudget,
  log: Logger,
  observer?: CascadeObserver
): Promise<ProviderCandidate> {
  const mergedKeys = withEnvKeys(keys);
  const seen = new Set<string>();
  const reserved: string[] = [];
  for (const name of providerNames) {
    if (seen.has(name)) continue;
    seen.add(name);
    if (!hasProviderKey(name, mergedKeys as Record<string, string | undefined>)) continue;
    if (circuitBreakers.isOpen(name)) continue;
    if (budget.reserve(isPaidProvider(name))) {
      reserved.push(name);
    } else if (budgetStopped(budget)) {
      break;
    }
  }

  if (reserved.length === 0) {
    throw new Error(NO_QUERY_RESULTS);
  }

  const signal = budget.getSignal();
  const providerMaxChars = assessmentLimit(maxChars);
  const results = await Promise.all(
    reserved.map(async (name) => {
      const paid = isPaidProvider(name);
      const start = nowMs();
      observer?.onProviderStart?.(name, paid);
      try {
        const result = await withDeadline(
          runQueryProvider(name, query, keys, log, providerMaxChars, signal),
          signal
        );
        const latency = nowMs() - start;
        budget.complete(latency);
        if (result) {
          circuitBreakers.recordSuccess(name);
          observer?.onProviderResult?.(name, true, latency, paid);
          const candidate = createCandidate(result.markdown, name, query, result.sources);
          if (candidate.quality.acceptable) {
            observer?.onContent?.(name, result.markdown);
          }
          return candidate;
        }
        circuitBreakers.recordFailure(name);
        observer?.onProviderResult?.(name, false, latency, paid);
        return null;
      } catch {
        const latency = nowMs() - start;
        budget.complete(latency);
        circuitBreakers.recordFailure(name);
        observer?.onProviderResult?.(name, false, latency, paid);
        return null;
      }
    })
  );

  const candidates = results.filter((r): r is ProviderCandidate => r !== null);
  const acceptable = candidates.filter((candidate) => candidate.quality.acceptable);
  if (acceptable.length === 0) {
    if (candidates.length === 0) throw new Error(NO_QUERY_RESULTS);
    return fallbackCandidate(
      candidates.reduce((best, candidate) => pickBetterRejected(best, candidate))
    );
  }
  const providerName = acceptable.map((r) => r.provider).join("+");
  const combinedSources = sanitizeSourceLinks(
    acceptable.flatMap((candidate) => candidate.sources ?? []),
    providerName
  );
  const assessment = createCandidate(
    combineProviderResults(acceptable, assessmentLimit(maxChars)),
    providerName,
    query,
    combinedSources
  );
  const combined = combineProviderResults(acceptable, maxChars);
  return { ...assessment, content: combined };
}

export async function resolveUrl(
  url: string,
  keys: ProviderKeys,
  maxChars: number,
  budget: ResolutionBudget,
  log: Logger,
  providerOrder: string[],
  observer?: CascadeObserver
): Promise<ProviderCandidate> {
  const mergedKeys = withEnvKeys(keys);
  const seen = new Set<string>();
  const providerMaxChars = assessmentLimit(maxChars);
  let bestRejected: ProviderCandidate | null = null;
  for (const name of providerOrder) {
    if (seen.has(name)) continue;
    seen.add(name);
    if (!hasProviderKey(name, mergedKeys as Record<string, string | undefined>)) continue;
    if (circuitBreakers.isOpen(name)) continue;
    const paid = isPaidProvider(name);
    if (!budget.reserve(paid)) {
      if (budgetStopped(budget)) break;
      continue;
    }

    const signal = budget.getSignal();
    const start = nowMs();
    observer?.onProviderStart?.(name, paid);
    try {
      const result = await withDeadline(
        runUrlProvider(name, url, keys, log, providerMaxChars, signal),
        signal
      );
      const latency = nowMs() - start;
      budget.complete(latency);
      if (result) {
        circuitBreakers.recordSuccess(name);
        observer?.onProviderResult?.(name, true, latency, paid);
        const candidate = createCandidate(
          result.markdown,
          name,
          undefined,
          ensureUrlSource(result.sources, url, name, result.markdown)
        );
        if (candidate.quality.acceptable) {
          observer?.onContent?.(name, result.markdown);
          return candidate;
        }
        bestRejected = pickBetterRejected(bestRejected, candidate);
      } else {
        circuitBreakers.recordFailure(name);
        observer?.onProviderResult?.(name, false, latency, paid);
      }
    } catch {
      const latency = nowMs() - start;
      budget.complete(latency);
      circuitBreakers.recordFailure(name);
      observer?.onProviderResult?.(name, false, latency, paid);
    }
  }

  if (bestRejected) return fallbackCandidate(bestRejected);
  throw new Error(NO_URL_CONTENT);
}

export async function resolveQuery(
  query: string,
  keys: ProviderKeys,
  maxChars: number,
  budget: ResolutionBudget,
  log: Logger,
  providerOrder: string[],
  observer?: CascadeObserver
): Promise<ProviderCandidate> {
  return runProvidersSequential(
    query,
    keys,
    providerOrder,
    maxChars,
    budget,
    log,
    observer
  );
}

/**
 * Normalize a caller's provider selection.
 *
 * Names with no query implementation are dropped (a URL-only provider such as
 * Firecrawl would otherwise reserve a paid slot and record a failure without
 * making a request), and paid providers are dropped when the budget cannot
 * afford them. The remaining list keeps first-occurrence order.
 */
export function normalizeQueryProviders(
  providerIds: string[],
  keys: ProviderKeys,
  allowPaid: boolean
): string[] {
  const available: string[] = [];
  const seen = new Set<string>();
  for (const id of providerIds) {
    const name = id === "mistral" ? "mistral_websearch" : id;
    if (seen.has(name)) continue;
    if (name !== "exa_mcp_mistral" && queryProviderFn(name) === null) continue;
    seen.add(name);
    available.push(name);
  }
  const normalized = allowPaid
    ? available
    : available.filter((name) => !isPaidProvider(name));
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
