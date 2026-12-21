import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { TEST_CONNECTOR_URL, TEST_DEDICATED_CONNECTOR_URL } from "./test/test-database.js";

// The D1 migrations, read here in Node and handed to the tests as a binding, so
// test/setup.ts can apply them to the test's own local copy of the auth database.
const migrations = await readD1Migrations("./migrations");

// The policy documents (policies/<set>/*.md), read here in Node for the same reason: the
// tests run in the Workers runtime, which can't read files from disk.
const policies: Record<string, Record<string, string>> = {};
for (const set of await readdir("./policies")) {
  policies[set] = {};
  for (const file of (await readdir(join("./policies", set))).filter((name) => name.endsWith(".md")).sort()) {
    policies[set][file] = await readFile(join("./policies", set, file), "utf8");
  }
}

// The HYPERDRIVE binding (cloudflare.config.ts), pointed at the local Docker Postgres the run
// owns (test/global-setup.ts) and logged in as the connector role, as the deployed Worker
// is. This is the variable local dev reads too. It is set here, unconditionally, so a
// value left in your shell can never point the tests at a Neon branch.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = TEST_CONNECTOR_URL;
// The enterprise tier's binding, pointed at the local stand-in for its dedicated database.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE = TEST_DEDICATED_CONNECTOR_URL;

// Runs the tests inside the real Workers runtime (workerd), configured from the
// same cloudflare.config.ts the Worker deploys with, so tests see what production sees.
export default defineConfig({
  plugins: [
    cloudflareTest({
      // Reads cloudflare.config.ts, the same config the Worker deploys with.
      config: true,
      // No remote bindings: the AI binding (cloudflare.config.ts) would otherwise reach Workers
      // AI on Cloudflare, which needs a login and the network. The tests embed with the
      // test embedder instead (EMBEDDINGS below), so CI runs with no Cloudflare account.
      remoteBindings: false,
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: migrations,
          TEST_POLICIES: policies,
          // src/retrieval/embed.ts uses the test embedder, never bge-m3.
          EMBEDDINGS: "test",
          // Test-only values, never the ones in .dev.vars. The test requests go to
          // http://localhost/mcp, so that is the server's address here.
          BETTER_AUTH_URL: "http://localhost",
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
        },
      },
    }),
  ],
  test: {
    // test/node/ holds tests of the Node scripts (the migration runner), which read
    // files from disk; vitest.node.config.ts runs those in Node instead.
    include: ["test/**/*.test.ts"],
    exclude: ["test/node/**"],
    // Runs once, in Node, before any test: wipes and migrates the test Postgres.
    globalSetup: ["./test/global-setup.ts"],
    setupFiles: ["./test/setup.ts"],
    // The first run bundles the agents package for the Workers runtime, which can
    // take longer than Vitest's default 5 seconds.
    testTimeout: 30_000,
    // Setup hooks sign up users (a deliberately slow password hash each) and seed whole
    // companies of sales data, which takes longer than Vitest's default 10 seconds. From
    // step 8 they also embed and load policies, into a table with an HNSW index (migration
    // 0013): the heaviest files (test/search.test.ts, the tenancy files) passed 30 seconds
    // on a busy machine, so setup gets two minutes. A test itself still gets 30 seconds.
    hookTimeout: 120_000,
  },
});
