// Sets the password of the connector role (stockroom_app, created by migration 0006) on
// one Neon branch. Run it from the step folder, after the migrations:
//
//   npm run neon:connector:dev    (your step-07-dev branch, from .env.dev)
//   npm run neon:connector:step   (the step-07 branch, from .env.step-07)
//
// The migration can't set the password: it is committed to your public fork. And Neon
// can't set it for you: a role created with SQL and no password can't have one reset
// from the console, CLI or API. So this script does it once per branch, with the owner's
// connection string, reading the password from the same git-ignored .env file.
//
// It never prints the password. Hyperdrive (and your local .env.dev) then connect as
//   postgres://stockroom_app:<CONNECTOR_PASSWORD>@<the branch's DIRECT host>/neondb?sslmode=require
import { fileURLToPath } from "node:url";
import pg from "pg";

const ROLE = "stockroom_app";

export async function setConnectorPassword(connectionString: string, password: string): Promise<void> {
  // Long and random, so it can't be guessed. Generate one with:
  //   node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
  if (password.length < 24) throw new Error("CONNECTOR_PASSWORD must be at least 24 characters.");

  const client = new pg.Client({ connectionString });
  client.on("error", (error) => console.error(`connector: database connection error: ${String(error)}`));
  await client.connect();
  try {
    // ALTER ROLE doesn't accept $1 parameters, so the password goes in as an escaped
    // literal. The role name is a constant above, never input.
    await client.query(`alter role ${ROLE} with password ${client.escapeLiteral(password)}`);
  } finally {
    await client.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const url = process.env.MIGRATE_DATABASE_URL;
  const password = process.env.CONNECTOR_PASSWORD;
  if (!url || !password) {
    console.error(
      "MIGRATE_DATABASE_URL and CONNECTOR_PASSWORD must both be set, in .env.dev or .env.step-07 (see .env.example).",
    );
    process.exit(1);
  }
  try {
    await setConnectorPassword(url, password);
    console.log(`Password set for ${ROLE}.`);
  } catch (error) {
    // The message never contains the password: pg reports errors without the statement.
    console.error(String(error instanceof Error ? error.message : error));
    process.exit(1);
  }
}
