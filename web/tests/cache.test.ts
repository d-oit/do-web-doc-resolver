import { describe, expect, it, beforeEach } from "vitest";
import {
  CACHE_DESCRIPTOR_VERSION,
  ResolutionCacheDescriptor,
  clear,
  clearSession,
  configure,
  createResolutionDescriptor,
  get,
  set,
  size,
  stats,
} from "../lib/cache";

describe("cache", () => {
  beforeEach(() => {
    clear();
  });

  describe("get/set", () => {
    it("stores and retrieves values", async () => {
      await set("test-input", "test-source", { data: "test" });
      const result = await get("test-input", "test-source");
      expect(result).toEqual({ data: "test" });
    });

    it("returns null for missing keys", async () => {
      const result = await get("missing", "missing");
      expect(result).toBeNull();
    });

    it("respects TTL", async () => {
      await set("test", "source", { data: "test" }, 10); // 10ms TTL

      // Wait for expiry
      await new Promise<void>((resolve) => setTimeout(resolve, 20));

      const result = await get("test", "source");
      expect(result).toBeNull();
    });
  });

  describe("LRU eviction", () => {
    it("evicts old entries when max size reached", async () => {
      configure({ maxSize: 3 });

      await set("a", "source", 1);
      await set("b", "source", 2);
      await set("c", "source", 3);
      await set("d", "source", 4); // Should evict 'a'

      expect(size()).toBe(3);
      expect(await get("a", "source")).toBeNull();
      expect(await get("d", "source")).toBe(4);
    });

    it("updates access order on get", async () => {
      configure({ maxSize: 3 });

      await set("a", "source", 1);
      await set("b", "source", 2);
      await set("c", "source", 3);

      // Access 'a' to make it recently used
      await get("a", "source");

      // Add new entry - should evict 'b' (oldest), not 'a'
      await set("d", "source", 4);

      expect(await get("a", "source")).toBe(1);
      expect(await get("b", "source")).toBeNull();
    });
  });

  describe("stats", () => {
    it("tracks hits and misses", async () => {
      await set("test", "source", "data");

      await get("test", "source"); // hit
      await get("missing", "source"); // miss

      const s = stats();
      expect(s.hits).toBe(1);
      expect(s.misses).toBe(1);
      expect(s.hitRate).toBe(0.5);
    });
  });

  describe("clear", () => {
    it("clears all entries", async () => {
      await set("a", "source", 1);
      await set("b", "source", 2);

      clear();

      expect(size()).toBe(0);
      const s = stats();
      expect(s.hits).toBe(0);
      expect(s.misses).toBe(0);
    });
  });

  describe("clearSession", () => {
    function descriptorFor(sessionId: string, input: string): ResolutionCacheDescriptor {
      return createResolutionDescriptor({
        sessionId,
        input,
        mode: "query",
        providers: ["serper"],
        profile: "balanced",
        deepResearch: false,
        maxChars: 500,
      });
    }

    it("removes only the requested session's entries", async () => {
      const first = descriptorFor("session-a", "first query");
      const second = descriptorFor("session-a", "second query");
      const other = descriptorFor("session-b", "first query");

      await set(first, { markdown: "first" });
      await set(second, { markdown: "second" });
      await set(other, { markdown: "other" });

      expect(clearSession("session-a")).toBe(2);
      expect(await get(first)).toBeNull();
      expect(await get(second)).toBeNull();
      expect(await get(other)).toEqual({ markdown: "other" });
      expect(size()).toBe(1);
    });

    it("leaves legacy unscoped entries in place", async () => {
      await set("legacy-input", "query", { markdown: "legacy" });
      await set(descriptorFor("session-a", "scoped query"), { markdown: "scoped" });

      expect(clearSession("session-a")).toBe(1);
      expect(await get("legacy-input", "query")).toEqual({ markdown: "legacy" });
      expect(size()).toBe(1);
    });

    it("returns zero when the session has no entries", async () => {
      await set(descriptorFor("session-a", "scoped query"), { markdown: "scoped" });

      expect(clearSession("session-b")).toBe(0);
      expect(size()).toBe(1);
    });

    it("returns zero for an empty session id", async () => {
      await set(descriptorFor("session-a", "scoped query"), { markdown: "scoped" });

      expect(clearSession("")).toBe(0);
      expect(size()).toBe(1);
    });

    it("keeps LRU order after clearing a session", async () => {
      configure({ maxSize: 3 });
      const first = descriptorFor("session-a", "first query");
      const second = descriptorFor("session-a", "second query");
      const oldest = descriptorFor("session-b", "oldest query");

      await set(first, { markdown: "first" });
      await set(second, { markdown: "second" });
      await set(oldest, { markdown: "oldest" });

      expect(clearSession("session-a")).toBe(2);
      expect(size()).toBe(1);

      await set(descriptorFor("session-b", "second query"), { markdown: "second" });
      await set(descriptorFor("session-b", "third query"), { markdown: "third" });
      await set(descriptorFor("session-b", "fourth query"), { markdown: "fourth" });

      expect(size()).toBe(3);
      expect(await get(oldest)).toBeNull();
      expect(await get(descriptorFor("session-b", "fourth query"))).toEqual({
        markdown: "fourth",
      });
    });

    it("does not reset global hit and miss counters", async () => {
      const scoped = descriptorFor("session-a", "scoped query");
      await set(scoped, { markdown: "scoped" });
      await get(scoped); // hit
      await get(descriptorFor("session-b", "missing query")); // miss
      const before = stats();

      clearSession("session-a");

      const after = stats();
      expect(after.hits).toBe(before.hits);
      expect(after.misses).toBe(before.misses);
    });
  });
});

