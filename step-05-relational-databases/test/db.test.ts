import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db/client.js";

// These run inside the Workers runtime, like production, against the run's own Postgres
// (test/global-setup.ts), so they prove pg really connects from a Worker.

describe("withDb", () => {
  it("connects from the Worker and runs a query", async () => {
    const value = await withDb(env, async (db) => {
      const { rows } = await db.query<{ answer: number }>("select 41 + 1 as answer");
      return rows[0]?.answer;
    });
    expect(value).toBe(42);
  });

  it("sees the schema the migration runner created", async () => {
    const exists = await withDb(env, async (db) => {
      const { rows } = await db.query<{ table: string | null }>("select to_regclass('public.schema_migrations') as table");
      return rows[0]?.table;
    });
    expect(exists).toBe("schema_migrations");
  });

  it("turns a dropped connection into a rejected promise, not a crash", async () => {
    // The server ends this connection from its side mid-request, the way a Neon compute
    // scaling to zero would. The error listener in withDb keeps the "error" event from
    // crashing the request (Vitest would fail the run on an unhandled error), and the
    // caller gets an ordinary rejection it can turn into a tool error.
    await expect(
      withDb(env, (db) => db.query("select pg_terminate_backend(pg_backend_pid())")),
    ).rejects.toThrow();
  });

  it("rejects cleanly when the database can't be reached", async () => {
    // Port 1 has no Postgres behind it.
    await expect(
      withDb({ DATABASE_URL: "postgres://nobody:nothing@localhost:1/none" }, async () => "unreachable"),
    ).rejects.toThrow();
  });
});
