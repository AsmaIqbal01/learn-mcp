import { z } from "zod";
import type { TenantContext } from "../tenant/context.js";
import { catalogQuery, companyQuery } from "./db.js";

// What describe_schema reports: the real columns and constraints, read from Postgres's
// own catalog (so the answer can't drift from the migrations), plus a one-line purpose
// per table and how many rows the caller's company has in it.

// The business tables, with what each one is for. Only these are described: the model
// gets the tables it can ask about, not the migration bookkeeping or staging copies.
const TABLES = {
  customers: "The companies this business sells to: one row per customer, with their email and city.",
  categories: "Product categories, such as Cleaning or Snacks.",
  products: "The catalog: each product's category and today's list price.",
  orders: "One row per order: its order number, customer and date.",
  order_items: "One row per product in an order: quantity and the unit price it was sold at.",
} as const;
type TableName = keyof typeof TABLES;
const TABLE_NAMES = Object.keys(TABLES) as TableName[];

export const Column = z.object({
  name: z.string(),
  type: z.string().describe('Postgres type. "company_id" is text limited to letters, digits, - and _.'),
  nullable: z.boolean(),
});

export const TableInfo = z.object({
  name: z.string(),
  purpose: z.string(),
  rowsInYourCompany: z.number().int(),
  columns: z.array(Column),
  primaryKey: z.string().describe("The columns that identify a row."),
  foreignKeys: z.array(z.string()).describe("Which columns point at which other table's key."),
  unique: z.array(z.string()).describe("Column sets that can't repeat within a company."),
  checks: z.array(z.string()).describe("Rules every row must follow."),
});
export type TableInfo = z.infer<typeof TableInfo>;

export async function describeSchema(caller: Pick<TenantContext, "orgId" | "database">): Promise<TableInfo[]> {
  // The shape of the tables, from Postgres's catalog. $1 is the list of tables to describe.
  const columns = await catalogQuery<{ table: string; name: string; type: string; nullable: boolean }>(
    caller,
    `select c.relname as table, a.attname as name,
            format_type(a.atttypid, a.atttypmod) as type, not a.attnotnull as nullable
     from pg_attribute a
     join pg_class c     on c.oid = a.attrelid
     join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relname = any($1::text[])
       and a.attnum > 0 and not a.attisdropped
     order by c.relname, a.attnum`,
    [TABLE_NAMES],
  );

  const constraints = await catalogQuery<{ table: string; kind: string; definition: string }>(
    caller,
    `select c.relname as table, con.contype as kind, pg_get_constraintdef(con.oid) as definition
     from pg_constraint con
     join pg_class c     on c.oid = con.conrelid
     join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relname = any($1::text[])
     order by c.relname, con.contype, con.conname`,
    [TABLE_NAMES],
  );

  // How much of the caller's own data each table holds.
  const [counts] = await companyQuery<Record<TableName, number>>(
    caller,
    `select (select count(*) from customers   where org_id = $1)::int as customers,
            (select count(*) from categories  where org_id = $1)::int as categories,
            (select count(*) from products    where org_id = $1)::int as products,
            (select count(*) from orders      where org_id = $1)::int as orders,
            (select count(*) from order_items where org_id = $1)::int as order_items`,
  );

  // The column-level CHECK rules of the company_id domain live on the domain, not the
  // tables, so they aren't listed here; the Column type description explains them.
  return TABLE_NAMES.map((table) => {
    const own = constraints.filter((row) => row.table === table);
    const byKind = (kind: string) => own.filter((row) => row.kind === kind).map((row) => row.definition);
    return {
      name: table,
      purpose: TABLES[table],
      rowsInYourCompany: counts?.[table] ?? 0,
      columns: columns
        .filter((row) => row.table === table)
        .map(({ name, type, nullable }) => ({ name, type, nullable })),
      primaryKey: byKind("p")[0] ?? "",
      foreignKeys: byKind("f"),
      unique: byKind("u"),
      checks: byKind("c"),
    };
  });
}
