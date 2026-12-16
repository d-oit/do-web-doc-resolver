import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const providerState = vi.hoisted(() => ({
  calls: [] as string[],
  content: new Map<string, string | null>(),
  deferred: new Map<string, { promise: Promise<string | null>; resolve: (value: string | null) => void }>(),
}));

vi.mock("../../lib/resolvers/index", async () => {
  const { acceptableContent } = await import("../helpers/acceptable-content");

  function isUrl(input: string): boolean {
    return /^https?:\/\//i.test(input.trim());
  }

  function makeProvider(name: string) {
    return async function provider(input: string): Promise<string | null> {
      providerState.calls.push(name);
      const pending = providerState.deferred.get(name);
      if (pending) return pending.promise;
      if (providerState.content.has(name)) {
        return providerState.content.get(name) ?? null;
      }
      return acceptableContent(`${name} result`, input);
    };
  }

  return {
    isUrl,
    queryProviders: {
      exa_mcp: makeProvider("exa_mcp"),
      tavily: makeProvider("tavily"),
      serper: makeProvider("serper"),
      wikipedia: makeProvider("wikipedia"),
      duckduckgo: makeProvider("duckduckgo"),
    },
    urlProviders: {
      jina: makeProvider("jina"),
      direct_fetch: makeProvider("direct_fetch"),
    },
  };
});

vi.mock("../../lib/validation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/validation")>();
  return {
    ...actual,
    validateUrlForFetchAsync: vi.fn().mockResolvedValue({ valid: true }),
  };
});

vi.mock("../../lib/rate-limit", () => ({
  enforceRateLimit: vi.fn().mockResolvedValue({
    allowed: true,
    remaining: 10,
    resetAt: Date.now() + 60_000,
  }),
  getClientIdentifier: vi.fn().mockReturnValue("test-ip"),
}));

vi.mock("../../lib/records", () => ({
  save: vi.fn(),
}));

import { POST } from "../../app/api/resolve/route";
import * as cache from "../../lib/cache";
import { createSessionToken, SESSION_COOKIE } from "../../lib/session";
import { acceptableContent } from "../helpers/acceptable-content";

type StreamEvent = Record<string, unknown>;

function request(body: unknown, token?: string, accept?: string): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.cookie = `${SESSION_COOKIE}=${token}`;
  if (accept) headers.accept = accept;
  return new NextRequest("http://localhost/api/resolve", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function deferProvider(name: string): void {
  let resolve!: (value: string | null) => void;
  const promise = new Promise<string | null>((res) => {
    resolve = res;
  });
  providerState.deferred.set(name, { promise, resolve });
}

function parseLines(text: string): StreamEvent[] {
  return text
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as StreamEvent);
}

async function readEvents(response: Response): Promise<StreamEvent[]> {
  return parseLines(await response.text());
}

function createEventReader(response: Response) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const queue: StreamEvent[] = [];
  let buffer = "";
  let finished = false;

  async function fill(): Promise<void> {
    const { done, value } = await reader.read();
    if (done) {
      finished = true;
      return;
    }
    buffer += decoder.decode(value, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) queue.push(JSON.parse(line) as StreamEvent);
      newline = buffer.indexOf("\n");
    }
  }

  async function next(): Promise<StreamEvent> {
    while (queue.length === 0) {
      if (finished) throw new Error("Stream ended");
      await fill();
    }
    return queue.shift()!;
  }

  async function collectUntil(match: (event: StreamEvent) => boolean): Promise<StreamEvent[]> {
    const seen: StreamEvent[] = [];
    while (true) {
      const event = await next();
      seen.push(event);
      if (match(event)) return seen;
    }
  }

  async function drain(): Promise<StreamEvent[]> {
    while (!finished) await fill();
    buffer += decoder.decode();
    if (buffer.trim()) queue.push(JSON.parse(buffer.trim()) as StreamEvent);
    buffer = "";
    const rest = [...queue];
    queue.length = 0;
    return rest;
  }

  return { next, collectUntil, drain };
}

