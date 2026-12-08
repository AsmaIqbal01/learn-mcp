import { env } from "cloudflare:workers";
import type { QueryResultRow } from "pg";
import { z } from "zod";
import type { Identity } from "../auth/identity.js";
import { withDb } from "../db/client.js";

// The only way the sales tools read business data. Every query gets the caller's company
// as $1, so each SQL statement on a business table filters on "org_id = $1" and can
// never be run without a company. The company comes from the verified token (src/auth/identity.ts),
// never from a tool argument, and no tool ever passes SQL from the model.
//
// Step 6 adds row-level security, so the database will enforce the company as well; until
// then this helper and the company in every key (migration 0004) are what keep
// companies apart.
export async function companyQuery<T extends QueryResultRow = Row>(
  caller: Pick<Identity, "orgId">,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return withDb(env.HYPERDRIVE, async (db) => (await db.query<T>(sql, [caller.orgId, ...params])).rows);
}

// For Postgres's own catalog only (which tables, columns and keys exist), never a
// business table: the schema is the same for every company, so these queries have no
// company to filter on. describe_schema uses it for the shape of the tables, and
// companyQuery for the caller's row counts.
export async function catalogQuery<T extends QueryResultRow = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
  return withDb(env.HYPERDRIVE, async (db) => (await db.query<T>(sql, params)).rows);
}

// One result row, as the tools return it. Money comes back from SQL as text ("7222.21")
// so no cent is lost to floating point; counts come back as numbers; dates as text.
export const Row = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));
export type Row = z.infer<typeof Row>;
