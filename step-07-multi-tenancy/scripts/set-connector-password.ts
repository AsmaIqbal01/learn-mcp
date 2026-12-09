// Sets the password of the connector role (stockroom_app, created by migration 0006) on
// one Neon branch. Run it from the step folder, after the migrations:
//
//   npm run neon:connector:dev    (your step-07-dev branch, from .env.dev)
//   npm run neon:connector:step   (the step-07 branch, from .env.step-07)
//
// For a dedicated tenant database, name its binding (scripts/databases.ts):
//   npm run neon:connector:step -- HYPERDRIVE_ENTERPRISE
// which uses MIGRATE_DATABASE_URL_HYPERDRIVE_ENTERPRISE and CONNECTOR_PASSWORD_HYPERDRIVE_ENTERPRISE.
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
import { connectorPassword, SHARED, tenantDatabase } from "./databases.ts";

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
  const binding = process.argv[2] ?? SHARED;
  try {
    const { ownerUrl } = tenantDatabase(binding);
    await setConnectorPassword(ownerUrl, connectorPassword(binding));
    console.log(`Password set for ${ROLE} on ${binding}.`);
  } catch (error) {
    // The message never contains the password: pg reports errors without the statement.
    console.error(String(error instanceof Error ? error.message : error));
    process.exit(1);
  }
}
