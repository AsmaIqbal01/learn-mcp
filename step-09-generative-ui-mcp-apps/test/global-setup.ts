// Runs once in Node before the Workers-runtime tests start. It gives the run a Postgres
// database the run owns: the local Docker container from `npm run db:test:up`, wiped and
// migrated from scratch, so every run starts from the same schema and no test ever
// touches a Neon branch. A real database, not a mock, because a mock can't catch a wrong
// SQL statement.
//
// It sets up the same two roles as Neon (see test/test-database.ts): an owner that runs
// the migrations, and the connector role the Worker uses, given its test password here,
// as scripts/set-connector-password.ts does on a Neon branch.
import pg from "pg";
import { migrate } from "../scripts/migrate.js";
import { setConnectorPassword } from "../scripts/set-connector-password.js";
import {
  TEST_ADMIN_URL,
  TEST_CONNECTOR_URL,
  TEST_DEDICATED_ADMIN_URL,
  TEST_DEDICATED_DATABASE,
  TEST_DEDICATED_OWNER_URL,
  TEST_OWNER_URL,
} from "./test-database.js";

export default async function setup(): Promise<void> {
  const client = new pg.Client({ connectionString: TEST_ADMIN_URL });
  try {
    await client.connect();
  } catch (error) {
    throw new Error(
      `Can't reach the test Postgres at ${TEST_ADMIN_URL}. Start Docker Desktop, then run ` +
        `"npm run db:test:up". (${String(error)})`,
      { cause: error },
    );
  }
  try {
    // The owner: no superuser and no BYPASSRLS, but it may create the connector role,
    // like neondb_owner on Neon. Roles outlive the wipe below, so create it only once.
    await client.query(`
      do $$
      begin
        if not exists (select from pg_roles where rolname = 'stockroom_owner') then
          create role stockroom_owner with login password 'owner-test-only'
            nosuperuser createrole nocreatedb nobypassrls;
        end if;
      end
      $$`);

    // Throw away whatever the last run left behind, including its schema_migrations,
    // and hand the fresh public schema to the owner, as Neon does.
    await client.query("drop schema if exists staging cascade");
    await client.query("drop schema public cascade");
    await client.query("create schema public authorization stockroom_owner");
    // Migration 0001 creates the staging schema, which needs CREATE on the database.
    await client.query("grant create on database stockroom_test to stockroom_owner");

    // The dedicated tenant database: thrown away and made again, owned by the owner role,
    // so its public schema belongs to the owner too, as on a new Neon project.
    await client.query(`drop database if exists ${TEST_DEDICATED_DATABASE} with (force)`);
    await client.query(`create database ${TEST_DEDICATED_DATABASE} owner stockroom_owner`);

    // pgvector (migration 0011). It isn't a "trusted" extension, so only a superuser may
    // install it here; on Neon, neondb_owner can. Creating it first, in the fresh public
    // schema, makes the migration's "create extension if not exists" find it already there.
    await client.query("create extension if not exists vector");
  } finally {
    await client.end();
  }
  // The same in the dedicated database, which is a separate database with its own extensions.
  const dedicated = new pg.Client({ connectionString: TEST_DEDICATED_ADMIN_URL });
  await dedicated.connect();
  try {
    await dedicated.query("create extension if not exists vector");
  } finally {
    await dedicated.end();
  }

  // The same numbered migrations in both databases, as npm run neon:migrate:all does on Neon.
  await migrate(TEST_OWNER_URL);
  await migrate(TEST_DEDICATED_OWNER_URL);
  // One connector role for the whole Postgres server, so one password covers both here.
  // On Neon they are two projects, with two roles and two passwords.
  await setConnectorPassword(TEST_OWNER_URL, new URL(TEST_CONNECTOR_URL).password);
}
