import { describe, expect, it } from "vitest";
import { hasProviderKey, isPaidProvider, planProviderOrder, providerRequiresKey } from "../lib/routing";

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
