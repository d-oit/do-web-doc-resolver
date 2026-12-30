import { existsSync } from "node:fs";
import { validateUrlForFetchAsync } from "@/lib/validation";
import { runSandboxScrim } from "./scrim-sandbox";

export const SCRIM_MIN_CHARS = parseInt(process.env.WEB_RESOLVER_MIN_CHARS || "50");

const SEARCH_ENGINES = [
  "https://html.duckduckgo.com/html/?q={query}",
  "https://lite.duckduckgo.com/lite/?q={query}",
];

export interface ScrimSearchResult {
  title: string;
  url: string;
  snippet: string;
}

/** Scrim-backed search is opt-in, exactly like the Python/Rust providers. */
export function scrimEnabled(): boolean {
  return process.env.DO_WDR_SCRIM_ENABLED === "1";
}

/**
 * Whether Scrim can actually run in this deployment: it needs the opt-in flag,
 * a docker CLI and the sandbox compose file (Vercel serverless has none of the
 * latter, so scrim is skipped there instead of failing each query).
 */
export function scrimAvailable(): boolean {
  if (!scrimEnabled()) return false;
  if (process.env.VERCEL === "1") return false;
  if (!existsSync("scripts/sandbox/compose.yaml") && !existsSync("../scripts/sandbox/compose.yaml")) {
    return false;
  }
  return true;
}

export function decodeDdgUrl(raw: string): string {
  const candidate = raw.trim();
  if (!candidate) return "";
  try {
    const parsed = new URL(candidate);
    const host = parsed.hostname.toLowerCase();
    const isDuckDuckGo = host === "duckduckgo.com" || host.endsWith(".duckduckgo.com");
    if (isDuckDuckGo && parsed.pathname.startsWith("/l/")) {
      // searchParams.get already percent-decodes uddg; decoding again corrupts links.
      return parsed.searchParams.get("uddg") ?? "";
    }
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? candidate : "";
  } catch {
    return "";
  }
}

function stripTags(input: string): string {
  return input.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function decodeEntities(input: string): string {
  return input
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

/**
 * Extract DuckDuckGo HTML/Lite search results from rendered HTML.
 * Mirrors `scripts/providers/scrim_search.py` so both runtimes parse alike.
 */
export function parseDdgHtml(html: string): ScrimSearchResult[] {
  const results: ScrimSearchResult[] = [];
  const anchorRe = /<a\b[^>]*(?:result__a|result-link)[^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRe = /<(?:a|td|div)\b[^>]*(?:result__snippet|result-snippet)[^>]*>([\s\S]*?)<\/(?:a|td|div)>/gi;

  const snippets: string[] = [];
  let snippetMatch = snippetRe.exec(html);
  while (snippetMatch !== null) {
    snippets.push(decodeEntities(stripTags(snippetMatch[1] ?? "")));
    snippetMatch = snippetRe.exec(html);
  }

  let index = 0;
  let match = anchorRe.exec(html);
  while (match !== null) {
    const openTag = match[0].slice(0, match[0].indexOf(">") + 1);
    const hrefMatch = /href="([^"]*)"/i.exec(openTag);
    const url = hrefMatch ? decodeDdgUrl(hrefMatch[1] ?? "") : "";
    const title = decodeEntities(stripTags(match[1] ?? ""));
    const snippet = snippets[index] ?? "";
    index++;
    if (url && title) results.push({ title, url, snippet });
    match = anchorRe.exec(html);
  }
  return results;
}

export function formatSearchMarkdown(results: ScrimSearchResult[]): string {
  return results
    .map((item) => {
      const parts = [`## ${item.title}`];
      if (item.snippet) parts.push(item.snippet);
      if (item.url) parts.push(`[${item.url}](${item.url})`);
      return parts.join("\n\n");
    })
    .join("\n\n---\n\n");
}

/**
 * Run a search query through Scrim-rendered DuckDuckGo pages.
 * Returns Markdown (the resolver's ProviderOutput shape) or null.
 */
export async function searchViaScrim(
  query: string,
  maxChars: number,
  log: { info: (event: string, provider: string, data?: Record<string, unknown>) => void },
  signal?: AbortSignal
): Promise<string | null> {
  const start = Date.now();
  if (!scrimEnabled()) return null;
  log.info("attempt", "scrim_search", { query: query.slice(0, 80) });

  const collected: ScrimSearchResult[] = [];
  const seen = new Set<string>();
  for (const template of SEARCH_ENGINES) {
    if (signal?.aborted) return null;
    const url = template.replace("{query}", encodeURIComponent(query));
    try {
      const output = await runSandboxScrim(["fetch", url, "--dump", "html"]);
      const results = parseDdgHtml(output);
      for (const result of results) {
        if (seen.has(result.url)) continue;
        seen.add(result.url);
        collected.push(result);
      }
      if (collected.length > 0) break;
    } catch (error) {
      log.info("failure", "scrim_search", {
        engine: template,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const markdown = formatSearchMarkdown(collected);
  if (markdown.length < SCRIM_MIN_CHARS) {
    log.info("failure", "scrim_search", { latencyMs: Date.now() - start, reason: "thin_content" });
    return null;
  }
  const truncated = markdown.length > maxChars ? markdown.slice(0, maxChars) : markdown;
  log.info("success", "scrim_search", { latencyMs: Date.now() - start, chars: truncated.length });
  return truncated;
}

/**
 * Render a page with Scrim in the sandbox and return its Markdown.
 * Returns null when Scrim is disabled, the URL is unsafe, or content is thin.
 */
export async function extractViaScrim(
  url: string,
  maxChars: number,
  log: { info: (event: string, provider: string, data?: Record<string, unknown>) => void },
  signal?: AbortSignal
): Promise<string | null> {
  const start = Date.now();
  if (!scrimEnabled()) return null;
  log.info("attempt", "scrim", { url });
  try {
    const validation = await validateUrlForFetchAsync(url);
    if (!validation.valid) {
      log.info("failure", "scrim", { latencyMs: Date.now() - start, reason: "ssrf_blocked" });
      return null;
    }
    if (signal?.aborted) return null;
    const output = await runSandboxScrim(["fetch", url, "--dump", "markdown"]);
    const content = output.trim();
    if (content.length < SCRIM_MIN_CHARS) {
      log.info("failure", "scrim", { latencyMs: Date.now() - start, reason: "thin_content" });
      return null;
    }
    const truncated = content.length > maxChars ? content.slice(0, maxChars) : content;
    log.info("success", "scrim", { latencyMs: Date.now() - start, chars: truncated.length });
    return truncated;
  } catch (error) {
    log.info("failure", "scrim", {
      latencyMs: Date.now() - start,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
