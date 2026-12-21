import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tenantDatabases } from "../../scripts/databases.js";
import { migrateAll } from "../../scripts/migrate-all.js";
import { TEST_DATABASE_URL } from "../test-database.js";

// migrate-all against two brand-new databases on the local Docker Postgres: one plays the
// shared database, the other a dedicated one. Fixture migrations, so the tests don't depend
// on the real ones. As the superuser, which bypasses row-level security like neondb_owner.

let dir: string;
const names: string[] = [];

async function admin<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

async function newDatabase(): Promise<string> {
  const name = `migrate_all_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  await admin(TEST_DATABASE_URL, (client) => client.query(`create database ${name}`));
  names.push(name);
  return TEST_DATABASE_URL.replace(/\/[^/]+$/, `/${name}`);
}

async function tables(url: string): Promise<string[]> {
  return admin(url, async (client) =>
    (await client.query<{ t: string }>("select tablename as t from pg_tables where schemaname = 'public' order by 1")).rows.map(
      (row) => row.t,
    ),
  );
}

const REGISTRY = `create table tenants (org_id text primary key, tier text not null, database_binding text not null);`;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "migrate-all-"));
  await writeFile(join(dir, "0001_registry.sql"), REGISTRY);
  await writeFile(join(dir, "0002_people.sql"), "create table people (id int primary key);");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  for (const name of names.splice(0)) {
    await admin(TEST_DATABASE_URL, (client) => client.query(`drop database if exists ${name} with (force)`));
  }
});

describe("migrate-all", () => {
  it("applies the same migrations to the shared database and every dedicated one", async () => {
    const shared = await newDatabase();
    const dedicated = await newDatabase();
    const { databases } = await migrateAll(
      [
        { binding: "HYPERDRIVE", ownerUrl: shared },
        { binding: "HYPERDRIVE_ENTERPRISE", ownerUrl: dedicated },
      ],
      dir,
    );
    expect(databases.map((d) => [d.binding, d.applied])).toEqual([
      ["HYPERDRIVE", ["0001_registry.sql", "0002_people.sql"]],
      ["HYPERDRIVE_ENTERPRISE", ["0001_registry.sql", "0002_people.sql"]],
    ]);
    expect(await tables(dedicated)).toEqual(await tables(shared));
  });

  it("refuses to run at all when the registry names a database the .env file doesn't list", async () => {
    const shared = await newDatabase();
    // The shared database already has the registry, with a company on HYPERDRIVE_ENTERPRISE.
    await admin(shared, async (client) => {
      await client.query(REGISTRY);
      await client.query("insert into tenants values ('acme', 'dedicated', 'HYPERDRIVE_ENTERPRISE')");
    });

    await expect(migrateAll([{ binding: "HYPERDRIVE", ownerUrl: shared }], dir)).rejects.toThrow(
      /MIGRATE_DATABASE_URL_HYPERDRIVE_ENTERPRISE.*Nothing was migrated/s,
    );
    // Not even the shared database was touched.
    expect(await tables(shared)).toEqual(["tenants"]);
  });

  it("stops at the first database that fails, and says which ones it already migrated", async () => {
    const shared = await newDatabase();
    const broken = await newDatabase();
    const after = await newDatabase();
    // A table the second migration would create already exists there, so it fails.
    await admin(broken, (client) => client.query("create table people (id int primary key)"));

    await expect(
      migrateAll(
        [
          { binding: "HYPERDRIVE", ownerUrl: shared },
          { binding: "HYPERDRIVE_BROKEN", ownerUrl: broken },
          { binding: "HYPERDRIVE_LATER", ownerUrl: after },
        ],
        dir,
      ),
    ).rejects.toThrow(/HYPERDRIVE_BROKEN:.*Already migrated in this run: HYPERDRIVE\./s);
    expect(await tables(after)).toEqual([]);
  });
});

describe("the list of tenant databases from the .env file", () => {
  it("puts the shared database first, then the dedicated ones by name, and ignores other variables", () => {
    const list = tenantDatabases({
      MIGRATE_DATABASE_URL: "postgres://shared",
      MIGRATE_DATABASE_URL_HYPERDRIVE_ZETA: "postgres://zeta",
      MIGRATE_DATABASE_URL_HYPERDRIVE_ENTERPRISE: "postgres://enterprise",
      MIGRATE_DATABASE_URL_SOMETHING_ELSE: "postgres://ignored",
      CONNECTOR_PASSWORD: "not-a-database",
    });
    expect(list.map((db) => db.binding)).toEqual(["HYPERDRIVE", "HYPERDRIVE_ENTERPRISE", "HYPERDRIVE_ZETA"]);
  });

  it("needs the shared database", () => {
    expect(() => tenantDatabases({ MIGRATE_DATABASE_URL_HYPERDRIVE_ENTERPRISE: "postgres://x" })).toThrow(
      /MIGRATE_DATABASE_URL is not set/,
    );
  });
});
