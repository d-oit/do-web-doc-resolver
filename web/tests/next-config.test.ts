import { describe, expect, it } from "vitest";
import { validateUrl } from "../lib/validation";
import nextConfig from "../next.config.mjs";

describe("next.config image allowlist", () => {
  const patterns = nextConfig.images?.remotePatterns ?? [];

  it("contains no wildcard hostnames", () => {
    for (const pattern of patterns) {
      expect(pattern.hostname).not.toBe("**");
      expect(pattern.hostname).not.toContain("*");
    }
  });

  it("allows only HTTPS remote hosts", () => {
    for (const pattern of patterns) {
      expect(pattern.protocol).toBe("https");
    }
  });

  it("only allows hosts that pass SSRF validation", () => {
    for (const pattern of patterns) {
      const { valid } = validateUrl(`${pattern.protocol}://${pattern.hostname}/`);
      expect(valid).toBe(true);
    }
  });

  it("keeps remote image optimization disabled", () => {
    expect(patterns).toEqual([]);
  });
});
