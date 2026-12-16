import { describe, expect, it } from "vitest";
import {
  appendDeepResearchContent,
  applyProviderProgress,
  parseStreamEvent,
  readNdjsonStream,
} from "../lib/stream-events";

function streamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

describe("parseStreamEvent", () => {
  it("parses provider and final events", () => {
    expect(parseStreamEvent('{"event":"provider_start","provider":"tavily","paid":true}')).toEqual({
      event: "provider_start",
      provider: "tavily",
      paid: true,
    });
    expect(
      parseStreamEvent('{"event":"provider_result","provider":"tavily","ok":false,"latencyMs":1200,"paid":true}')
    ).toEqual({
      event: "provider_result",
      provider: "tavily",
      ok: false,
      latencyMs: 1200,
      paid: true,
    });
    expect(parseStreamEvent('{"event":"content","provider":"wikipedia","markdown":"snippet"}')).toEqual({
      event: "content",
      provider: "wikipedia",
      markdown: "snippet",
    });
    expect(
      parseStreamEvent(
        '{"event":"final","markdown":"done","provider":"wikipedia","quality":{"score":80},"budget":{"attempts":1,"paidAttempts":0,"elapsedMs":12,"stopReason":null},"cache_hit":false}'
      )
    ).toMatchObject({ event: "final", markdown: "done", provider: "wikipedia", cache_hit: false });
    expect(parseStreamEvent('{"event":"error","error":"No results"}')).toEqual({
      event: "error",
      error: "No results",
    });
  });

  it("rejects malformed or incomplete events", () => {
    expect(parseStreamEvent("")).toBeNull();
    expect(parseStreamEvent("not json")).toBeNull();
    expect(parseStreamEvent("{}")).toBeNull();
    expect(parseStreamEvent('{"event":"unknown"}')).toBeNull();
    expect(parseStreamEvent('{"event":"provider_start"}')).toBeNull();
    expect(parseStreamEvent('{"event":"content","provider":"wikipedia"}')).toBeNull();
    expect(parseStreamEvent('{"event":"final","provider":"wikipedia"}')).toBeNull();
  });
});

describe("readNdjsonStream", () => {
  it("handles lines split across chunks and trailing data without a newline", async () => {
    const stream = streamFromChunks([
      '{"event":"provider_start","provider":"tavily","paid":false}\n{"event":"provider_res',
      'ult","provider":"tavily","ok":false,"latencyMs":1200,"paid":false}\nnot-json\n',
      '{"event":"final","markdown":"café","provider":"wikipedia","quality":{"score":70},"budget":null,"cache_hit":false}',
    ]);

    const events = [];
    for await (const event of readNdjsonStream(stream)) {
      events.push(event);
    }

    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({ event: "provider_start", provider: "tavily" });
    expect(events[1]).toMatchObject({ event: "provider_result", provider: "tavily", ok: false, latencyMs: 1200 });
    expect(events[2]).toMatchObject({ event: "final", markdown: "café", provider: "wikipedia" });
  });
});

describe("applyProviderProgress", () => {
  it("adds running providers, then records done and failed results", () => {
    let progress = applyProviderProgress([], {
      event: "provider_start",
      provider: "tavily",
      paid: true,
    });
    progress = applyProviderProgress(progress, {
      event: "provider_start",
      provider: "wikipedia",
      paid: false,
    });
    expect(progress).toEqual([
      { provider: "tavily", status: "running" },
      { provider: "wikipedia", status: "running" },
    ]);

    progress = applyProviderProgress(progress, {
      event: "provider_result",
      provider: "tavily",
      ok: false,
      latencyMs: 1200,
      paid: true,
    });
    progress = applyProviderProgress(progress, {
      event: "provider_result",
      provider: "wikipedia",
      ok: true,
      latencyMs: 240,
      paid: false,
    });
    expect(progress).toEqual([
      { provider: "tavily", status: "failed", latencyMs: 1200 },
      { provider: "wikipedia", status: "done", latencyMs: 240 },
    ]);
  });
});

describe("appendDeepResearchContent", () => {
  it("joins provider sections with the cascade separator", () => {
    const first = appendDeepResearchContent("", "tavily", "Tavily findings");
    expect(first).toBe("## Results from tavily\n\nTavily findings");

    const combined = appendDeepResearchContent(first, "serper", "Serper findings");
    expect(combined).toBe(
      "## Results from tavily\n\nTavily findings\n\n---\n\n## Results from serper\n\nSerper findings"
    );
  });
});
