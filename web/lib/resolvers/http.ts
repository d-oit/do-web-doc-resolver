const ALLOWED_QUERY_HOSTS = new Set([
  "mcp.exa.ai",
  "api.exa.ai",
  "google.serper.dev",
  "api.tavily.com",
  "r.jina.ai",
  "api.mistral.ai",
  "en.wikipedia.org",
  "api.search.brave.com",
  "api.mojeek.com",
]);

export async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  signal?: AbortSignal,
  timeoutMs = 15000
): Promise<Response> {
  const parsed = new URL(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const combined = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
  try {
    if (ALLOWED_QUERY_HOSTS.has(parsed.hostname)) {
      return await fetch(url, { ...options, signal: combined });
    }
    throw new Error(`Blocked provider host: ${parsed.hostname}`);
  } finally {
    clearTimeout(timer);
  }
}
