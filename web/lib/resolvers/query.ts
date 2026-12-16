import { classifyError } from "@/lib/errors";
import { Logger } from "@/lib/log";
import { truncateChars } from "@/lib/text-limit";
import { normalizeSourceUrl, sanitizeSourceLinks, type ProviderOutput } from "@/lib/results";
import { MAX_CHARS, MIN_CHARS } from "./url";
import { decodeExaMcpResponse } from "./exa-mcp";
import { fetchWithTimeout } from "./http";
import { formatSourceLinks, hasSearchEvidence, MistralHttpError, runMistralConversation } from "./mistral";
import { formatSearchResults } from "./query-format";

export { MAX_CHARS, MIN_CHARS } from "./url";

export async function searchViaExaMcp(query: string, log: Logger, maxChars: number = MAX_CHARS, signal?: AbortSignal): Promise<string | null> {
  const start = Date.now();
  log.info("attempt", "exa_mcp", { query: query.slice(0, 80) });
  try {
    const mcpRequest = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "web_search_exa", arguments: { query, numResults: 8 } },
    };
    const res = await fetchWithTimeout("https://mcp.exa.ai/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
      },
      body: JSON.stringify(mcpRequest),
    }, signal);
    if (!res.ok) {
      const err = classifyError("exa_mcp", new Error(`HTTP ${res.status}`), res.status);
      log.info("failure", "exa_mcp", { status: res.status, latencyMs: Date.now() - start, errorType: err.type });
      return null;
    }
    const outcome = await decodeExaMcpResponse(res, mcpRequest.id);
    if (outcome.kind === "error") {
      log.info("failure", "exa_mcp", { latencyMs: Date.now() - start, reason: outcome.reason });
      return null;
    }
    const content = outcome.text;
    if (content.length <= MIN_CHARS) {
      log.info("failure", "exa_mcp", { latencyMs: Date.now() - start, reason: "thin_content" });
      return null;
    }
    log.info("success", "exa_mcp", { latencyMs: Date.now() - start, chars: content.length });
    return truncateChars(content, maxChars);
  } catch {
    log.info("failure", "exa_mcp", { latencyMs: Date.now() - start });
    return null;
  }
}

export async function searchViaExaSdkDetailed(query: string, apiKey: string, log: Logger, maxChars: number = MAX_CHARS, signal?: AbortSignal): Promise<ProviderOutput | null> {
  if (!apiKey) return null;
  const start = Date.now();
  log.info("attempt", "exa", { query: query.slice(0, 80) });
  try {
    const res = await fetchWithTimeout("https://api.exa.ai/search", {
      method: "POST",
      headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ query, numResults: 5, useAutoprompt: true, contents: { text: true } }),
    }, signal);
    if (!res.ok) {
      const err = classifyError("exa", new Error(`HTTP ${res.status}`), res.status);
      log.info("failure", "exa", { status: res.status, latencyMs: Date.now() - start, errorType: err.type });
      return null;
    }
    const data = await res.json();
    const rawResults = (data.results || []) as Array<{ title?: string; url?: string; text?: string }>;
    const results = rawResults
      .map((r) => `## ${r.title || "Untitled"}\nSource: ${r.url}\n\n${r.text || ""}`)
      .join("\n\n---\n\n");
    if (results.length > MIN_CHARS) {
      log.info("success", "exa", { latencyMs: Date.now() - start, chars: results.length });
      return {
        markdown: truncateChars(results, maxChars),
        sources: sanitizeSourceLinks(
          rawResults.map((r) => ({ title: r.title, url: r.url, provider: "exa" })),
          "exa"
        ),
      };
    }
    return null;
  } catch {
    log.info("failure", "exa", { latencyMs: Date.now() - start });
    return null;
  }
}

export async function searchViaExaSdk(query: string, apiKey: string, log: Logger, maxChars: number = MAX_CHARS, signal?: AbortSignal): Promise<string | null> {
  return (await searchViaExaSdkDetailed(query, apiKey, log, maxChars, signal))?.markdown ?? null;
}

