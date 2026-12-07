// Runs once in Node before the Workers-runtime tests start. It gives the run a Postgres
// database the run owns: the local Docker container from `npm run db:test:up`, wiped and
// migrated from scratch, so every run starts from the same schema and no test ever
// touches a Neon branch. A real database, not a mock, because a mock can't catch a wrong
// SQL statement.
import pg from "pg";
import { migrate } from "../scripts/migrate.js";
import { TEST_DATABASE_URL } from "./test-database.js";

export default async function setup(): Promise<void> {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  try {
    await client.connect();
  } catch (error) {
    throw new Error(
      `Can't reach the test Postgres at ${TEST_DATABASE_URL}. Start Docker Desktop, then run ` +
        `"npm run db:test:up". (${String(error)})`,
      { cause: error },
    );
  }
  try {
    // Throw away whatever the last run left behind, including its schema_migrations.
    await client.query("drop schema if exists staging cascade");
    await client.query("drop schema public cascade");
    await client.query("create schema public");
  } finally {
    await client.end();
  }

  await migrate(TEST_DATABASE_URL);
}
