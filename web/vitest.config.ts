import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    alias: {
      "@": import.meta.dirname,
    },
    globals: true,
    environment: "node",
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/e2e/**", "node_modules/**"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      exclude: ["node_modules/**", "tests/**"],
      // Per-file floors for security-critical modules (issue #729): they lock
      // in current coverage and block regressions instead of imposing a
      // blanket repo-wide threshold. Raise them when coverage improves.
      thresholds: {
        // URL detection / mode routing.
        "lib/is-url.ts": { lines: 100, branches: 100 },
        // SSRF-pinned outbound connections.
        "lib/ssrf-fetch.ts": { lines: 77, branches: 68, functions: 78 },
        // Records/history authorization and session isolation.
        "lib/records.ts": { lines: 82, branches: 73 },
        "lib/session.ts": { lines: 95, branches: 85 },
        "app/api/records/route.ts": { lines: 95, branches: 80 },
        "app/api/history/route.ts": { lines: 72, branches: 50 },
        // Distributed rate-limit semantics.
        "lib/rate-limit.ts": { lines: 86, branches: 73 },
        // Response-size limits.
        "lib/body-limit.ts": { lines: 91, branches: 76 },
      },
    },
  },
});