export async function searchViaSerperDetailed(query: string, apiKey: string, log: Logger, maxChars: number = MAX_CHARS, signal?: AbortSignal): Promise<ProviderOutput | null> {
  if (!apiKey) return null;
  const start = Date.now();
  log.info("attempt", "serper", { query: query.slice(0, 80) });
  try {
    const res = await fetchWithTimeout("https://google.serper.dev/search", {
      method: "POST",
      headers: { "X-API-KEY": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ q: query, num: 5 }),
    }, signal);
    if (!res.ok) {
      const err = classifyError("serper", new Error(`HTTP ${res.status}`), res.status);
      log.info("failure", "serper", { status: res.status, latencyMs: Date.now() - start, errorType: err.type });
      return null;
    }
    const data = await res.json();
    const organic = (data.organic || []) as Array<{ title?: string; link?: string; url?: string; snippet?: string }>;
    const sources = sanitizeSourceLinks(
      organic.map((r) => ({ title: r.title, url: r.link || r.url, provider: "serper" })),
      "serper"
    );
    const blocks = organic.map((r) => {
      const parts: string[] = [];
      const title = r.title?.trim();
      const snippet = r.snippet?.trim();
      const link = normalizeSourceUrl(r.link || r.url);
      if (title) parts.push(`## ${title}`);
      if (snippet) parts.push(snippet);
      if (link) parts.push(`[${link}](${link})`);
      return parts.join("\n\n");
    }).filter(Boolean);
    const body = blocks.join("\n\n---\n\n");
    if (body.length < MIN_CHARS) {
      log.info("failure", "serper", { latencyMs: Date.now() - start, reason: "thin_content" });
      return null;
    }
    const markdown = `Search results for: ${query}\n\n${body}`;
    log.info("success", "serper", { latencyMs: Date.now() - start, chars: markdown.length, mode: "snippets" });
    return { markdown: truncateChars(markdown, maxChars), sources };
  } catch {
    log.info("failure", "serper", { latencyMs: Date.now() - start });
    return null;
  }
}

export async function searchViaSerper(query: string, apiKey: string, log: Logger, maxChars: number = MAX_CHARS, signal?: AbortSignal): Promise<string | null> {
  return (await searchViaSerperDetailed(query, apiKey, log, maxChars, signal))?.markdown ?? null;
}

export async function searchViaTavilyDetailed(query: string, apiKey: string, log: Logger, maxChars: number = MAX_CHARS, signal?: AbortSignal): Promise<ProviderOutput | null> {
  if (!apiKey) return null;
  const start = Date.now();
  log.info("attempt", "tavily", { query: query.slice(0, 80) });
  try {
    const res = await fetchWithTimeout("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ api_key: apiKey, query, max_results: 5, include_raw_content: true }),
    }, signal);
    if (!res.ok) {
      const err = classifyError("tavily", new Error(`HTTP ${res.status}`), res.status);
      log.info("failure", "tavily", { status: res.status, latencyMs: Date.now() - start, errorType: err.type });
      return null;
    }
    const data = await res.json();
    const rawResults = (data.results || []) as Array<{ title?: string; url?: string; raw_content?: string; content?: string }>;
    const results = rawResults
      .map((r) => `## ${r.title}\nSource: ${r.url}\n\n${r.raw_content || r.content || ""}`)
      .join("\n\n---\n\n");
    if (results.length > MIN_CHARS) {
      log.info("success", "tavily", { latencyMs: Date.now() - start, chars: results.length });
      return {
        markdown: truncateChars(results, maxChars),
        sources: sanitizeSourceLinks(
          rawResults.map((r) => ({ title: r.title, url: r.url, provider: "tavily" })),
          "tavily"
        ),
      };
    }
    log.info("failure", "tavily", { latencyMs: Date.now() - start, reason: "thin_content" });
    return null;
  } catch {
    log.info("failure", "tavily", { latencyMs: Date.now() - start });
    return null;
  }
}

export async function searchViaTavily(query: string, apiKey: string, log: Logger, maxChars: number = MAX_CHARS, signal?: AbortSignal): Promise<string | null> {
  return (await searchViaTavilyDetailed(query, apiKey, log, maxChars, signal))?.markdown ?? null;
}

export async function searchViaDuckDuckGoLite(query: string, log: Logger, maxChars: number = MAX_CHARS, signal?: AbortSignal): Promise<string | null> {
  const start = Date.now();
  log.info("attempt", "duckduckgo", { query: query.slice(0, 80) });
  try {
    const searchUrl = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`;
    const res = await fetchWithTimeout(`https://r.jina.ai/${searchUrl}`, {
      headers: { Accept: "text/plain", "X-Return-Format": "text" },
    }, signal);
    if (!res.ok) {
      log.info("failure", "duckduckgo", { status: res.status, latencyMs: Date.now() - start });
      return null;
    }
    const text = await res.text();
    const lines = text.split("\n").filter((line) => {
      const t = line.trim();
      return t.length >= 20 && !t.includes("DuckDuckGo") && !t.includes("web images news") && !/^[\d\.\s]+$/.test(t);
    });
    const cleaned = lines.join("\n\n").trim();
    if (cleaned.length > MIN_CHARS) {
      log.info("success", "duckduckgo", { latencyMs: Date.now() - start, chars: cleaned.length });
      return truncateChars(cleaned, maxChars);
    }
    return null;
  } catch {
    log.info("failure", "duckduckgo", { latencyMs: Date.now() - start });
    return null;
  }
}

