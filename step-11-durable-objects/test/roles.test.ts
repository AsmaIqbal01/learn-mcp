import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db/client.js";

// The Worker's database role must be the least-privilege connector (migration 0006).
// These run through env.HYPERDRIVE, the same path every tool uses, so they check the role
// the Worker really logs in as, not just the one the migration meant to create.

const BUSINESS_TABLES = ["categories", "customers", "products", "orders", "order_items"];

async function asWorker<T>(sql: string, params: unknown[] = []): Promise<T> {
  return withDb(env.HYPERDRIVE, async (db) => (await db.query(sql, params)).rows[0] as T);
}

describe("the Worker's database role", () => {
  it("is the connector role, not the owner", async () => {
    const { user } = await asWorker<{ user: string }>("select current_user as user");
    expect(user).toBe("stockroom_app");
  });

  it("can't bypass row-level security or manage roles and databases", async () => {
    // rolbypassrls is the one that matters most: a role with it skips every policy.
    const role = await asWorker<Record<string, boolean>>(
      `select rolbypassrls, rolsuper, rolcreaterole, rolcreatedb, rolreplication
       from pg_roles where rolname = current_user`,
    );
    expect(role).toEqual({
      rolbypassrls: false,
      rolsuper: false,
      rolcreaterole: false,
      rolcreatedb: false,
      rolreplication: false,
    });
  });

  it("isn't a member of any other role, so it inherits nothing", async () => {
    // A role made in the Neon console joins neon_superuser; this one must join nothing.
    const { memberships } = await asWorker<{ memberships: number }>(
      `select count(*)::int as memberships
       from pg_auth_members m join pg_roles r on r.oid = m.member
       where r.rolname = current_user`,
    );
    expect(memberships).toBe(0);
  });

  it("can't change the schema", async () => {
    const rights = await asWorker<Record<string, boolean>>(
      `select has_schema_privilege('public', 'CREATE')   as create_in_public,
              has_schema_privilege('staging', 'CREATE')  as create_in_staging,
              has_database_privilege(current_database(), 'CREATE') as create_schema`,
    );
    expect(rights).toEqual({ create_in_public: false, create_in_staging: false, create_schema: false });

    // And the database agrees when it actually tries.
    await expect(asWorker("create table public.should_not_exist (id int)")).rejects.toThrow(/permission denied/);
    await expect(asWorker("alter table orders add column should_not_exist int")).rejects.toThrow(/must be owner/);
  });

  it("can read and write business rows, but never TRUNCATE them", async () => {
    for (const table of BUSINESS_TABLES) {
      const rights = await asWorker<Record<string, boolean>>(
        `select has_table_privilege($1, 'SELECT') as select, has_table_privilege($1, 'INSERT') as insert,
                has_table_privilege($1, 'UPDATE') as update, has_table_privilege($1, 'DELETE') as delete,
                has_table_privilege($1, 'TRUNCATE') as truncate`,
        [`public.${table}`],
      );
      expect(rights, table).toEqual({ select: true, insert: true, update: true, delete: true, truncate: false });
    }
  });

  it("can read the spreadsheet compare_designs uses, and nothing else outside the business tables", async () => {
    const rights = await asWorker<Record<string, boolean>>(
      `select has_table_privilege('staging.flat_sales', 'SELECT')       as flat_sales_select,
              has_table_privilege('staging.flat_sales', 'INSERT')       as flat_sales_insert,
              has_table_privilege('staging.flat_sales', 'TRUNCATE')     as flat_sales_truncate,
              has_table_privilege('staging.sales_1nf', 'SELECT')        as sales_1nf,
              has_table_privilege('public.schema_migrations', 'SELECT') as schema_migrations`,
    );
    expect(rights).toEqual({
      flat_sales_select: true,
      flat_sales_insert: false,
      flat_sales_truncate: false,
      sales_1nf: false,
      schema_migrations: false,
    });
  });
});
