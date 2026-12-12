import type { Client } from "pg";
import { withDb } from "../src/db/client.js";
import { TEST_ADMIN_URL, TEST_DEDICATED_OWNER_URL, TEST_OWNER_URL } from "./test-database.js";

// Test-side access to the database, outside the Worker.
//
// asOwnerOf: as the table owner, for one company. Row-level security is forced and the
// test owner has no BYPASSRLS, so like the seed script it must set the company, per
// transaction, exactly as forTenant does in the Worker. Seeing or writing another
// company's rows this way is impossible, which is the point.
export async function asOwnerOf<T>(
  orgId: string,
  work: (db: Client) => Promise<T>,
  connectionString: string = TEST_OWNER_URL,
): Promise<T> {
  return withDb({ connectionString }, async (db) => {
    await db.query("begin");
    try {
      await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      const result = await work(db);
      await db.query("commit");
      return result;
    } catch (error) {
      await db.query("rollback").catch(() => {});
      throw error;
    }
  });
}

// The same, in the dedicated tenant database (the enterprise tier's stand-in).
export async function asDedicatedOwnerOf<T>(orgId: string, work: (db: Client) => Promise<T>): Promise<T> {
  return asOwnerOf(orgId, work, TEST_DEDICATED_OWNER_URL);
}

// asAdmin: the container's superuser, which bypasses row-level security. Only for tests
// that must look past the policies on purpose: the foreign-key test and the query check.
export async function asAdmin<T>(work: (db: Client) => Promise<T>): Promise<T> {
  return withDb({ connectionString: TEST_ADMIN_URL }, work);
}

// Plain owner, no company: for DDL only (creating and dropping a test trigger).
export async function asOwner<T>(work: (db: Client) => Promise<T>): Promise<T> {
  return withDb({ connectionString: TEST_OWNER_URL }, work);
}

// Every table the connector can read that has an org_id column, from Postgres's catalog,
// so a table added later is checked without anyone remembering to list it here.
// canUpdate, canDelete: whether the connector may also update or delete there (it may
// only read staging.flat_sales, and may update but never delete company_settings).
export interface TenantTable {
  name: string;
  owner: string;
  canUpdate: boolean;
  canDelete: boolean;
}

export async function tenantTables(): Promise<TenantTable[]> {
  return asAdmin(async (db) => {
    const { rows } = await db.query<TenantTable>(
      `select format('%I.%I', n.nspname, c.relname) as name, pg_get_userbyid(c.relowner) as owner,
              has_table_privilege($1, c.oid, 'UPDATE') as "canUpdate",
              has_table_privilege($1, c.oid, 'DELETE') as "canDelete"
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where c.relkind in ('r', 'p') and n.nspname in ('public', 'staging')
         and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'org_id' and not a.attisdropped)
         and has_table_privilege($1, c.oid, 'SELECT')
       order by 1`,
      ["stockroom_app"],
    );
    return rows;
  });
}
