import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The D1 migrations, read here in Node and handed to the tests as a binding, so
// test/setup.ts can apply them to the test's own local copy of the auth database.
const migrations = await readD1Migrations("./migrations");

// Runs the tests inside the real Workers runtime (workerd), configured from the
// same wrangler.jsonc the Worker deploys with, so tests see what production sees.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: migrations,
          // Test-only values, never the ones in .dev.vars. The test requests go to
          // http://localhost/mcp, so that is the server's address here.
          BETTER_AUTH_URL: "http://localhost",
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/setup.ts"],
    // The first run bundles the agents package for the Workers runtime, which can
    // take longer than Vitest's default 5 seconds.
    testTimeout: 30_000,
  },
});
