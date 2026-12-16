import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../lib/log";
import { decodeExaMcpResponse } from "../lib/resolvers/exa-mcp";
import { searchViaExaMcp, searchViaExaMcpWithMistral } from "../lib/resolvers/query";

const FIRST_TEXT =
  "Exa MCP first text block with details about JSON and SSE parsing. " +
  "detail ".repeat(4);
const SECOND_TEXT = "Second block in order.";
const EXPECTED_TEXT = `${FIRST_TEXT}\n\n${SECOND_TEXT}`;

const MCP_MESSAGE = {
  jsonrpc: "2.0",
  id: 1,
  result: {
    content: [
      { type: "image", data: "ignored" },
      { type: "text", text: FIRST_TEXT },
      { type: "text", text: SECOND_TEXT },
    ],
  },
};

const NOTIFICATION = JSON.stringify({
  jsonrpc: "2.0",
  method: "notifications/message",
  params: { level: "info", data: "working" },
});

function buildSseBody(): string {
  const message = JSON.stringify(MCP_MESSAGE);
  const splitAt = message.indexOf('"result"');
  const part1 = message.slice(0, splitAt);
  const part2 = message.slice(splitAt);
  return (
    `event: message\r\ndata: ${NOTIFICATION}\r\n\r\n` +
    `event: message\r\ndata:  ${part1}\r\ndata:${part2}\r\n\r\n`
  );
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function sseResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Exa MCP response decoding", () => {
  it("returns identical Markdown for equivalent JSON and SSE fixtures", async () => {
    const jsonOutcome = await decodeExaMcpResponse(jsonResponse(MCP_MESSAGE), 1);
    const sseOutcome = await decodeExaMcpResponse(sseResponse(buildSseBody()), 1);

    expect(jsonOutcome).toEqual({ kind: "result", text: EXPECTED_TEXT });
    expect(sseOutcome).toEqual(jsonOutcome);

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(MCP_MESSAGE))
      .mockResolvedValueOnce(sseResponse(buildSseBody()));
    vi.stubGlobal("fetch", fetchMock);
    const log = new Logger("error");

    expect(await searchViaExaMcp("fixture query", log)).toBe(EXPECTED_TEXT);
    expect(await searchViaExaMcp("fixture query", log)).toBe(EXPECTED_TEXT);
  });

  it("selects the matching response ID from an SSE stream", async () => {
    const wrongId = {
      jsonrpc: "2.0",
      id: 2,
      result: { content: [{ type: "text", text: "Wrong id response" }] },
    };
    const body = `data: ${JSON.stringify(wrongId)}\n\ndata: ${JSON.stringify(MCP_MESSAGE)}\n\n`;

    const outcome = await decodeExaMcpResponse(sseResponse(body), 1);

    expect(outcome).toEqual({ kind: "result", text: EXPECTED_TEXT });
  });

  it("stops reading after the matching complete event", async () => {
    const encoder = new TextEncoder();
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(MCP_MESSAGE)}\r\n\r\n`)
        );
      },
      cancel() {
        cancelled = true;
      },
    });

    const outcome = await decodeExaMcpResponse(
      new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
      1
    );

    expect(outcome).toEqual({ kind: "result", text: EXPECTED_TEXT });
    expect(cancelled).toBe(true);
  });

  it.each([
    ["malformed JSON", "{not-json", { "content-type": "application/json" }],
    [
      "malformed SSE",
      "data: {not-json}\n\n",
      { "content-type": "text/event-stream" },
    ],
    [
      "mismatched ID",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 9,
        result: { content: [{ type: "text", text: FIRST_TEXT }] },
      }),
      { "content-type": "application/json" },
    ],
    [
      "JSON-RPC error",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32601, message: "Method not found" },
      }),
      { "content-type": "application/json" },
    ],
    [
      "tool error",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: { isError: true, content: [{ type: "text", text: FIRST_TEXT }] },
      }),
      { "content-type": "application/json" },
    ],
    [
      "invalid protocol version",
      JSON.stringify({
        jsonrpc: "1.0",
        id: 1,
        result: { content: [{ type: "text", text: FIRST_TEXT }] },
      }),
      { "content-type": "application/json" },
    ],
    [
      "non-text content only",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: { content: [{ type: "image", data: "only image" }] },
      }),
      { "content-type": "application/json" },
    ],
  ])("rejects %s without returning content", async (_label, body, headers) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body, { status: 200, headers }))
    );

    expect(await searchViaExaMcp("invalid fixture", new Logger("error"))).toBeNull();
  });

  it("accepts a valid JSON result in direct and synthesis callers", async () => {
    const mistralReply =
      "Synthesized markdown answer with enough length for the provider threshold. ".repeat(2);
    let mistralBody = "";
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://mcp.exa.ai/mcp") {
        return jsonResponse(MCP_MESSAGE);
      }
      if (url === "https://api.mistral.ai/v1/chat/completions") {
        mistralBody = String(init?.body ?? "");
        return jsonResponse({ choices: [{ message: { content: mistralReply } }] });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const log = new Logger("error");

    expect(await searchViaExaMcp("direct query", log)).toBe(EXPECTED_TEXT);
    expect(
      await searchViaExaMcpWithMistral("synthesis query", "test-key", log)
    ).toBe(mistralReply);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(mistralBody).toContain(FIRST_TEXT);
    expect(mistralBody).toContain(SECOND_TEXT);
  });
});
