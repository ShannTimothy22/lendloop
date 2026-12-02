import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Convex functions run in a V8 isolate without Node APIs. edge-runtime is
    // the closest match, so a test fails if a function reaches for a Node API.
    environment: "edge-runtime",
    include: ["convex/**/*.test.ts", "src/**/*.test.ts", "n8n/**/*.test.ts"],
    server: { deps: { inline: ["convex-test"] } },
  },
});
