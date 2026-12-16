export interface MistralReference {
  title: string;
  url: string;
  tool?: string;
}

export interface MistralEvidence {
  text: string;
  references: MistralReference[];
  searchExecuted: boolean;
}

export class MistralHttpError extends Error {
  status: number;

  constructor(status: number) {
    super(`HTTP ${status}`);
    this.name = "MistralHttpError";
    this.status = status;
  }
}

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | null {
  return value !== null && typeof value === "object" ? (value as JsonRecord) : null;
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function isWebSearchName(value: string): boolean {
  return value.toLowerCase().startsWith("web_search");
}

/**
 * Extract grounded answer text and structured source references from a Mistral
 * Conversations response. Links written in the generated text do not count as
 * retrieval evidence; only tool_reference chunks do.
 */
export function parseMistralEvidence(payload: unknown): MistralEvidence {
  const record = asRecord(payload);
  const outputs = Array.isArray(record?.outputs) ? record.outputs : [];
  const textParts: string[] = [];
  const references: MistralReference[] = [];
  const seenUrls = new Set<string>();
  let searchExecuted = false;

  for (const outputValue of outputs) {
    const output = asRecord(outputValue);
    if (!output) continue;
    const entryType = readString(output.type);
    if (entryType === "tool.execution") {
      const name = readString(output.name);
      if (name && isWebSearchName(name)) searchExecuted = true;
      continue;
    }
    if (entryType !== null && entryType !== "message.output") continue;

    const content = output.content;
    if (typeof content === "string") {
      textParts.push(content);
      continue;
    }
    if (!Array.isArray(content)) continue;
    for (const partValue of content) {
      if (typeof partValue === "string") {
        textParts.push(partValue);
        continue;
      }
      const part = asRecord(partValue);
      if (!part) continue;
      const partType = readString(part.type);
      if (partType === "tool_reference") {
        const url = readString(part.url);
        if (url && isHttpUrl(url) && !seenUrls.has(url)) {
          seenUrls.add(url);
          const tool = readString(part.tool);
          references.push({
            title: readString(part.title) || url,
            url,
            ...(tool ? { tool } : {}),
          });
        }
      } else if (partType === null || partType === "text") {
        const text = readString(part.text);
        if (text) textParts.push(text);
      }
    }
  }

  return { text: textParts.join("\n").trim(), references, searchExecuted };
}

function isRetrievalReference(reference: MistralReference): boolean {
  return reference.tool === undefined || isWebSearchName(reference.tool);
}

export function normalizePageUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const port = parsed.port ? `:${parsed.port}` : "";
    const path = parsed.pathname.replace(/\/+$/, "") || "/";
    return `${host}${port}${path}`;
  } catch {
    return null;
  }
}

export function hasSearchEvidence(evidence: MistralEvidence): boolean {
  return (
    evidence.searchExecuted &&
    evidence.text.length > 0 &&
    evidence.references.some(isRetrievalReference)
  );
}

export function matchingReferences(
  evidence: MistralEvidence,
  url: string
): MistralReference[] {
  const target = normalizePageUrl(url);
  if (!target) return [];
  return evidence.references.filter(
    (reference) => isRetrievalReference(reference) && normalizePageUrl(reference.url) === target
  );
}

export function hasPageEvidence(evidence: MistralEvidence, url: string): boolean {
  return (
    evidence.searchExecuted &&
    evidence.text.length > 0 &&
    matchingReferences(evidence, url).length > 0
  );
}

export function formatSourceLinks(references: MistralReference[]): string {
  if (references.length === 0) return "";
  const lines = references.map((reference) => {
    const escapedTitle = reference.title.replace(/\\/g, "\\\\").replace(/\]/g, "\\]");
    return `- [${escapedTitle}](${reference.url})`;
  });
  return `\n\nSources:\n${lines.join("\n")}`;
}

export interface MistralConversationOptions {
  apiKey: string;
  agentName: string;
  instructions: string;
  inputs: string;
  signal?: AbortSignal | undefined;
  request: (url: string, init: RequestInit) => Promise<Response>;
}

/**
 * Run a Mistral agent conversation with the built-in web_search tool and
 * return the parsed evidence. The temporary agent is always deleted.
 */
export async function runMistralConversation(
  options: MistralConversationOptions
): Promise<MistralEvidence> {
  const { apiKey, agentName, instructions, inputs, signal, request } = options;
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

  const authHeaders = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };

  const createRes = await request("https://api.mistral.ai/v1/agents", {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      model: "mistral-small-latest",
      name: agentName,
      instructions,
      tools: [{ type: "web_search" }],
    }),
  });
  if (!createRes.ok) throw new MistralHttpError(createRes.status);
  const agent = asRecord(await createRes.json());
  const agentId = readString(agent?.id);
  if (!agentId) throw new Error("Mistral agent response has no id");

  try {
    const convRes = await request("https://api.mistral.ai/v1/conversations", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ agent_id: agentId, inputs }),
    });
    if (!convRes.ok) throw new MistralHttpError(convRes.status);
    return parseMistralEvidence(await convRes.json());
  } finally {
    try {
      await request(`https://api.mistral.ai/v1/agents/${encodeURIComponent(agentId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${apiKey}` },
      });
    } catch {
      // Agent cleanup is best effort.
    }
  }
}
