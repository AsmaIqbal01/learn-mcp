import { defineConfig } from "vitest/config";

// Tests for the scripts that run in Node, not in the Worker: the migration runner reads
// db/migrations/ from disk, which the Workers runtime can't. They use the same local
// Docker Postgres as the Worker tests (npm run db:test:up), in throwaway databases.
export default defineConfig({
  test: {
    include: ["test/node/**/*.test.ts"],
    environment: "node",
    // One file at a time: each creates and drops databases on the same small Postgres,
    // and doing that in parallel on a busy machine is slow for no gain.
    fileParallelism: false,
    // Creating a database and applying every migration happens in setup hooks.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
