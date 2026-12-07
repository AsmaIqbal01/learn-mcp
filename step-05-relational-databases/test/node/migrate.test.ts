import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate } from "../../scripts/migrate.js";
import { TEST_DATABASE_URL } from "../test-database.js";

// Each test gets a brand-new database on the local Docker Postgres and a folder of
// fixture migrations, so it can't depend on, or disturb, the Worker tests' database.

let dir: string;
let dbName: string;
let dbUrl: string;

async function admin<T>(work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

async function query<T extends pg.QueryResultRow>(sql: string): Promise<T[]> {
  const client = new pg.Client({ connectionString: dbUrl });
  await client.connect();
  try {
    return (await client.query<T>(sql)).rows;
  } finally {
    await client.end();
  }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "migrations-"));
  dbName = `migrate_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  await admin((client) => client.query(`create database ${dbName}`));
  dbUrl = TEST_DATABASE_URL.replace(/\/[^/]+$/, `/${dbName}`);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  await admin((client) => client.query(`drop database if exists ${dbName} with (force)`));
});

describe("the migration runner", () => {
  it("applies files in numeric order, once", async () => {
    await writeFile(join(dir, "0002_add_email.sql"), "alter table people add column email text;");
    await writeFile(join(dir, "0001_people.sql"), "create table people (id int primary key, name text not null);");
    await writeFile(join(dir, "notes.txt"), "not a migration");

    expect(await migrate(dbUrl, dir)).toEqual({ applied: ["0001_people.sql", "0002_add_email.sql"], skipped: [] });
    expect(await migrate(dbUrl, dir)).toEqual({ applied: [], skipped: ["0001_people.sql", "0002_add_email.sql"] });

    const recorded = await query<{ name: string }>("select name from schema_migrations order by name");
    expect(recorded.map((row) => row.name)).toEqual(["0001_people.sql", "0002_add_email.sql"]);
  });

  it("rolls a failing migration back completely", async () => {
    await writeFile(join(dir, "0001_people.sql"), "create table people (id int primary key);");
    await writeFile(join(dir, "0002_broken.sql"), "create table pets (id int primary key); select * from no_such_table;");

    await expect(migrate(dbUrl, dir)).rejects.toThrow(/0002_broken\.sql failed and was rolled back/);

    const recorded = await query<{ name: string }>("select name from schema_migrations");
    expect(recorded.map((row) => row.name)).toEqual(["0001_people.sql"]);
    const pets = await query<{ table: string | null }>("select to_regclass('public.pets') as table");
    expect(pets[0]?.table).toBeNull();
  });

  it("refuses to run when an applied migration was edited", async () => {
    await writeFile(join(dir, "0001_people.sql"), "create table people (id int primary key);");
    await migrate(dbUrl, dir);

    await writeFile(join(dir, "0001_people.sql"), "create table people (id bigint primary key);");
    await expect(migrate(dbUrl, dir)).rejects.toThrow(/already applied, but the file has changed/);
  });
});
