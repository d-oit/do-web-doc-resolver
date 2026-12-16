import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../lib/log";
import { queryProviders } from "../lib/resolvers/index";
import { searchViaSerper } from "../lib/resolvers/query";

describe("provider deadline propagation", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("aborts stalled response body consumption when the shared signal aborts", async () => {
    const log = new Logger("error");
    let capturedSignal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        capturedSignal = init?.signal ?? undefined;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"organic":['));
            capturedSignal?.addEventListener("abort", () => {
              controller.error(new DOMException("Aborted", "AbortError"));
            });
          },
        });
        return Promise.resolve(
          new Response(body, {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        );
      })
    );

    const controller = new AbortController();
    const pending = searchViaSerper("stalled body query", "test-key", log, 8000, controller.signal);
    await Promise.resolve();
    controller.abort();

    await expect(pending).resolves.toBeNull();
    expect(capturedSignal?.aborted).toBe(true);
  });

  it("does not start the second leg of a compound provider after abort", async () => {
    const log = new Logger("error");
    const controller = new AbortController();
    const fetchMock = vi.fn(async () => {
      controller.abort();
      return new Response("", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const duckduckgo = queryProviders.duckduckgo;
    expect(duckduckgo).toBeDefined();
    if (!duckduckgo) throw new Error("duckduckgo provider missing");
    const result = await duckduckgo("compound query", {}, log, 8000, controller.signal);

    expect(result).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
