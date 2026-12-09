import type { QueryResultRow } from "pg";
import type { TenantContext } from "../tenant/context.js";
import { databaseFor } from "../tenant/router.js";
import { withDb } from "./client.js";

// The one place that opens a business transaction and tells Postgres whose data it is.
// Every database helper the tools use (src/sales/db.ts) goes through forTenant, so no tool
// query can run without a company set.
//
// Each call:
//   BEGIN
//   select set_config('app.tenant_id', $1, true)   -- $1 = the company from the verified token
//   ... the work ...
//   COMMIT   (or ROLLBACK on any error)
//
// The row-level security policies (migration 0008) compare every row's org_id with that
// setting. The "true" makes the setting local to this transaction: when it ends, the
// setting is gone, so the pooled connection Hyperdrive hands to the next request (perhaps
// another company's) starts with no company and sees nothing until it sets its own
// (book lesson 19.9). The company is a parameter, never pasted into the SQL.

// Runs one statement inside the transaction. The caller's company is always $1, as in
// every query here, so a statement also filters by it itself, not only through the policy.
export type TenantQuery = <T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]) => Promise<T[]>;

// The second helper, for Postgres's own catalog only (which tables and columns exist):
// those queries have no company to filter on, so their parameters pass through unchanged.
// It still runs inside the same transaction, with the company set.
export type CatalogQuery = TenantQuery;

export async function forTenant<T>(
  caller: Pick<TenantContext, "orgId" | "database">,
  work: (query: TenantQuery, catalog: CatalogQuery) => Promise<T>,
): Promise<T> {
  // The tenant router picks the company's database: the shared one, or its own. Nothing
  // after this line changes with the tier: the company is set the same way in both.
  return withDb(databaseFor(caller), async (db) => {
    const query: TenantQuery = async (sql, params = []) => (await db.query(sql, [caller.orgId, ...params])).rows;
    const catalog: CatalogQuery = async (sql, params = []) => (await db.query(sql, params)).rows;
    await db.query("begin");
    try {
      await db.query("select set_config('app.tenant_id', $1, true)", [caller.orgId]);
      const result = await work(query, catalog);
      await db.query("commit");
      return result;
    } catch (error) {
      // If the connection is already gone, the rollback fails too; Postgres has already
      // rolled back, and the original error is the one that matters.
      await db.query("rollback").catch(() => {});
      throw error;
    }
  });
}
