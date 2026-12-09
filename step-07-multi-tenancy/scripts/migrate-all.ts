// Applies the same numbered migrations (db/migrations/) to EVERY tenant database: the
// shared one, then each dedicated one. Run it from the step folder:
//
//   npm run neon:migrate:all:dev    (the dev databases, from .env.dev)
//   npm run neon:migrate:all:step   (the deployed Worker's databases, from .env.step-07)
//
// Two rules, so no database is ever left behind on an older schema:
// 1. Before it changes anything, it checks that every database the tenants registry
//    names has a connection string in the .env file. If one is missing, it stops.
// 2. It migrates one database at a time and stops at the first failure. Each migration
//    is all-or-nothing (scripts/migrate.ts), and running it again picks up where it stopped.
//
// It prints binding names only, never a connection string.
import { fileURLToPath } from "node:url";
import pg from "pg";
import { SHARED, type TenantDatabase, tenantDatabases } from "./databases.ts";
import { migrate, type MigrateResult } from "./migrate.ts";

// The bindings the shared database's registry routes companies to. Read as the owner,
// which on Neon has BYPASSRLS, so it sees every company's row. Before migration 0009 has
// run there is no registry yet, and so no dedicated company to miss.
export async function registryBindings(sharedOwnerUrl: string): Promise<string[]> {
  const client = new pg.Client({ connectionString: sharedOwnerUrl });
  client.on("error", (error) => console.error(`migrate-all: database connection error: ${String(error)}`));
  await client.connect();
  try {
    const { rows: exists } = await client.query<{ found: boolean }>(
      "select to_regclass('public.tenants') is not null as found",
    );
    if (!exists[0]?.found) return [];
    const { rows } = await client.query<{ binding: string }>(
      "select distinct database_binding as binding from tenants order by 1",
    );
    return rows.map((row) => row.binding);
  } finally {
    await client.end();
  }
}

export interface MigrateAllResult {
  databases: (MigrateResult & { binding: string })[];
}

export async function migrateAll(databases: TenantDatabase[], dir?: string): Promise<MigrateAllResult> {
  const shared = databases.find((db) => db.binding === SHARED);
  if (!shared) throw new Error("The shared database (HYPERDRIVE) is missing from the list.");

  const configured = new Set(databases.map((db) => db.binding));
  const missing = (await registryBindings(shared.ownerUrl)).filter((binding) => !configured.has(binding));
  if (missing.length > 0) {
    throw new Error(
      `The tenants registry routes companies to ${missing.join(", ")}, but your .env file has no ` +
        `${missing.map((b) => `MIGRATE_DATABASE_URL_${b}`).join(", ")}. Nothing was migrated: add it and run again.`,
    );
  }

  const result: MigrateAllResult = { databases: [] };
  for (const db of databases) {
    try {
      result.databases.push({ binding: db.binding, ...(await migrate(db.ownerUrl, dir)) });
    } catch (error) {
      const done = result.databases.map((d) => d.binding).join(", ") || "none";
      throw new Error(
        `${db.binding}: ${error instanceof Error ? error.message : String(error)}\n` +
          `Stopped here. Already migrated in this run: ${done}. Fix the cause and run again.`,
        { cause: error },
      );
    }
  }
  return result;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const { databases } = await migrateAll(tenantDatabases());
    for (const db of databases) {
      console.log(
        `${db.binding}: applied ${db.applied.length} (${db.applied.join(", ") || "none"}), already applied ${db.skipped.length}`,
      );
    }
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error));
    process.exit(1);
  }
}