export async function searchViaDuckDuckGoFree(query: string, log: Logger, maxChars: number = MAX_CHARS, signal?: AbortSignal): Promise<string | null> {
  const start = Date.now();
  log.info("attempt", "duckduckgo", { variant: "html", query: query.slice(0, 80) });
  try {
    const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const res = await fetchWithTimeout(`https://r.jina.ai/${searchUrl}`, {
      headers: { Accept: "text/plain", "X-Return-Format": "text" },
    }, signal);
    if (!res.ok) {
      log.info("failure", "duckduckgo", { variant: "html", status: res.status, latencyMs: Date.now() - start });
      return null;
    }
    const text = await res.text();
    const lines = text.split("\n").filter((line) => {
      const t = line.trim();
      return t.length >= 20 && !t.includes("Your browser is out of date") && !t.includes("DuckDuckGo") && !/^[\s\-\*\|]+$/.test(t);
    });
    const cleaned = lines.join("\n\n").trim();
    if (cleaned.length > MIN_CHARS) {
      log.info("success", "duckduckgo", { variant: "html", latencyMs: Date.now() - start, chars: cleaned.length });
      return truncateChars(cleaned, maxChars);
    }
    return null;
  } catch {
    log.info("failure", "duckduckgo", { variant: "html", latencyMs: Date.now() - start });
    return null;
  }
}

export async function searchViaMistralWeb(query: string, apiKey: string, log: Logger, maxChars: number = MAX_CHARS, signal?: AbortSignal): Promise<string | null> {
  if (!apiKey) return null;
  const start = Date.now();
  log.info("attempt", "mistral_websearch", { query: query.slice(0, 80) });
  try {
    const evidence = await runMistralConversation({
      apiKey,
      agentName: "web-searcher",
      instructions: "Search the web and answer with concise markdown. Cite retrieved sources.",
      inputs: `Research this topic and provide comprehensive, well-sourced information as markdown: ${query}`,
      signal,
      request: (url, init) => fetchWithTimeout(url, init, signal, 25000),
    });
    if (!hasSearchEvidence(evidence)) {
      log.info("failure", "mistral_websearch", { latencyMs: Date.now() - start, reason: "no_retrieval_evidence" });
      return null;
    }
    const content = evidence.text + formatSourceLinks(evidence.references);
    if (content.length <= MIN_CHARS) {
      log.info("failure", "mistral_websearch", { latencyMs: Date.now() - start, reason: "thin_content" });
      return null;
    }
    log.info("success", "mistral_websearch", { latencyMs: Date.now() - start, chars: content.length });
    return truncateChars(content, maxChars);
  } catch (error) {
    const status = error instanceof MistralHttpError ? error.status : undefined;
    if (status !== undefined) {
      const err = classifyError("mistral_websearch", new Error(`HTTP ${status}`), status);
      log.info("failure", "mistral_websearch", { status, latencyMs: Date.now() - start, errorType: err.type });
    } else {
      log.info("failure", "mistral_websearch", { latencyMs: Date.now() - start });
    }
    return null;
  }
}

export async function searchViaExaMcpWithMistral(query: string, apiKey: string, log: Logger, maxChars: number = MAX_CHARS, signal?: AbortSignal): Promise<string | null> {
  if (!apiKey) return null;
  if (signal?.aborted) return null;
  const exaContext = await searchViaExaMcp(query, log, maxChars, signal);
  if (!exaContext) return null;
  if (signal?.aborted) return null;

  const start = Date.now();
  log.info("attempt", "exa_mcp_mistral", { query: query.slice(0, 80) });
  try {
    const res = await fetchWithTimeout(
      "https://api.mistral.ai/v1/chat/completions",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "mistral-small-latest",
          messages: [
            {
              role: "system",
              content:
                "You are a documentation research assistant. Use only the supplied Exa MCP context. Produce concise markdown with accurate bullets and include source links that appear in the context.",
            },
            {
              role: "user",
              content: `User query: ${query}\n\nExa MCP context:\n${exaContext.slice(0, 12000)}`,
            },
          ],
          max_tokens: 4000,
        }),
      },
      signal,
      25000
    );
    if (!res.ok) {
      log.info("failure", "exa_mcp_mistral", { status: res.status, latencyMs: Date.now() - start });
      return null;
    }
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    if (content && content.length > MIN_CHARS) {
      log.info("success", "exa_mcp_mistral", { latencyMs: Date.now() - start, chars: content.length });
      return truncateChars(content, maxChars);
    }
    return null;
  } catch {
    log.info("failure", "exa_mcp_mistral", { latencyMs: Date.now() - start });
    return null;
  }
}

