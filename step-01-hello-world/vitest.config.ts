import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd), configured from the
// same wrangler.jsonc the Worker deploys with, so tests see what production sees.
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
  test: {
    include: ["test/**/*.test.ts"],
    // The first run bundles the agents package for the Workers runtime, which can
    // take longer than Vitest's default 5 seconds.
    testTimeout: 30_000,
  },
});
