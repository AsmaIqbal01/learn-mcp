// Registers a company in the tenants registry, or moves it to another tier. The owner's
// job, never the Worker's: the connector role can only register a new company on the
// shared tier (migration 0009). Run it from the step folder:
//
//   npm run neon:tenant:step -- <orgId> shared
//   npm run neon:tenant:step -- <orgId> dedicated HYPERDRIVE_ENTERPRISE
//
// (neon:tenant:dev for the dev databases.) <orgId> is the company's ID from the sign-in
// database (D1). Use "shared" to register a company created before the registry existed.
//
// It changes only where the Worker looks for the company's data. It copies no rows: seed
// or load the company's data into its dedicated database first (npm run neon:seed:step --
// <orgId> HYPERDRIVE_ENTERPRISE), then move it, so it never sees an empty database.
//
// Before it touches Neon it checks that <orgId> is a real company in the sign-in database
// (D1's organization table): the local copy for neon:tenant:dev (--d1=local, the one
// local dev uses), the deployed one for neon:tenant:step (--d1=remote). A typo or a
// placeholder such as B_ORG_ID would otherwise get a registry row for a company that
// doesn't exist.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { SHARED, tenantDatabase } from "./databases.ts";

const ORG_ID = /^[A-Za-z0-9_-]{1,128}$/;

export type Placement = { tier: "shared" } | { tier: "dedicated"; binding: string };
export type D1Location = "local" | "remote";
// Runs the Cloudflare CLI with these arguments and returns what it printed, or throws an
// Error whose message explains the failure. Tests pass a fake.
export type RunCf = (args: string[]) => string;

export function assertOrgIdShape(orgId: string): void {
  if (!ORG_ID.test(orgId)) throw new Error(`"${orgId}" isn't a company ID: use letters, digits, - and _ only.`);
}

// `cf d1` takes the database's ID, not its binding name, so it is read from the AUTH_DB
// binding in cloudflare.config.ts: one place to change it, not two.
export function authDbIdFrom(configText: string): string {
  const id = /AUTH_DB:\s*bindings\.d1\(\{[^}]*\bid:\s*"([^"]+)"/.exec(configText)?.[1];
  if (!id) throw new Error("Couldn't find the AUTH_DB database ID in cloudflare.config.ts; nothing was changed.");
  if (id.startsWith("REPLACE")) {
    throw new Error("cloudflare.config.ts still has a placeholder AUTH_DB ID. Create the D1 database first; nothing was changed.");
  }
  return id;
}

// The step's own cf, run with the same Node, so no shell or global install is needed.
// When the query fails, cf exits non-zero and prints the reason to stderr as
// "[10001] no such table: organization: SQLITE_ERROR"; that reason is passed on.
const runCf: RunCf = (args) => {
  const cf = fileURLToPath(new URL("../node_modules/cf/bin/cf", import.meta.url).href);
  try {
    return execFileSync(process.execPath, [cf, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    const stderr = (error as { stderr?: unknown }).stderr;
    const reason = typeof stderr === "string" ? /\[\d+\]\s*(.+)/.exec(stderr)?.[1]?.trim() : undefined;
    if (reason) throw new Error(`The sign-in database (D1) answered: ${reason}. Nothing was changed.`);
    throw new Error("Couldn't run cf to ask the sign-in database (D1); nothing was changed.");
  }
};

// `cf d1 raw` prints [{ success: true, results: { columns: ["n"], rows: [[1]] }, ... }].
export function parseCompanyCount(output: string): number {
  const start = output.search(/[[{]/);
  if (start === -1) throw new Error("cf's D1 answer wasn't JSON.");
  const parsed: unknown = JSON.parse(output.slice(start));
  const first = Array.isArray(parsed) ? (parsed[0] as { results?: { rows?: unknown[][] } } | undefined) : undefined;
  const n = first?.results?.rows?.[0]?.[0];
  if (typeof n !== "number") throw new Error("cf's D1 answer had no count.");
  return n;
}

// Refuses a company ID that has no row in D1's organization table. The ID goes in as a
// query parameter, never into the SQL text; the shape check is a second guard.
export function assertCompanyExists(orgId: string, d1: D1Location, databaseId: string, run: RunCf = runCf): void {
  assertOrgIdShape(orgId);
  const output = run([
    "d1", "raw", databaseId, ...(d1 === "local" ? ["--local"] : []),
    "--sql", "select count(*) as n from organization where id = ?", "--params", orgId,
  ]);
  if (parseCompanyCount(output) !== 1) {
    throw new Error(
      `No company "${orgId}" in the ${d1} sign-in database (D1). Use the company's ID from its ` +
        "organization row, not a placeholder; nothing was changed.",
    );
  }
}

export async function setTenantTier(sharedOwnerUrl: string, orgId: string, placement: Placement): Promise<void> {
  assertOrgIdShape(orgId);
  const binding = placement.tier === "shared" ? SHARED : placement.binding;

  const client = new pg.Client({ connectionString: sharedOwnerUrl });
  client.on("error", (error) => console.error(`tenant-tier: database connection error: ${String(error)}`));
  await client.connect();
  try {
    await client.query("begin");
    // The registry is under forced row-level security, so even the owner works on one
    // company at a time, set for this transaction only, like the Worker.
    await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
    // Update first; insert only a company that has no row yet. (An upsert would also be
    // checked against the registration policy, which allows new rows on the shared tier only.)
    const updated = await client.query(
      "update tenants set tier = $2, database_binding = $3 where org_id = $1",
      [orgId, placement.tier, binding],
    );
    if (updated.rowCount === 0) {
      await client.query("insert into tenants (org_id, tier, database_binding) values ($1, $2, $3)", [
        orgId,
        placement.tier,
        binding,
      ]);
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // The package script puts --d1=local or --d1=remote first; the learner's arguments follow.
  const [d1Flag, orgId, tier, binding] = process.argv.slice(2);
  const d1 = d1Flag === "--d1=local" ? "local" : d1Flag === "--d1=remote" ? "remote" : null;
  const usage =
    "Usage: npm run neon:tenant:step -- <orgId> shared\n" +
    "       npm run neon:tenant:step -- <orgId> dedicated HYPERDRIVE_<NAME>";
  if (!d1 || !orgId || (tier !== "shared" && tier !== "dedicated") || (tier === "dedicated" && !binding)) {
    console.error(usage);
    process.exit(1);
  }
  try {
    const config = readFileSync(fileURLToPath(new URL("../cloudflare.config.ts", import.meta.url).href), "utf8");
    assertCompanyExists(orgId, d1, authDbIdFrom(config));
    const shared = tenantDatabase(SHARED);
    if (tier === "dedicated") {
      // The dedicated database must be one the migration runner knows about, or a later
      // migration would skip it.
      tenantDatabase(binding);
      await setTenantTier(shared.ownerUrl, orgId, { tier: "dedicated", binding: binding! });
      console.log(`Company ${orgId} now uses ${binding}. Its data must already be in that database.`);
    } else {
      await setTenantTier(shared.ownerUrl, orgId, { tier: "shared" });
      console.log(`Company ${orgId} now uses the shared database (HYPERDRIVE).`);
    }
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error));
    process.exit(1);
  }
}
