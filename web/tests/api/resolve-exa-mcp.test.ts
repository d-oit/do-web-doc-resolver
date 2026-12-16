import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { acceptableContent } from "../helpers/acceptable-content";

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

function request(body: unknown, token: string): NextRequest {
  return new NextRequest("http://localhost/api/resolve", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: `${SESSION_COOKIE}=${token}`,
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/resolve with a JSON Exa MCP response", () => {
  beforeEach(() => {
    cache.clear();
    vi.stubEnv("MISTRAL_API_KEY", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("uses the JSON result and does not start a fallback provider", async () => {
    const query = "exa mcp json fallback";
    const firstBlock = acceptableContent("exa mcp json fallback", query);
    const secondBlock = "Second Exa MCP text block for the final Markdown.";
    const mcpMessage = {
      jsonrpc: "2.0",
      id: 1,
      result: {
        content: [
          { type: "image", data: "non-text first block" },
          { type: "text", text: firstBlock },
          { type: "text", text: secondBlock },
        ],
      },
    };
    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url === "https://mcp.exa.ai/mcp") {
        return new Response(JSON.stringify(mcpMessage), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected fallback request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const { token } = createSessionToken();
    const body = {
      query,
      providers: ["exa_mcp", "duckduckgo"],
      profile: "free",
      maxChars: 8000,
    };

    const response = await POST(request(body, token));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.provider).toBe("exa_mcp");
    expect(data.fallback).toBe(false);
    expect(data.cache_hit).toBe(false);
    expect(data.quality.acceptable).toBe(true);
    expect(data.markdown).toContain(firstBlock);
    expect(data.markdown).toContain(secondBlock);
    expect(requestedUrls).toEqual(["https://mcp.exa.ai/mcp"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const cachedResponse = await POST(request(body, token));
    const cached = await cachedResponse.json();
    expect(cachedResponse.status).toBe(200);
    expect(cached.cache_hit).toBe(true);
    expect(cached.provider).toBe("exa_mcp");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
