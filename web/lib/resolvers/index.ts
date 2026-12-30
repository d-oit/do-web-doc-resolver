import { Logger } from "@/lib/log";
import type { ProviderOutput } from "@/lib/results";
import {
  extractViaLlmsTxt,
  extractViaJina,
  extractViaDirectFetch,
  extractViaFirecrawl,
  extractViaMistralBrowser,
} from "./url";
import { extractViaScrim, scrimAvailable, searchViaScrim } from "./scrim";
import {
  searchViaExaMcp,
  searchViaExaSdkDetailed,
  searchViaSerperDetailed,
  searchViaTavilyDetailed,
  searchViaDuckDuckGoLite,
  searchViaDuckDuckGoFree,
  searchViaMistralWeb,
  searchViaWikipedia,
  searchViaBrave,
  searchViaMojeek,
} from "./query";

export type ProviderFn = (
  query: string,
  keys: ProviderKeys,
  log: Logger,
  maxChars?: number,
  signal?: AbortSignal
) => Promise<string | ProviderOutput | null>;

export interface ProviderKeys {
  SERPER_API_KEY?: string;
  BRAVE_API_KEY?: string;
  MOJEEK_API_KEY?: string;
  TAVILY_API_KEY?: string;
  EXA_API_KEY?: string;
  FIRECRAWL_API_KEY?: string;
  MISTRAL_API_KEY?: string;
}

export { isUrl } from "@/lib/is-url";

export const queryProviders: Record<string, ProviderFn> = {
  scrim_search: async (q, _k, log, maxChars, signal) => {
    if (!scrimAvailable()) return null;
    return searchViaScrim(q, maxChars ?? 8000, log, signal);
  },
  exa_mcp: async (q, _k, log, maxChars, signal) => searchViaExaMcp(q, log, maxChars, signal),
  exa: async (q, k, log, maxChars, signal) => searchViaExaSdkDetailed(q, k.EXA_API_KEY || "", log, maxChars, signal),
  serper: async (q, k, log, maxChars, signal) => searchViaSerperDetailed(q, k.SERPER_API_KEY || "", log, maxChars, signal),
  brave: async (q, k, log, maxChars, signal) => searchViaBrave(q, k.BRAVE_API_KEY || "", log, maxChars, signal),
  mojeek: async (q, k, log, maxChars, signal) => searchViaMojeek(q, k.MOJEEK_API_KEY || "", log, maxChars, signal),
  wikipedia: async (q, _k, log, maxChars, signal) => searchViaWikipedia(q, log, maxChars, signal),
  tavily: async (q, k, log, maxChars, signal) => searchViaTavilyDetailed(q, k.TAVILY_API_KEY || "", log, maxChars, signal),
  duckduckgo: async (q, _k, log, maxChars, signal) => {
    const lite = await searchViaDuckDuckGoLite(q, log, maxChars, signal);
    if (lite || signal?.aborted) return lite;
    return searchViaDuckDuckGoFree(q, log, maxChars, signal);
  },
  mistral_websearch: async (q, k, log, maxChars, signal) =>
    searchViaMistralWeb(q, k.MISTRAL_API_KEY || "", log, maxChars, signal),
};

export const urlProviders: Record<string, ProviderFn> = {
  scrim: async (u, _k, log, maxChars, signal) => {
    if (!scrimAvailable()) return null;
    return extractViaScrim(u, maxChars ?? 8000, log, signal);
  },
  llms_txt: async (q, _k, log, maxChars, signal) => extractViaLlmsTxt(q, log, maxChars, signal),
  jina: async (q, _k, log, maxChars, signal) => extractViaJina(q, log, maxChars, signal),
  firecrawl: async (q, k, log, maxChars, signal) => extractViaFirecrawl(q, k.FIRECRAWL_API_KEY || "", log, maxChars, signal),
  direct_fetch: async (q, _k, log, maxChars, signal) => extractViaDirectFetch(q, log, maxChars, signal),
  mistral_browser: async (q, k, log, maxChars, signal) =>
    extractViaMistralBrowser(q, k.MISTRAL_API_KEY || "", log, maxChars, signal),
};

export const paidProviders = new Set(["exa", "serper", "brave", "mojeek", "tavily", "firecrawl", "mistral_websearch", "mistral_browser"]);
