import { describe, expect, it, vi } from "vitest";
import { requestResolve, ResolveRequestError } from "../lib/resolve-client";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function ndjsonResponse(lines: unknown[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) {
        controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8" },
  });
}

describe("requestResolve", () => {
  it("requests a stream, reports progress and content, and returns the final payload", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      ndjsonResponse([
        { event: "provider_start", provider: "tavily", paid: true },
        { event: "provider_result", provider: "tavily", ok: false, latencyMs: 1200, paid: true },
        { event: "content", provider: "wikipedia", markdown: "Wikipedia findings" },
        { event: "content", provider: "duckduckgo", markdown: "DuckDuckGo findings" },
        {
          event: "final",
          markdown: "final markdown",
          provider: "wikipedia+duckduckgo",
          quality: { score: 77 },
          budget: { attempts: 2, paidAttempts: 1, elapsedMs: 10, stopReason: null },
          cache_hit: false,
        },
      ])
    );

    const progressSnapshots: unknown[] = [];
    const contentSnapshots: Array<[string, string]> = [];
    const result = await requestResolve(
      { query: "test" },
      {
        onProgress: (progress) => {
          progressSnapshots.push(progress);
        },
        onContent: (markdown, provider) => {
          contentSnapshots.push([provider, markdown]);
        },
      },
      fetchMock as unknown as typeof fetch
    );

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/resolve",
      expect.objectContaining({ method: "POST" })
    );
    const sentBody = JSON.parse((fetchMock.mock.calls[0]?.[1] as RequestInit).body as string);
    expect(sentBody.stream).toBe(true);
    expect(progressSnapshots[progressSnapshots.length - 1]).toEqual([
      { provider: "tavily", status: "failed", latencyMs: 1200 },
    ]);
    expect(contentSnapshots).toEqual([
      ["wikipedia", "## Results from wikipedia\n\nWikipedia findings"],
      [
        "wikipedia+duckduckgo",
        "## Results from wikipedia\n\nWikipedia findings\n\n---\n\n## Results from duckduckgo\n\nDuckDuckGo findings",
      ],
    ]);
    expect(result).toEqual({
      markdown: "final markdown",
      provider: "wikipedia+duckduckgo",
      quality: { score: 77 },
      cacheHit: false,
    });
  });

  it("preserves sources from streamed final events", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      ndjsonResponse([
        {
          event: "final",
          markdown: "final markdown",
          provider: "tavily+serper",
          quality: { score: 80 },
          budget: null,
          cache_hit: false,
          sources: [
            { title: "Tavily", url: "https://tavily.example/page", provider: "tavily" },
            { title: "Serper", url: "https://serper.example/page", provider: "serper" },
          ],
        },
      ])
    );

    const result = await requestResolve({ query: "test" }, {}, fetchMock as unknown as typeof fetch);
    expect(result.sources).toEqual([
      { title: "Tavily", url: "https://tavily.example/page", provider: "tavily" },
      { title: "Serper", url: "https://serper.example/page", provider: "serper" },
    ]);
  });

  it("falls back to a plain JSON response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ markdown: "plain result", provider: "jina", quality: { score: 50 }, cache_hit: false })
    );
    const onProgress = vi.fn();

    const result = await requestResolve({ query: "test" }, { onProgress }, fetchMock as unknown as typeof fetch);

    expect(result).toEqual({
      markdown: "plain result",
      provider: "jina",
      quality: { score: 50 },
      cacheHit: false,
    });
    expect(onProgress).not.toHaveBeenCalled();
  });

  it("preserves sources from a plain JSON response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        markdown: "plain result",
        provider: "jina",
        quality: { score: 50 },
        cache_hit: false,
        sources: [{ title: "Page", url: "https://example.com/page", provider: "jina" }],
      })
    );

    const result = await requestResolve({ query: "test" }, {}, fetchMock as unknown as typeof fetch);
    expect(result.sources).toEqual([
      { title: "Page", url: "https://example.com/page", provider: "jina" },
    ]);
  });

  it("throws a ResolveRequestError with server details on non-OK responses", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ error: "Rate limit exceeded. Try again later." }, 429));

    await expect(
      requestResolve({ query: "test" }, {}, fetchMock as unknown as typeof fetch)
    ).rejects.toMatchObject({
      name: "ResolveRequestError",
      message: "Rate limit exceeded. Try again later.",
      status: 429,
    });
  });

  it("throws on a stream error event", async () => {
    const fetchMock = vi.fn().mockImplementation(async () =>
      ndjsonResponse([
        { event: "provider_start", provider: "tavily", paid: true },
        { event: "error", error: "No search results found for query." },
      ])
    );

    await expect(
      requestResolve({ query: "test" }, {}, fetchMock as unknown as typeof fetch)
    ).rejects.toMatchObject({
      name: "ResolveRequestError",
      message: "No search results found for query.",
    });
  });

  it("throws when the stream ends before a final event", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      ndjsonResponse([{ event: "provider_start", provider: "tavily", paid: true }])
    );

    await expect(
      requestResolve({ query: "test" }, {}, fetchMock as unknown as typeof fetch)
    ).rejects.toThrow("Stream ended before completion");
  });
});
