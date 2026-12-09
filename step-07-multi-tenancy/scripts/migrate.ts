// Applies the numbered SQL files in db/migrations/ to a Postgres database, in order,
// and records which ones ran. Run it from the step folder:
//
//   npm run neon:migrate:dev    (your step-07-dev branch, from .env.dev)
//   npm run neon:migrate:step   (the step-07 branch the deployed Worker uses, from .env.step-07)
//
// It runs in Node, never in the Worker: it needs the database owner's connection string
// (MIGRATE_DATABASE_URL, the *direct* one), and the Worker must never hold that.
//
// Small on purpose, so you can read every line: this step is about SQL, and a migration
// framework would hide it.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const DEFAULT_DIR = join(import.meta.dirname, "..", "db", "migrations");

// Only files named like 0001_flat_sales.sql count. The number fixes the order.
const MIGRATION_FILE = /^(\d{4})_[a-z0-9_]+\.sql$/;

// Any fixed number works, as long as nothing else in the database uses it for a lock.
const MIGRATION_LOCK_ID = 5_050_505;

export interface MigrateResult {
  applied: string[];
  skipped: string[];
}

export async function migrate(connectionString: string, dir: string = DEFAULT_DIR): Promise<MigrateResult> {
  const files = (await readdir(dir)).filter((name) => MIGRATION_FILE.test(name)).sort();
  const client = new pg.Client({ connectionString });
  // A dropped connection is logged instead of crashing with an unhandled error event; the
  // query in flight still rejects, so the migration still fails and rolls back.
  client.on("error", (error) => console.error(`migrate: database connection error: ${String(error)}`));
  await client.connect();

  try {
    // Two people (or two terminals) running migrations at once could apply the same file
    // twice. An advisory lock makes the second run wait until the first has finished.
    await client.query("select pg_advisory_lock($1)", [MIGRATION_LOCK_ID]);

    await client.query(`
      create table if not exists schema_migrations (
        name       text primary key,
        checksum   text not null,
        applied_at timestamptz not null default now()
      )`);

    const { rows } = await client.query<{ name: string; checksum: string }>(
      "select name, checksum from schema_migrations",
    );
    const done = new Map(rows.map((row) => [row.name, row.checksum]));
    const result: MigrateResult = { applied: [], skipped: [] };

    for (const name of files) {
      const sql = await readFile(join(dir, name), "utf8");
      const checksum = createHash("sha256").update(sql).digest("hex");

      if (done.has(name)) {
        // An applied migration is history. If its file changed, the databases that already
        // ran it no longer match the file, so stop: write a new migration instead.
        if (done.get(name) !== checksum) {
          throw new Error(
            `${name} was already applied, but the file has changed since. ` +
              "Never edit an applied migration: put the change in a new numbered file.",
          );
        }
        result.skipped.push(name);
        continue;
      }

      // The file and its record go in one transaction, so a failing statement leaves
      // neither half a migration nor a record claiming it ran.
      await client.query("begin");
      try {
        await client.query(sql);
        await client.query("insert into schema_migrations (name, checksum) values ($1, $2)", [name, checksum]);
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw new Error(`${name} failed and was rolled back: ${String(error)}`, { cause: error });
      }
      result.applied.push(name);
    }

    return result;
  } finally {
    // Closing the connection also releases the advisory lock.
    await client.end();
  }
}

// Run directly (npm run db:migrate:*), not when the test setup imports migrate().
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const url = process.env.MIGRATE_DATABASE_URL;
  if (!url) {
    console.error(
      "MIGRATE_DATABASE_URL is not set. Put the branch's direct (non-pooled) connection string " +
        "in .env.dev or .env.step-07 (see .env.example).",
    );
    process.exit(1);
  }
  try {
    const { applied, skipped } = await migrate(url);
    console.log(`Applied ${applied.length} migration(s): ${applied.join(", ") || "none"}`);
    console.log(`Already applied: ${skipped.length}`);
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error));
    process.exit(1);
  }
}
