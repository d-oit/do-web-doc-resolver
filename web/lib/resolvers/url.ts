import { classifyError } from "@/lib/errors";
import { Logger } from "@/lib/log";
import { ssrfFetch } from "@/lib/ssrf-fetch";
import { truncateChars } from "@/lib/text-limit";
import { validateUrlForFetchAsync } from "@/lib/validation";
import {
  formatSourceLinks,
  hasPageEvidence,
  matchingReferences,
  MistralHttpError,
  runMistralConversation,
} from "./mistral";

export const MAX_CHARS = parseInt(process.env.WEB_RESOLVER_MAX_CHARS || "8000");
export const MIN_CHARS = parseInt(process.env.WEB_RESOLVER_MIN_CHARS || "50");

export async function extractViaLlmsTxt(url: string, log: Logger, maxChars: number = MAX_CHARS, signal?: AbortSignal): Promise<string | null> {
  const start = Date.now();
  log.info("probing llms.txt", "llms_txt", { url });
  try {
    const parsed = new URL(url);
    const llmsUrl = `${parsed.origin}/llms.txt`;
    const res = await ssrfFetch(llmsUrl, {
      headers: { Accept: "text/plain" },
      timeoutMs: 8000,
      signal,
    });
    if (!res.ok) {
      log.info("no llms.txt found", "llms_txt", { status: res.status, latencyMs: Date.now() - start });
      return null;
    }
    const text = await res.text();
    if (text.length > MIN_CHARS) {
      log.info("success", "llms_txt", { latencyMs: Date.now() - start, chars: text.length });
      return truncateChars(text, maxChars);
    }
    log.info("llms.txt too short", "llms_txt", { chars: text.length });
    return null;
  } catch {
    log.info("failure", "llms_txt", { latencyMs: Date.now() - start });
    return null;
  }
}

export async function extractViaJina(url: string, log: Logger, maxChars: number = MAX_CHARS, signal?: AbortSignal): Promise<string | null> {
  const start = Date.now();
  log.info("attempt", "jina", { url });
  try {
    const validation = await validateUrlForFetchAsync(url);
    if (!validation.valid) {
      throw new Error(`SSRF blocked: ${validation.error || "Invalid URL"}`);
    }

    const res = await ssrfFetch(`https://r.jina.ai/${url}`, {
      headers: { Accept: "text/plain", "X-Return-Format": "text" },
      signal,
    });
    if (!res.ok) {
      log.info("failure", "jina", { status: res.status, latencyMs: Date.now() - start });
      return null;
    }
    const text = await res.text();
    if (text.length > MIN_CHARS) {
      log.info("success", "jina", { latencyMs: Date.now() - start, chars: text.length });
      return truncateChars(text, maxChars);
    }
    return null;
  } catch {
    log.info("failure", "jina", { latencyMs: Date.now() - start });
    return null;
  }
}

/**
 * Simple HTML entity decoder
 */
function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&") // Ampersand last to avoid double-unescaping
    .replace(/\u2060/g, ""); // Remove word joiner
}

/**
 * Enhanced HTML to text conversion for direct_fetch
 */
