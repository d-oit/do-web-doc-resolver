// biome-ignore-all lint/correctness/useQwikValidLexicalScope: MCP decoder helpers are not Qwik $() scopes.
export type McpRequestId = string | number;

export type McpMessageOutcome =
  | { kind: "result"; text: string }
  | { kind: "error"; reason: string }
  | { kind: "invalid"; reason: string }
  | { kind: "ignored"; reason?: string };

export type ExaMcpDecodeOutcome =
  | { kind: "result"; text: string }
  | { kind: "error"; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Handle one decoded JSON-RPC/MCP message without any transport assumptions. */
export function parseMcpMessage(
  value: unknown,
  requestId: McpRequestId = 1
): McpMessageOutcome {
  if (!isRecord(value)) {
    return { kind: "invalid", reason: "invalid_response" };
  }

  const hasId = "id" in value && value.id !== undefined && value.id !== null;
  if (!hasId) {
    if (typeof value.method === "string") {
      return { kind: "ignored" };
    }
    return { kind: "invalid", reason: "missing_id" };
  }
  if (value.id !== requestId) {
    return { kind: "ignored", reason: "mismatched_id" };
  }
  if (value.jsonrpc !== "2.0") {
    return { kind: "error", reason: "invalid_jsonrpc" };
  }
  if ("error" in value && value.error !== null && value.error !== undefined) {
    return { kind: "error", reason: "jsonrpc_error" };
  }
  if (!("result" in value) || !isRecord(value.result)) {
    return { kind: "error", reason: "invalid_result" };
  }
  if (value.result.isError === true) {
    return { kind: "error", reason: "tool_error" };
  }
  if (!Array.isArray(value.result.content)) {
    return { kind: "error", reason: "invalid_result" };
  }

  const parts: string[] = [];
  for (const block of value.result.content) {
    if (isRecord(block) && block.type === "text" && typeof block.text === "string") {
      if (block.text.length > 0) parts.push(block.text);
    }
  }
  const text = parts.join("\n\n");
  if (text.length === 0 || text.trim().length === 0) {
    return { kind: "error", reason: "no_content" };
  }
  return { kind: "result", text };
}

function takeLine(
  buffer: string,
  final: boolean
): { line: string; rest: string } | null {
  for (let index = 0; index < buffer.length; index++) {
    const char = buffer[index];
    if (char === "\n") {
      return { line: buffer.slice(0, index), rest: buffer.slice(index + 1) };
    }
    if (char === "\r") {
      if (index === buffer.length - 1 && !final) return null;
      const consume = buffer[index + 1] === "\n" ? index + 2 : index + 1;
      return { line: buffer.slice(0, index), rest: buffer.slice(consume) };
    }
  }
  if (final && buffer.length > 0) {
    return { line: buffer, rest: "" };
  }
  return null;
}

function processSseData(
  data: string,
  requestId: McpRequestId,
  setLastReason: (reason: string) => void
): ExaMcpDecodeOutcome | null {
  if (data.trim().length === 0) {
    setLastReason("invalid_json");
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    setLastReason("invalid_json");
    return null;
  }
  const outcome = parseMcpMessage(parsed, requestId);
  if (outcome.kind === "result" || outcome.kind === "error") {
    return outcome;
  }
  if (outcome.kind === "ignored") {
    if (outcome.reason) setLastReason(outcome.reason);
    return null;
  }
  setLastReason(outcome.reason);
  return null;
}

function processSseLine(
  line: string,
  dataLines: string[],
  requestId: McpRequestId,
  setLastReason: (reason: string) => void
): ExaMcpDecodeOutcome | null {
  if (line.trim().length === 0) {
    if (dataLines.length === 0) return null;
    const data = dataLines.join("\n");
    dataLines.length = 0;
    return processSseData(data, requestId, setLastReason);
  }
  if (line.startsWith(":")) return null;

  const colon = line.indexOf(":");
  const field = (colon === -1 ? line : line.slice(0, colon)).trim();
  let value = colon === -1 ? "" : line.slice(colon + 1);
  if (value.startsWith(" ")) value = value.slice(1);
  if (field === "data") dataLines.push(value);
  return null;
}

async function decodeSseStream(
  body: ReadableStream<Uint8Array>,
  requestId: McpRequestId
): Promise<ExaMcpDecodeOutcome> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const dataLines: string[] = [];
  let buffer = "";
  let lastReason = "no_matching_result";
  const setLastReason = (reason: string) => {
    lastReason = reason;
  };
  let outcome: ExaMcpDecodeOutcome | null = null;

  try {
    let done = false;
    while (!outcome && !done) {
      const chunk = await reader.read();
      if (chunk.done) {
        buffer += decoder.decode();
        done = true;
      } else {
        buffer += decoder.decode(chunk.value, { stream: true });
      }
      let next = takeLine(buffer, done);
      while (next !== null && !outcome) {
        buffer = next.rest;
        outcome = processSseLine(next.line, dataLines, requestId, setLastReason);
        next = outcome ? null : takeLine(buffer, done);
      }
    }
    if (!outcome && dataLines.length > 0) {
      const data = dataLines.join("\n");
      dataLines.length = 0;
      outcome = processSseData(data, requestId, setLastReason);
    }
    return outcome ?? { kind: "error", reason: lastReason };
  } finally {
    if (outcome) {
      try {
        await reader.cancel();
      } catch {
        // The stream may already be closed or cancelled.
      }
    }
    reader.releaseLock();
  }
}

function decodeSseText(text: string, requestId: McpRequestId): ExaMcpDecodeOutcome {
  let buffer = text;
  const dataLines: string[] = [];
  let lastReason = "no_matching_result";
  const setLastReason = (reason: string) => {
    lastReason = reason;
  };
  let outcome: ExaMcpDecodeOutcome | null = null;

  while (!outcome) {
    const next = takeLine(buffer, true);
    if (!next) break;
    buffer = next.rest;
    outcome = processSseLine(next.line, dataLines, requestId, setLastReason);
  }
  if (!outcome && dataLines.length > 0) {
    outcome = processSseData(dataLines.join("\n"), requestId, setLastReason);
  }
  return outcome ?? { kind: "error", reason: lastReason };
}

function decodeJsonText(text: string, requestId: McpRequestId): ExaMcpDecodeOutcome {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: "error", reason: "invalid_json" };
  }
  const outcome = parseMcpMessage(parsed, requestId);
  if (outcome.kind === "result" || outcome.kind === "error") {
    return outcome;
  }
  if (outcome.kind === "ignored") {
    return { kind: "error", reason: outcome.reason ?? "no_matching_result" };
  }
  return { kind: "error", reason: outcome.reason };
}

function looksLikeSse(text: string): boolean {
  return /^\s*(?:data|event)\s*:/m.test(text);
}

/**
 * Decode an Exa MCP HTTP response. JSON responses are parsed directly; SSE
 * responses are assembled by event and stop as soon as the matching complete
 * event arrives. Result validation is delegated to parseMcpMessage.
 */
export async function decodeExaMcpResponse(
  response: Response,
  requestId: McpRequestId = 1
): Promise<ExaMcpDecodeOutcome> {
  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  if (contentType.includes("text/event-stream")) {
    if (response.body) {
      return decodeSseStream(response.body, requestId);
    }
    return decodeSseText(await response.text(), requestId);
  }

  const text = await response.text();
  if (looksLikeSse(text)) {
    return decodeSseText(text, requestId);
  }
  return decodeJsonText(text, requestId);
}