export async function searchViaWikipedia(query: string, log: Logger, maxChars: number = MAX_CHARS, signal?: AbortSignal): Promise<string | null> {
  const start = Date.now();
  log.info("attempt", "wikipedia", { query: query.slice(0, 80) });
  try {
    const params = new URLSearchParams({
      action: "query",
      list: "search",
      srsearch: query,
      srlimit: "5",
      srprop: "snippet",
      format: "json",
      formatversion: "2",
    });
    const res = await fetchWithTimeout(`https://en.wikipedia.org/w/api.php?${params.toString()}`, {
      headers: { Accept: "application/json" },
    }, signal);
    if (!res.ok) {
      const err = classifyError("wikipedia", new Error(`HTTP ${res.status}`), res.status);
      log.info("failure", "wikipedia", { status: res.status, latencyMs: Date.now() - start, errorType: err.type });
      return null;
    }
    const data = await res.json();
    const results = ((data?.query?.search || []) as Array<{ title?: string; snippet?: string }>).map((r) => {
      const title = (r.title || "").trim();
      const url = title
        ? `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_")).replace(
            /[()]/g,
            (c) => (c === "(" ? "%28" : "%29")
          )}`
        : "";
      return { title, url, snippet: r.snippet };
    });
    const content = formatSearchResults(results);
    if (content.length > MIN_CHARS) {
      log.info("success", "wikipedia", { latencyMs: Date.now() - start, chars: content.length });
      return truncateChars(content, maxChars);
    }
    log.info("failure", "wikipedia", { latencyMs: Date.now() - start, reason: "thin_content" });
    return null;
  } catch {
    log.info("failure", "wikipedia", { latencyMs: Date.now() - start });
    return null;
  }
}

export async function searchViaBrave(query: string, apiKey: string, log: Logger, maxChars: number = MAX_CHARS, signal?: AbortSignal): Promise<string | null> {
  if (!apiKey) return null;
  const start = Date.now();
  log.info("attempt", "brave", { query: query.slice(0, 80) });
  try {
    const params = new URLSearchParams({ q: query, count: "5" });
    const res = await fetchWithTimeout(`https://api.search.brave.com/res/v1/web/search?${params.toString()}`, {
      headers: { "X-Subscription-Token": apiKey, Accept: "application/json" },
    }, signal);
    if (!res.ok) {
      const err = classifyError("brave", new Error(`HTTP ${res.status}`), res.status);
      log.info("failure", "brave", { status: res.status, latencyMs: Date.now() - start, errorType: err.type });
      return null;
    }
    const data = await res.json();
    const results = ((data?.web?.results || []) as Array<{ title?: string; url?: string; description?: string }>).map(
      (r) => ({ title: r.title, url: r.url, snippet: r.description })
    );
    const content = formatSearchResults(results);
    if (content.length > MIN_CHARS) {
      log.info("success", "brave", { latencyMs: Date.now() - start, chars: content.length });
      return truncateChars(content, maxChars);
    }
    log.info("failure", "brave", { latencyMs: Date.now() - start, reason: "thin_content" });
    return null;
  } catch {
    log.info("failure", "brave", { latencyMs: Date.now() - start });
    return null;
  }
}

export async function searchViaMojeek(query: string, apiKey: string, log: Logger, maxChars: number = MAX_CHARS, signal?: AbortSignal): Promise<string | null> {
  if (!apiKey) return null;
  const start = Date.now();
  log.info("attempt", "mojeek", { query: query.slice(0, 80) });
  try {
    const params = new URLSearchParams({ q: query, api_key: apiKey, fmt: "json", t: "5" });
    const res = await fetchWithTimeout(`https://api.mojeek.com/search?${params.toString()}`, {
      headers: { Accept: "application/json" },
    }, signal);
    if (!res.ok) {
      const err = classifyError("mojeek", new Error(`HTTP ${res.status}`), res.status);
      log.info("failure", "mojeek", { status: res.status, latencyMs: Date.now() - start, errorType: err.type });
      return null;
    }
    const data = await res.json();
    const payload = data?.response || {};
    const status = String(payload.status || "OK");
    if (status.toUpperCase() !== "OK") {
      log.info("failure", "mojeek", { latencyMs: Date.now() - start, reason: status });
      return null;
    }
    const results = ((payload.results || []) as Array<{ title?: string; url?: string; desc?: string }>).map((r) => ({
      title: r.title,
      url: r.url,
      snippet: r.desc,
    }));
    const content = formatSearchResults(results);
    if (content.length > MIN_CHARS) {
      log.info("success", "mojeek", { latencyMs: Date.now() - start, chars: content.length });
      return truncateChars(content, maxChars);
    }
    log.info("failure", "mojeek", { latencyMs: Date.now() - start, reason: "thin_content" });
    return null;
  } catch {
    log.info("failure", "mojeek", { latencyMs: Date.now() - start });
    return null;
  }
}
