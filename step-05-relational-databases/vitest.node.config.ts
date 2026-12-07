import { defineConfig } from "vitest/config";

// Tests for the scripts that run in Node, not in the Worker: the migration runner reads
// db/migrations/ from disk, which the Workers runtime can't. They use the same local
// Docker Postgres as the Worker tests (npm run db:test:up), in throwaway databases.
export default defineConfig({
  test: {
    include: ["test/node/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
  },
});
