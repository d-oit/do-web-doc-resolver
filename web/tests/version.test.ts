import { describe, expect, it } from "vitest";
import pkg from "../package.json";
import { APP_VERSION } from "../lib/version";

describe("app version", () => {
  it("comes from the web package manifest, not a hardcoded copy", () => {
    expect(APP_VERSION).toBe(pkg.version);
  });

  it("is a release version the UI can display", () => {
    expect(APP_VERSION).toMatch(/^v?\d+\.\d+\.\d+/);
  });
});
