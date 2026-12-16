import {
  appendDeepResearchContent,
  applyProviderProgress,
  readNdjsonStream,
  type ProviderProgress,
} from "./stream-events";
import type { QualityScore } from "./quality";
import { sanitizeSourceLinks, type SourceLink } from "./results";

export interface ResolveClientResult {
  markdown: string;
  provider: string;
  quality: QualityScore | null;
  cacheHit: boolean;
  sources?: SourceLink[];
}

export interface ResolveClientCallbacks {
  onProgress?(progress: ProviderProgress[]): void;
  onContent?(markdown: string, provider: string): void;
}

export class ResolveRequestError extends Error {
  status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "ResolveRequestError";
    this.status = status;
  }
}

export async function requestResolve(
  body: Record<string, unknown>,
  callbacks: ResolveClientCallbacks = {},
  fetchImpl: typeof fetch = fetch
): Promise<ResolveClientResult> {
  const res = await fetchImpl("/api/resolve", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/x-ndjson, application/json",
    },
    body: JSON.stringify({ ...body, stream: true }),
  });

  if (!res.ok) {
    let message = String(res.status);
    let provider = "";
    try {
      const data = await res.json();
      provider = typeof data.provider === "string" ? data.provider : "";
      message = data.error || message;
    } catch {
      // Non-JSON error body: keep the HTTP status as the message.
    }
    throw new ResolveRequestError(provider ? `${provider}: ${message}` : message, res.status);
  }

  const contentType = res.headers?.get("content-type") || "";
  if (contentType.includes("application/x-ndjson") && res.body) {
    let progress: ProviderProgress[] = [];
    let accumulated = "";
    const seenProviders: string[] = [];
    let final: ResolveClientResult | null = null;
    let streamError: string | null = null;

    for await (const event of readNdjsonStream(res.body)) {
      if (event.event === "provider_start" || event.event === "provider_result") {
        progress = applyProviderProgress(progress, event);
        callbacks.onProgress?.(progress);
      } else if (event.event === "content") {
        accumulated = appendDeepResearchContent(accumulated, event.provider, event.markdown);
        if (!seenProviders.includes(event.provider)) seenProviders.push(event.provider);
        callbacks.onContent?.(accumulated, seenProviders.join("+"));
      } else if (event.event === "final") {
        const sources =
          event.sources === undefined
            ? undefined
            : sanitizeSourceLinks(event.sources, event.provider);
        final = {
          markdown: event.markdown,
          provider: event.provider,
          quality: event.quality,
          cacheHit: event.cache_hit,
          ...(sources !== undefined ? { sources } : {}),
        };
      } else if (event.event === "error") {
        streamError = event.error;
      }
    }

    if (streamError) throw new ResolveRequestError(streamError);
    if (!final) throw new ResolveRequestError("Stream ended before completion");
    return final;
  }

  const data = await res.json();
  const provider = data.provider || "Unknown";
  const sources = Array.isArray(data.sources)
    ? sanitizeSourceLinks(data.sources, provider)
    : undefined;
  return {
    markdown: data.markdown || data.result || "",
    provider,
    quality: data.quality ?? null,
    cacheHit: Boolean(data.cache_hit),
    ...(sources !== undefined ? { sources } : {}),
  };
}