function extractTextFromHtml(html: string): string {
  let result = "";
  let inTag = false;
  let currentTag = "";
  let skipContentDepth = 0;

  const blockTags = new Set([
    "p", "div", "h1", "h2", "h3", "h4", "h5", "h6",
    "li", "tr", "pre", "br", "article", "section",
    "header", "footer", "nav", "aside"
  ]);

  for (let i = 0; i < html.length; i++) {
    const ch = html[i];
    if (ch === "<") {
      inTag = true;
      currentTag = "";
    } else if (ch === ">") {
      inTag = false;
      const tagLower = currentTag.toLowerCase();
      const isClosing = tagLower.startsWith("/");
      const tagName = tagLower.replace(/^\//, "").split(/\s/)[0] || "";

      if (tagName === "script" || tagName === "style") {
        if (isClosing) {
          skipContentDepth = Math.max(0, skipContentDepth - 1);
        } else {
          skipContentDepth++;
        }
      } else if (skipContentDepth === 0) {
        if (!isClosing) {
          // Opening tags
          if (blockTags.has(tagName)) {
            if (result && result[result.length - 1] !== "\n") {
              result += "\n";
            }
          }
          if (tagName === "code") {
            result += "`";
          } else if (tagName === "pre") {
            result += "\n```\n";
          }
        } else {
          // Closing tags
          if (tagName === "code") {
            result += "`";
          } else if (tagName === "pre") {
            result += "\n```\n";
          } else if (blockTags.has(tagName)) {
            if (result && result[result.length - 1] !== "\n") {
              result += "\n";
            }
          }
        }
      }
    } else if (inTag) {
      currentTag += ch;
    } else if (skipContentDepth === 0) {
      result += ch;
    }
  }

  const cleaned = result
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return decodeEntities(cleaned);
}

export async function extractViaDirectFetch(url: string, log: Logger, maxChars: number = MAX_CHARS, signal?: AbortSignal): Promise<string | null> {
  const start = Date.now();
  log.info("attempt", "direct_fetch", { url });
  try {
    const res = await ssrfFetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; WebDocResolver/2.0)",
        Accept: "text/html",
      },
      signal,
    });
    if (!res.ok) {
      log.info("failure", "direct_fetch", { status: res.status, latencyMs: Date.now() - start });
      return null;
    }
    const html = await res.text();
    const text = extractTextFromHtml(html);

    if (text.length > MIN_CHARS) {
      log.info("success", "direct_fetch", { latencyMs: Date.now() - start, chars: text.length });
      return truncateChars(text, maxChars);
    }
    return null;
  } catch {
    log.info("failure", "direct_fetch", { latencyMs: Date.now() - start });
    return null;
  }
}

export async function extractViaFirecrawl(url: string, apiKey: string, log: Logger, maxChars: number = MAX_CHARS, signal?: AbortSignal): Promise<string | null> {
  if (!apiKey) return null;
  const start = Date.now();
  log.info("attempt", "firecrawl", { url });
  try {
    const validation = await validateUrlForFetchAsync(url);
    if (!validation.valid) {
      throw new Error(`SSRF blocked: ${validation.error || "Invalid URL"}`);
    }

    const res = await ssrfFetch(
      "https://api.firecrawl.dev/v2/scrape",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ url, formats: ["markdown"] }),
        timeoutMs: 30000,
        signal,
      }
    );
    if (!res.ok) {
      log.info("failure", "firecrawl", { status: res.status, latencyMs: Date.now() - start });
      return null;
    }
    const data = await res.json();
    const markdown = data?.data?.markdown;
    if (markdown && markdown.length > MIN_CHARS) {
      log.info("success", "firecrawl", { latencyMs: Date.now() - start, chars: markdown.length });
      return truncateChars(markdown, maxChars);
    }
    return null;
  } catch {
    log.info("failure", "firecrawl", { latencyMs: Date.now() - start });
    return null;
  }
}

export async function extractViaMistralBrowser(url: string, apiKey: string, log: Logger, maxChars: number = MAX_CHARS, signal?: AbortSignal): Promise<string | null> {
  if (!apiKey) return null;
  const start = Date.now();
  log.info("attempt", "mistral_browser", { url });
  try {
    const validation = await validateUrlForFetchAsync(url);
    if (!validation.valid) {
      throw new Error(`SSRF blocked: ${validation.error || "Invalid URL"}`);
    }
    const evidence = await runMistralConversation({
      apiKey,
      agentName: "url-extractor",
      instructions: "Extract and summarize content from the requested web page. Return clean markdown.",
      inputs: `Extract the main content from this URL and return it as markdown: ${url}`,
      signal,
      request: (target, init) => ssrfFetch(target, { ...init, timeoutMs: 25000, signal }),
    });
    if (!hasPageEvidence(evidence, url)) {
      log.info("failure", "mistral_browser", { latencyMs: Date.now() - start, reason: "no_page_evidence" });
      return null;
    }
    const content = evidence.text + formatSourceLinks(matchingReferences(evidence, url));
    if (content.length <= MIN_CHARS) {
      log.info("failure", "mistral_browser", { latencyMs: Date.now() - start, reason: "thin_content" });
      return null;
    }
    log.info("success", "mistral_browser", { latencyMs: Date.now() - start, chars: content.length });
    return truncateChars(content, maxChars);
  } catch (error) {
    const status = error instanceof MistralHttpError ? error.status : undefined;
    if (status !== undefined) {
      const err = classifyError("mistral_browser", new Error(`HTTP ${status}`), status);
      log.info("failure", "mistral_browser", { status, latencyMs: Date.now() - start, errorType: err.type });
    } else {
      log.info("failure", "mistral_browser", { latencyMs: Date.now() - start });
    }
    return null;
  }
}
