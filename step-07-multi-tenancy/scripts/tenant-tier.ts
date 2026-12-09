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
import { fileURLToPath } from "node:url";
import pg from "pg";
import { SHARED, tenantDatabase } from "./databases.ts";

const ORG_ID = /^[A-Za-z0-9_-]{1,128}$/;

export type Placement = { tier: "shared" } | { tier: "dedicated"; binding: string };

export async function setTenantTier(sharedOwnerUrl: string, orgId: string, placement: Placement): Promise<void> {
  if (!ORG_ID.test(orgId)) throw new Error(`"${orgId}" isn't a company ID: use letters, digits, - and _ only.`);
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
  const [orgId, tier, binding] = process.argv.slice(2);
  const usage =
    "Usage: npm run neon:tenant:step -- <orgId> shared\n" +
    "       npm run neon:tenant:step -- <orgId> dedicated HYPERDRIVE_<NAME>";
  if (!orgId || (tier !== "shared" && tier !== "dedicated") || (tier === "dedicated" && !binding)) {
    console.error(usage);
    process.exit(1);
  }
  try {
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
