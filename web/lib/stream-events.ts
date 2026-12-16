import type { QualityScore } from "./quality";
import type { BudgetState } from "./routing";
import { sanitizeSourceLinks, type SourceLink } from "./results";

export interface ProviderProgress {
  provider: string;
  status: "running" | "done" | "failed";
  latencyMs?: number;
}

export type ResolveStreamEvent =
  | { event: "provider_start"; provider: string; paid: boolean }
  | { event: "provider_result"; provider: string; ok: boolean; latencyMs: number; paid: boolean }
  | { event: "content"; provider: string; markdown: string }
  | {
      event: "final";
      markdown: string;
      provider: string;
      quality: QualityScore | null;
      budget: BudgetState | null;
      cache_hit: boolean;
      fallback?: boolean;
      sources?: SourceLink[];
    }
  | { event: "error"; error: string };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

export function parseStreamEvent(line: string): ResolveStreamEvent | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  const record = asRecord(parsed);
  if (!record || typeof record.event !== "string") return null;

  switch (record.event) {
    case "provider_start":
      if (typeof record.provider !== "string") return null;
      return { event: "provider_start", provider: record.provider, paid: Boolean(record.paid) };
    case "provider_result":
      if (typeof record.provider !== "string" || typeof record.ok !== "boolean") return null;
      return {
        event: "provider_result",
        provider: record.provider,
        ok: record.ok,
        latencyMs: typeof record.latencyMs === "number" ? record.latencyMs : 0,
        paid: Boolean(record.paid),
      };
    case "content":
      if (typeof record.provider !== "string" || typeof record.markdown !== "string") return null;
      return { event: "content", provider: record.provider, markdown: record.markdown };
    case "final": {
      if (typeof record.markdown !== "string" || typeof record.provider !== "string") return null;
      const sources =
        record.sources === undefined
          ? undefined
          : sanitizeSourceLinks(record.sources, record.provider);
      return {
        event: "final",
        markdown: record.markdown,
        provider: record.provider,
        quality: asRecord(record.quality) as unknown as QualityScore | null,
        budget: asRecord(record.budget) as unknown as BudgetState | null,
        cache_hit: Boolean(record.cache_hit),
        fallback: Boolean(record.fallback),
        ...(sources !== undefined ? { sources } : {}),
      };
    }
    case "error":
      return { event: "error", error: typeof record.error === "string" ? record.error : "Resolve failed" };
    default:
      return null;
  }
}

export async function* readNdjsonStream(
  body: ReadableStream<Uint8Array>
): AsyncGenerator<ResolveStreamEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        const event = parseStreamEvent(line);
        if (event) yield event;
        newline = buffer.indexOf("\n");
      }
    }

    buffer += decoder.decode();
    const trailing = parseStreamEvent(buffer);
    if (trailing) yield trailing;
  } finally {
    reader.releaseLock();
  }
}

export function appendDeepResearchContent(current: string, provider: string, markdown: string): string {
  const section = `## Results from ${provider}\n\n${markdown}`;
  return current ? `${current}\n\n---\n\n${section}` : section;
}

export function applyProviderProgress(
  progress: ProviderProgress[],
  event: Extract<ResolveStreamEvent, { event: "provider_start" | "provider_result" }>
): ProviderProgress[] {
  if (event.event === "provider_start") {
    if (progress.some((item) => item.provider === event.provider)) {
      return progress.map((item) =>
        item.provider === event.provider ? { ...item, status: "running" } : item
      );
    }
    return [...progress, { provider: event.provider, status: "running" }];
  }

  const status: ProviderProgress["status"] = event.ok ? "done" : "failed";
  return progress.map((item) =>
    item.provider === event.provider
      ? { ...item, status, latencyMs: event.latencyMs }
      : item
  );
}
