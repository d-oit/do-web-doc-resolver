import { describe, expect, it, beforeEach } from "vitest";
import {
  get,
  set,
  clear,
  stats,
  configure,
  size,
  type CacheKeyDescriptor,
} from "../lib/cache";

function key(overrides: Partial<CacheKeyDescriptor> = {}): CacheKeyDescriptor {
  return {
    sessionId: "session-a",
    input: "test-input",
    mode: "query",
    providers: ["duckduckgo"],
    profile: "balanced",
    deepResearch: false,
    maxChars: 8000,
    ...overrides,
  };
}

describe("cache", () => {
  beforeEach(() => {
    clear();
  });

  describe("get/set", () => {
    it("stores and retrieves values", async () => {
      await set(key(), { data: "test" });
      const result = await get(key());
      expect(result).toEqual({ data: "test" });
    });

    it("returns null for missing keys", async () => {
      const result = await get(key({ input: "missing" }));
      expect(result).toBeNull();
    });

    it("respects TTL", async () => {
      await set(key({ input: "test" }), { data: "test" }, 10); // 10ms TTL

      // Wait for expiry
      await new Promise<void>((resolve) => setTimeout(resolve, 20));

      const result = await get(key({ input: "test" }));
      expect(result).toBeNull();
    });
  });

  describe("scoping", () => {
    it("misses when any descriptor field differs", async () => {
      await set(key(), "value");

      expect(await get(key())).toBe("value");
      const variants: Partial<CacheKeyDescriptor>[] = [
        { sessionId: "session-b" },
        { input: "other-input" },
        { mode: "url" },
        { providers: ["serper"] },
        { profile: "quality" },
        { deepResearch: true },
        { maxChars: 500 },
      ];
      for (const variant of variants) {
        expect(await get(key(variant))).toBeNull();
      }
    });

    it("treats provider order as part of the key", async () => {
      await set(key({ providers: ["duckduckgo", "serper"] }), "value");

      expect(await get(key({ providers: ["serper", "duckduckgo"] }))).toBeNull();
      expect(await get(key({ providers: ["duckduckgo", "serper"] }))).toBe("value");
    });

    it("ignores extra properties such as credentials", async () => {
      const withSecret: CacheKeyDescriptor & { apiKey: string } = {
        ...key(),
        apiKey: "sk-secret-value",
      };
      await set(withSecret, "value");

      expect(await get(key())).toBe("value");
    });

    it("requires a session id", async () => {
      await expect(get(key({ sessionId: "" }))).rejects.toThrow("session id");
    });
  });

  describe("LRU eviction", () => {
    it("evicts old entries when max size reached", async () => {
      configure({ maxSize: 3 });

      await set(key({ input: "a" }), 1);
      await set(key({ input: "b" }), 2);
      await set(key({ input: "c" }), 3);
      await set(key({ input: "d" }), 4); // Should evict 'a'

      expect(size()).toBe(3);
      expect(await get(key({ input: "a" }))).toBeNull();
      expect(await get(key({ input: "d" }))).toBe(4);
    });

    it("updates access order on get", async () => {
      configure({ maxSize: 3 });

      await set(key({ input: "a" }), 1);
      await set(key({ input: "b" }), 2);
      await set(key({ input: "c" }), 3);

      // Access 'a' to make it recently used
      await get(key({ input: "a" }));

      // Add new entry - should evict 'b' (oldest), not 'a'
      await set(key({ input: "d" }), 4);

      expect(await get(key({ input: "a" }))).toBe(1);
      expect(await get(key({ input: "b" }))).toBeNull();
    });
  });

  describe("stats", () => {
    it("tracks hits and misses", async () => {
      await set(key({ input: "test" }), "data");

      await get(key({ input: "test" })); // hit
      await get(key({ input: "missing" })); // miss

      const s = stats();
      expect(s.hits).toBe(1);
      expect(s.misses).toBe(1);
      expect(s.hitRate).toBe(0.5);
    });
  });

  describe("clear", () => {
    it("clears all entries", async () => {
      await set(key({ input: "a" }), 1);
      await set(key({ input: "b" }), 2);

      clear();

      expect(size()).toBe(0);
      const s = stats();
      expect(s.hits).toBe(0);
      expect(s.misses).toBe(0);
    });
  });
});
