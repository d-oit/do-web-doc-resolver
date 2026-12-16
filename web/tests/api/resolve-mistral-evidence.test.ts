import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { saveMock } = vi.hoisted(() => ({
  saveMock: vi.fn(),
}));

vi.mock("../../lib/rate-limit", () => ({
  enforceRateLimit: vi.fn().mockResolvedValue({
    allowed: true,
    remaining: 10,
    resetAt: Date.now() + 60_000,
  }),
  getClientIdentifier: vi.fn().mockReturnValue("test-ip"),
}));

vi.mock("../../lib/records", () => ({
  save: saveMock,
}));

import { POST } from "../../app/api/resolve/route";
import * as cache from "../../lib/cache";
import { createSessionToken, SESSION_COOKIE } from "../../lib/session";

function responseJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function request(body: unknown, token?: string): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.cookie = `${SESSION_COOKIE}=${token}`;
  return new NextRequest("http://localhost/api/resolve", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

const GENERATED_TEXT = "Plausible generated answer without retrieval " + "z".repeat(120);

describe("Mistral retrieval evidence in the resolve cascade", () => {
  beforeEach(() => {
    cache.clear();
    saveMock.mockClear();
    vi.stubEnv("MISTRAL_API_KEY", "test-mistral");
    vi.stubEnv("EXA_API_KEY", "");
    vi.stubEnv("SERPER_API_KEY", "");
    vi.stubEnv("TAVILY_API_KEY", "");
    vi.stubEnv("BRAVE_API_KEY", "");
    vi.stubEnv("MOJEEK_API_KEY", "");
    vi.stubEnv("FIRECRAWL_API_KEY", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("skips an ungrounded completion, falls back, and does not cache it", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      if (url === "https://api.mistral.ai/v1/agents" && method === "POST") {
        return responseJson({ id: "agent-1" });
      }
      if (url === "https://api.mistral.ai/v1/conversations" && method === "POST") {
        return responseJson({
          outputs: [
            {
              type: "message.output",
              content: [{ type: "text", text: GENERATED_TEXT }],
            },
          ],
        });
      }
      if (url.startsWith("https://api.mistral.ai/v1/agents/") && method === "DELETE") {
        return responseJson({});
      }
      if (url.startsWith("https://en.wikipedia.org/w/api.php")) {
        return responseJson({
          query: {
            search: [
              {
                title: "Rust (programming language)",
                snippet:
                  "Rust is a general-purpose programming language emphasizing performance, type safety, and concurrency. It prevents memory errors without a garbage collector and supports safe systems programming.",
              },
              {
                title: "Cargo (software)",
                snippet:
                  "Cargo is the Rust package manager and build system used to manage dependencies, compile crates, run tests, and publish packages to crates.io for the Rust community.",
              },
              {
                title: "Ownership (programming)",
                snippet:
                  "Ownership is Rust's central model for memory management. It enforces strict rules at compile time so references stay valid without runtime overhead.",
              },
            ],
          },
        });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { token } = createSessionToken();
    const body = {
      query: "Rust programming language",
      providers: ["mistral_websearch", "wikipedia"],
      profile: "balanced",
      maxChars: 500,
    };

    const firstResponse = await POST(request(body, token));
    const first = await firstResponse.json();

    expect(firstResponse.status).toBe(200);
    expect(first.provider).toBe("wikipedia");
    expect(first.markdown).toContain("Rust (programming language)");
    expect(first.markdown).not.toContain("Plausible generated answer");
    const saved = saveMock.mock.calls.at(-1)?.[1] as { content: string; source: string };
    expect(saved.content).toBe(first.markdown);
    expect(saved.source).toBe("wikipedia");
    expect(
      fetchMock.mock.calls.filter(([url]) => url === "https://api.mistral.ai/v1/conversations")
    ).toHaveLength(1);

    const secondResponse = await POST(request(body, token));
    const second = await secondResponse.json();

    expect(secondResponse.status).toBe(200);
    expect(second.cache_hit).toBe(true);
    expect(second.provider).toBe("wikipedia");
    expect(second.markdown).toBe(first.markdown);
    expect(second.markdown).not.toContain("Plausible generated answer");
    expect(
      fetchMock.mock.calls.filter(([url]) => url === "https://api.mistral.ai/v1/conversations")
    ).toHaveLength(1);
  });
});
