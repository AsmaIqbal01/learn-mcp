import { env } from "cloudflare:workers";
import { z } from "zod";
import { withDb } from "../db/client.js";

// The tenants registry (migration 0009): which tier each company is on, and which
// Hyperdrive binding reaches its data. It lives in the shared database, under the same
// row-level security as the business tables, so this module, like forTenant, sets the
// company for one transaction before it reads or writes.
//
// Only the tenant module uses it: tools never see a tier or a binding.

// The two tiers (TENANCY.md). Kept here, not in context.ts, which imports this module.
export const TIERS = ["shared", "dedicated"] as const;
export type Tier = (typeof TIERS)[number];

// A binding name the router may look up: HYPERDRIVE, or HYPERDRIVE_<NAME> for a
// dedicated database. The database's check constraint enforces the same shape.
export const DatabaseBinding = z.string().regex(/^HYPERDRIVE(_[A-Z0-9_]{1,50})?$/);

export const TenantRow = z.object({
  tier: z.enum(TIERS),
  database_binding: DatabaseBinding,
});
export type TenantRow = z.infer<typeof TenantRow>;

// One transaction on the shared database with the company set, as in src/db/tenant.ts.
// It always uses env.HYPERDRIVE, read at call time: the registry is in the shared
// database whatever tier the company is on.
async function inSharedDatabase<T>(orgId: string, work: (query: (sql: string) => Promise<unknown[]>) => Promise<T>) {
  return withDb(env.HYPERDRIVE, async (db) => {
    await db.query("begin");
    try {
      await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      const result = await work(async (sql) => (await db.query(sql, [orgId])).rows);
      await db.query("commit");
      return result;
    } catch (error) {
      await db.query("rollback").catch(() => {});
      throw error;
    }
  });
}

// The company's row, or null if it has none. The caller refuses a company with no row:
// guessing "shared" would send an enterprise company's work to the wrong database.
export async function readTenant(orgId: string): Promise<TenantRow | null> {
  return inSharedDatabase(orgId, async (query) => {
    const [row] = await query("select tier, database_binding from tenants where org_id = $1");
    if (row === undefined) return null;
    // A row in a shape this code doesn't know is refused as well, never half-trusted.
    const parsed = TenantRow.safeParse(row);
    return parsed.success ? parsed.data : null;
  });
}

// Registers a new company on the shared tier. Run when Better Auth creates the company
// (src/auth/auth.ts). Running it again changes nothing, so a retry is safe, and it never
// moves a company that is already registered, on any tier.
export async function registerSharedTenant(orgId: string): Promise<void> {
  await inSharedDatabase(orgId, (query) =>
    query(
      `insert into tenants (org_id, tier, database_binding) values ($1, 'shared', 'HYPERDRIVE')
       on conflict (org_id) do nothing`,
    ),
  );
}
