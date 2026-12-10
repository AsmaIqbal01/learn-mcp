import type { QueryResultRow } from "pg";
import { z } from "zod";
import type { TenantContext } from "../tenant/context.js";
import { forTenant, type TenantQuery } from "../db/tenant.js";

// The only ways the sales tools reach business data, and all three go through forTenant
// (src/db/tenant.ts), which sets the caller's company for the database's row-level
// security policies (migration 0008).
//
// Two guards, on purpose. Every query also gets the caller's company as $1 and filters on
// "org_id = $1" itself; the policies are the second guard, enforced by Postgres, for the
// day a query forgets. The company comes from the verified token (src/tenant/context.ts),
// never from a tool argument, and no tool ever passes SQL from the model.

// One statement, in its own short transaction.
export async function companyQuery<T extends QueryResultRow = Row>(
  caller: Pick<TenantContext, "orgId" | "database">,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return forTenant(caller, (query) => query<T>(sql, params));
}

// Several statements that must all happen or none (create_order): one transaction, rolled
// back as a whole if any of them fails.
export type TxQuery = TenantQuery;
export const companyTransaction = forTenant;

// For Postgres's own catalog (which tables, columns and keys exist), never a business
// table. The schema is the same for every company, so these queries don't filter by it and
// number their own parameters. They still run inside forTenant, so there is only one way
// into the database to check.
export async function catalogQuery<T extends QueryResultRow = Row>(
  caller: Pick<TenantContext, "orgId" | "database">,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return forTenant(caller, (_query, catalog) => catalog<T>(sql, params));
}

// One result row, as the tools return it. Money comes back from SQL as text ("7222.21")
// so no cent is lost to floating point; counts come back as numbers; dates as text.
export const Row = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));
export type Row = z.infer<typeof Row>;
