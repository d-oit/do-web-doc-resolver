import { afterEach, describe, expect, it, vi } from "vitest";
import { ResolutionBudget, hasProviderKey, isPaidProvider, planProviderOrder, providerRequiresKey } from "../lib/routing";

describe("planProviderOrder with mistral key", () => {
  it("keeps duckduckgo as a free fallback when mistral key is set", () => {
    const order = planProviderOrder({
      isUrl: false,
      keys: { MISTRAL_API_KEY: "test-key" },
    });

    expect(order).toContain("duckduckgo");
  });

  it("puts mistral_websearch before other query providers", () => {
    const order = planProviderOrder({
      isUrl: false,
      keys: { MISTRAL_API_KEY: "test-key" },
    });

    expect(order[0]).toBe("mistral_websearch");
  });

  it("includes exa_mcp alongside mistral_websearch", () => {
    const order = planProviderOrder({
      isUrl: false,
      keys: { MISTRAL_API_KEY: "test-key" },
    });

    expect(order).toContain("exa_mcp");
    expect(order).toContain("mistral_websearch");
  });

  it("keeps duckduckgo when no mistral key exists", () => {
    const order = planProviderOrder({ isUrl: false });
    expect(order).toContain("duckduckgo");
  });
});

describe("fallback query providers", () => {
  it("includes wikipedia, brave, and mojeek in the default query cascade", () => {
    const order = planProviderOrder({ isUrl: false });
    expect(order).toContain("wikipedia");
    expect(order).toContain("brave");
    expect(order).toContain("mojeek");
    expect(order.indexOf("wikipedia")).toBeLessThan(order.indexOf("duckduckgo"));
  });

  it("keeps new providers when filtering skipProviders", () => {
    const order = planProviderOrder({
      isUrl: false,
      skipProviders: new Set(["wikipedia"]),
    });
    expect(order).not.toContain("wikipedia");
    expect(order).toContain("brave");
  });

  it("classifies wikipedia as free and brave/mojeek as paid keyed providers", () => {
    expect(isPaidProvider("wikipedia")).toBe(false);
    expect(isPaidProvider("brave")).toBe(true);
    expect(isPaidProvider("mojeek")).toBe(true);
    expect(providerRequiresKey("wikipedia")).toBe(false);
    expect(hasProviderKey("wikipedia")).toBe(true);
    expect(hasProviderKey("brave", {})).toBe(false);
    expect(hasProviderKey("brave", { BRAVE_API_KEY: "key" })).toBe(true);
    expect(hasProviderKey("mojeek", {})).toBe(false);
    expect(hasProviderKey("mojeek", { MOJEEK_API_KEY: "key" })).toBe(true);
  });
});

describe("ResolutionBudget reservations and deadline", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reserves paid and total slots before dispatch", () => {
    const fast = new ResolutionBudget("fast");
    expect(fast.reserve(true)).toBe(true);
    expect(fast.reserve(true)).toBe(false);
    expect(fast.reserve(false)).toBe(true);
    expect(fast.reserve(false)).toBe(false);
    expect(fast.getState()).toMatchObject({
      attempts: 2,
      paidAttempts: 1,
      stopReason: "max_provider_attempts",
    });
    fast.complete(300);
    expect(fast.getState().attempts).toBe(2);
    fast.dispose();

    const free = new ResolutionBudget("free");
    expect(free.reserve(true)).toBe(false);
    expect(free.reserve(false)).toBe(true);
    expect(free.getState()).toMatchObject({
      attempts: 1,
      paidAttempts: 0,
      stopReason: null,
    });
    free.dispose();
  });

  it("tracks wall time separately from provider timings", () => {
    vi.useFakeTimers();
    const budget = new ResolutionBudget("balanced");
    expect(budget.reserve(false)).toBe(true);
    budget.complete(5000);
    budget.complete(4000);
    vi.advanceTimersByTime(250);
    expect(budget.getState().elapsedMs).toBe(250);
    expect(budget.getProviderLatencyMs()).toBe(9000);
    budget.dispose();
  });

  it("aborts the shared signal and sets stopReason at the deadline", () => {
    vi.useFakeTimers();
    const budget = new ResolutionBudget("fast");
    expect(budget.reserve(false)).toBe(true);
    const signal = budget.getSignal();
    vi.advanceTimersByTime(3999);
    expect(signal.aborted).toBe(false);
    expect(budget.hasCapacity()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(signal.aborted).toBe(true);
    expect(budget.getState()).toMatchObject({
      elapsedMs: 4000,
      stopReason: "max_total_latency_ms",
    });
    expect(budget.hasCapacity()).toBe(false);
    expect(budget.remainingMs()).toBe(0);
    budget.dispose();
  });
});