describe("resolution cache descriptors", () => {
  const base: Omit<ResolutionCacheDescriptor, "version"> = {
    sessionId: "session-a",
    input: "cache scope query",
    mode: "query",
    providers: ["serper"],
    profile: "balanced",
    deepResearch: false,
    maxChars: 500,
  };

  beforeEach(() => {
    clear();
  });

  it("adds the current descriptor version", () => {
    expect(createResolutionDescriptor(base).version).toBe(CACHE_DESCRIPTOR_VERSION);
  });

  it("hits only for the same descriptor", async () => {
    const descriptor = createResolutionDescriptor(base);

    await set(descriptor, { markdown: "result" });

    expect(await get(descriptor)).toEqual({ markdown: "result" });
  });

  it("canonicalizes descriptor property order", async () => {
    const descriptor = createResolutionDescriptor(base);
    await set(descriptor, { markdown: "result" });

    const reordered: ResolutionCacheDescriptor = {
      maxChars: descriptor.maxChars,
      deepResearch: descriptor.deepResearch,
      profile: descriptor.profile,
      providers: descriptor.providers,
      mode: descriptor.mode,
      input: descriptor.input,
      sessionId: descriptor.sessionId,
      version: descriptor.version,
    };

    expect(await get(reordered)).toEqual({ markdown: "result" });
  });

  const changes: Array<[string, Partial<Omit<ResolutionCacheDescriptor, "version">>]> = [
    ["session", { sessionId: "session-b" }],
    ["input", { input: "another query" }],
    ["mode", { mode: "url" }],
    ["providers", { providers: ["tavily"] }],
    ["provider order", { providers: ["tavily", "serper"] }],
    ["profile", { profile: "fast" }],
    ["deep research", { deepResearch: true }],
    ["max chars", { maxChars: 600 }],
  ];

  it.each(changes)("misses when %s changes", async (_label, change) => {
    await set(createResolutionDescriptor(base), { markdown: "result" });

    expect(await get(createResolutionDescriptor({ ...base, ...change }))).toBeNull();
  });
});