describe("POST /api/resolve NDJSON streaming", () => {
  beforeEach(() => {
    cache.clear();
    providerState.calls.length = 0;
    providerState.content.clear();
    providerState.deferred.clear();
    vi.stubEnv("EXA_API_KEY", "");
    vi.stubEnv("SERPER_API_KEY", "");
    vi.stubEnv("TAVILY_API_KEY", "");
    vi.stubEnv("BRAVE_API_KEY", "");
    vi.stubEnv("MOJEEK_API_KEY", "");
    vi.stubEnv("FIRECRAWL_API_KEY", "");
    vi.stubEnv("MISTRAL_API_KEY", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("streams per-provider events and a final payload for a sequential query cascade", async () => {
    const { token } = createSessionToken();
    providerState.content.set("exa_mcp", null);
    const wikipediaAnswer = acceptableContent("Wikipedia answer about streaming", "streaming cascade");
    providerState.content.set("wikipedia", wikipediaAnswer);

    const response = await POST(
      request(
        { query: "streaming cascade", providers: ["exa_mcp", "wikipedia"], profile: "free", stream: true },
        token
      )
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/x-ndjson");
    const events = await readEvents(response);

    expect(events.map((event) => event.event)).toEqual([
      "provider_start",
      "provider_result",
      "provider_start",
      "provider_result",
      "content",
      "final",
    ]);
    expect(events[0]).toMatchObject({ event: "provider_start", provider: "exa_mcp", paid: false });
    expect(events[1]).toMatchObject({ event: "provider_result", provider: "exa_mcp", ok: false, paid: false });
    expect(typeof events[1]?.latencyMs).toBe("number");
    expect(events[2]).toMatchObject({ event: "provider_start", provider: "wikipedia", paid: false });
    expect(events[3]).toMatchObject({ event: "provider_result", provider: "wikipedia", ok: true, paid: false });
    expect(events[4]).toMatchObject({
      event: "content",
      provider: "wikipedia",
      markdown: wikipediaAnswer,
    });
    expect(events[5]).toMatchObject({ event: "final", provider: "wikipedia", cache_hit: false });
    expect(events[5]?.markdown).toBe(wikipediaAnswer);
    expect(events[5]?.budget).toMatchObject({ attempts: 2, paidAttempts: 0 });
    expect(events[5]?.quality).toBeTruthy();
  });

  it("streams deep-research content as each provider completes", async () => {
    const { token } = createSessionToken();
    deferProvider("tavily");
    deferProvider("serper");

    const response = await POST(
      request(
        {
          query: "deep research streaming",
          providers: ["tavily", "serper"],
          profile: "balanced",
          deepResearch: true,
          stream: true,
          tavily_api_key: "test-tavily",
          serper_api_key: "test-serper",
        },
        token
      )
    );

    expect(response.status).toBe(200);
    const reader = createEventReader(response);

    const first = await reader.next();
    const second = await reader.next();
    expect([first.event, second.event]).toEqual(["provider_start", "provider_start"]);
    expect([first.provider, second.provider]).toEqual(["tavily", "serper"]);

    const tavilyFindings = acceptableContent("Tavily findings", "deep research streaming");
    const serperFindings = acceptableContent("Serper findings", "deep research streaming");
    providerState.deferred.get("tavily")!.resolve(tavilyFindings);
    const tavilyEvents = await reader.collectUntil((event) => event.event === "content");
    expect(tavilyEvents[0]).toMatchObject({ event: "provider_result", provider: "tavily", ok: true });
    expect(tavilyEvents[1]).toMatchObject({
      event: "content",
      provider: "tavily",
      markdown: tavilyFindings,
    });

    // Serper was still pending when tavily content arrived: progressive delivery.
    providerState.deferred.get("serper")!.resolve(serperFindings);
    const rest = await reader.drain();
    expect(rest.some((event) => event.event === "content" && event.provider === "serper")).toBe(true);
    const final = rest[rest.length - 1];
    expect(final).toMatchObject({ event: "final", provider: "tavily+serper", cache_hit: false });
    expect(final?.markdown).toContain(`## Results from tavily\n\n${tavilyFindings}`);
    expect(final?.markdown).toContain(`## Results from serper\n\n${serperFindings}`);
    expect(final?.markdown).toContain("\n\n---\n\n");
  });

  it("streams a single final event on cache hits", async () => {
    const { token } = createSessionToken();
    const cachedContent = acceptableContent("cached stream content", "cache stream");
    providerState.content.set("wikipedia", cachedContent);

    const first = await POST(request({ query: "cache stream", providers: ["wikipedia"], profile: "free" }, token));
    expect(first.headers.get("content-type")).toContain("application/json");
    await first.json();

    const second = await POST(
      request({ query: "cache stream", providers: ["wikipedia"], profile: "free", stream: true }, token)
    );
    expect(second.headers.get("content-type")).toContain("application/x-ndjson");
    const events = await readEvents(second);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event: "final",
      cache_hit: true,
      provider: "wikipedia",
      markdown: cachedContent,
    });
    expect(events[0]?.budget).toMatchObject({ attempts: 0, paidAttempts: 0 });
    expect(providerState.calls).toEqual(["wikipedia"]);
  });

  it("streams URL provider events and final cascade result", async () => {
    const { token } = createSessionToken();
    const extractedContent = acceptableContent("extracted page content that is long enough");
    providerState.content.set("jina", extractedContent);

    const response = await POST(
      request({ url: "https://example.com/docs/page", profile: "free", stream: true }, token)
    );

    expect(response.status).toBe(200);
    const events = await readEvents(response);
    expect(events.map((event) => event.event)).toEqual([
      "provider_start",
      "provider_result",
      "content",
      "final",
    ]);
    expect(events[0]).toMatchObject({ event: "provider_start", provider: "jina", paid: false });
    expect(events[1]).toMatchObject({ event: "provider_result", provider: "jina", ok: true, paid: false });
    expect(events[3]).toMatchObject({
      event: "final",
      provider: "cascade",
      cache_hit: false,
      markdown: extractedContent,
    });
  });

  it("emits an error event when every provider fails", async () => {
    const { token } = createSessionToken();
    providerState.content.set("exa_mcp", null);
    providerState.content.set("wikipedia", null);

    const response = await POST(
      request({ query: "no results anywhere", providers: ["exa_mcp", "wikipedia"], profile: "free", stream: true }, token)
    );

    expect(response.status).toBe(200);
    const events = await readEvents(response);
    expect(events.map((event) => event.event)).toEqual([
      "provider_start",
      "provider_result",
      "provider_start",
      "provider_result",
      "error",
    ]);
    expect(events[4]).toMatchObject({
      event: "error",
      error: "No search results found for query. Try adding API keys for better results.",
    });
  });

  it("keeps pre-stream validation errors as JSON", async () => {
    const { token } = createSessionToken();
    const response = await POST(request({ stream: true }, token));

    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).toContain("application/json");
    const data = await response.json();
    expect(data.error).toBeTruthy();
  });

  it("streams when the Accept header requests NDJSON", async () => {
    const { token } = createSessionToken();
    const acceptedContent = acceptableContent("accepted stream content", "accept header stream");
    providerState.content.set("wikipedia", acceptedContent);

    const response = await POST(
      request(
        { query: "accept header stream", providers: ["wikipedia"], profile: "free" },
        token,
        "application/x-ndjson"
      )
    );

    expect(response.headers.get("content-type")).toContain("application/x-ndjson");
    const events = await readEvents(response);
    expect(events[events.length - 1]).toMatchObject({
      event: "final",
      provider: "wikipedia",
      markdown: acceptedContent,
    });
  });
});
