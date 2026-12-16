import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockValidateUrlForFetchAsync, mockSsrfFetch } = vi.hoisted(() => ({
  mockValidateUrlForFetchAsync: vi.fn(),
  mockSsrfFetch: vi.fn(),
}));

vi.mock("@/lib/validation", () => ({
  validateUrlForFetchAsync: mockValidateUrlForFetchAsync,
}));

vi.mock("@/lib/ssrf-fetch", () => ({
  ssrfFetch: mockSsrfFetch,
}));

import { Logger } from "../lib/log";
import {
  formatSourceLinks,
  hasPageEvidence,
  hasSearchEvidence,
  matchingReferences,
  parseMistralEvidence,
} from "../lib/resolvers/mistral";
import { searchViaMistralWeb } from "../lib/resolvers/query";
import { extractViaMistralBrowser } from "../lib/resolvers/url";

function responseJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mistralResponder(outputs: unknown[]) {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    if (url === "https://api.mistral.ai/v1/agents" && method === "POST") {
      return responseJson({ id: "agent-1" });
    }
    if (url === "https://api.mistral.ai/v1/conversations" && method === "POST") {
      return responseJson({ outputs });
    }
    if (url.startsWith("https://api.mistral.ai/v1/agents/") && method === "DELETE") {
      return responseJson({});
    }
    throw new Error(`Unexpected Mistral request: ${method} ${url}`);
  };
}

const NO_EVIDENCE_OUTPUTS = [
  {
    type: "message.output",
    content: [
      {
        type: "text",
        text:
          "Plausible documentation answer with no retrieved context. " +
          "See [Docs](https://docs.example.org/guide). " +
          "x".repeat(80),
      },
    ],
  },
];

const SEARCH_FIXTURE_OUTPUTS = [
  { type: "tool.execution", name: "web_search" },
  {
    type: "message.output",
    content: [
      { type: "text", text: "Grounded documentation answer about the guide. " + "x".repeat(40) },
      {
        type: "tool_reference",
        tool: "web_search",
        title: "Example Docs",
        url: "https://docs.example.org/guide",
      },
    ],
  },
];

const PAGE_FIXTURE_OUTPUTS = [
  { type: "tool.execution", name: "web_search" },
  {
    type: "message.output",
    content: [
      { type: "text", text: "Extracted page content from the requested URL. " + "y".repeat(40) },
      {
        type: "tool_reference",
        tool: "web_search",
        title: "Requested page",
        url: "https://docs.example.org/guide/",
      },
    ],
  },
];

describe("Mistral retrieval evidence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not treat generated links as retrieval evidence", () => {
    const evidence = parseMistralEvidence({ outputs: NO_EVIDENCE_OUTPUTS });
    expect(evidence.searchExecuted).toBe(false);
    expect(evidence.references).toEqual([]);
    expect(hasSearchEvidence(evidence)).toBe(false);
  });

  it("requires a web_search execution next to structured references", () => {
    const withTool = parseMistralEvidence({ outputs: SEARCH_FIXTURE_OUTPUTS });
    expect(hasSearchEvidence(withTool)).toBe(true);
    expect(formatSourceLinks(withTool.references)).toContain(
      "[Example Docs](https://docs.example.org/guide)"
    );

    const withoutTool = parseMistralEvidence({
      outputs: SEARCH_FIXTURE_OUTPUTS.slice(1),
    });
    expect(hasSearchEvidence(withoutTool)).toBe(false);
  });

  it("matches page evidence only for the requested page", () => {
    const evidence = parseMistralEvidence({ outputs: PAGE_FIXTURE_OUTPUTS });
    expect(hasPageEvidence(evidence, "https://docs.example.org/guide")).toBe(true);
    expect(matchingReferences(evidence, "https://www.docs.example.org/guide")).toHaveLength(1);
    expect(hasPageEvidence(evidence, "https://docs.example.org/other")).toBe(false);
    expect(hasPageEvidence(evidence, "https://unrelated.example.org/guide")).toBe(false);
  });

  it("sends a web_search tool request and rejects a completion without evidence", async () => {
    const fetchMock = vi.fn(mistralResponder(NO_EVIDENCE_OUTPUTS));
    vi.stubGlobal("fetch", fetchMock);

    const result = await searchViaMistralWeb("test query", "test-key", new Logger("error"));

    expect(result).toBeNull();
    const createCall = fetchMock.mock.calls.find(([url]) => url === "https://api.mistral.ai/v1/agents");
    expect(createCall).toBeDefined();
    const body = JSON.parse(String(createCall?.[1]?.body));
    expect(body.tools).toEqual([{ type: "web_search" }]);
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) => String(url).includes("/v1/agents/") && init?.method === "DELETE"
      )
    ).toBe(true);
  });

  it("keeps source attribution on a grounded search fixture", async () => {
    vi.stubGlobal("fetch", vi.fn(mistralResponder(SEARCH_FIXTURE_OUTPUTS)));

    const result = await searchViaMistralWeb("test query", "test-key", new Logger("error"));

    expect(result).not.toBeNull();
    expect(result).toContain("Grounded documentation answer");
    expect(result).toContain("[Example Docs](https://docs.example.org/guide)");
  });

  it("rejects URL evidence for an unrelated page", async () => {
    mockValidateUrlForFetchAsync.mockResolvedValue({ valid: true });
    mockSsrfFetch.mockImplementation(mistralResponder(SEARCH_FIXTURE_OUTPUTS));

    const result = await extractViaMistralBrowser(
      "https://docs.example.org/other",
      "test-key",
      new Logger("error")
    );

    expect(result).toBeNull();
  });

  it("accepts URL evidence for the requested page", async () => {
    mockValidateUrlForFetchAsync.mockResolvedValue({ valid: true });
    mockSsrfFetch.mockImplementation(mistralResponder(PAGE_FIXTURE_OUTPUTS));

    const result = await extractViaMistralBrowser(
      "https://docs.example.org/guide",
      "test-key",
      new Logger("error")
    );

    expect(result).not.toBeNull();
    expect(result).toContain("Extracted page content");
    expect(result).toContain("[Requested page](https://docs.example.org/guide/)");
  });
});
