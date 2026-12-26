import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { withDb } from "../src/db/client.js";
import { storeFailure } from "../src/tools/tool-error.js";
import { signUpTestUser } from "./auth.js";
import { asAdmin, tenantTables } from "./owner.js";
import { seedTestCompany } from "./sales.js";

// Row-level security itself (migration 0008), and the gaps it doesn't cover on its own
// (book lesson 19.10). The data matrix (matrix.test.ts) then tries it from a company's side.

const CONNECTOR = "stockroom_app";

let orgId: string;

beforeAll(async () => {
  orgId = (await signUpTestUser("Policy Pia")).orgId;
  await seedTestCompany(orgId);
});

describe("row-level security", () => {
  it("is enabled and forced on every table the Worker can read", async () => {
    const tables = await tenantTables();
    expect(tables.map((t) => t.name)).toEqual([
      "public.categories",
      // Each company's playbook, served as its company-playbook skill (migration 0014).
      "public.company_playbooks",
      // Each company's settings (migration 0010).
      "public.company_settings",
      "public.customers",
      "public.order_items",
      "public.orders",
      // Policy documents and their passages, with embeddings (migration 0011).
      "public.policy_documents",
      "public.policy_passages",
      "public.products",
      // The tenants registry (migration 0009), under the same forced policies.
      "public.tenants",
      "staging.flat_sales",
    ]);
    const flags = await asAdmin(async (db) =>
      (
        await db.query<{ name: string; enabled: boolean; forced: boolean }>(
          `select format('%I.%I', n.nspname, c.relname) as name, c.relrowsecurity as enabled, c.relforcerowsecurity as forced
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where format('%I.%I', n.nspname, c.relname) = any($1::text[])`,
          [tables.map((t) => t.name)],
        )
      ).rows,
    );
    for (const table of flags) expect(table, table.name).toMatchObject({ enabled: true, forced: true });
  });

  it("checks the company on reads and on writes, in every policy", async () => {
    const policies = await asAdmin(async (db) =>
      (
        await db.query<{ table: string; cmd: string; qual: string | null; with_check: string | null }>(
          `select schemaname || '.' || tablename as table, cmd, qual, with_check
           from pg_policies where schemaname in ('public', 'staging')`,
        )
      ).rows,
    );
    // One "for all" policy on each of the six business tables, on company_settings, on
    // the two policy-search tables (0011) and on company_playbooks (0014), and three on the
    // tenants registry: read, register and move (migration 0009).
    expect(policies).toHaveLength(13);
    for (const policy of policies) {
      const where = `${policy.table} (${policy.cmd})`;
      // Postgres gives a SELECT or DELETE policy only USING, and an INSERT policy only
      // WITH CHECK. Every clause the command has must check the company.
      if (policy.cmd !== "INSERT") expect(policy.qual, where).toContain("app.tenant_id");
      if (policy.cmd !== "SELECT" && policy.cmd !== "DELETE") expect(policy.with_check, where).toContain("app.tenant_id");
    }
  });

  it("fails closed: with no company set, the Worker's role sees no rows at all", async () => {
    for (const { name } of await tenantTables()) {
      const count = await withDb(env.HYPERDRIVE, async (db) => (await db.query(`select count(*)::int as n from ${name}`)).rows[0].n);
      expect(count, name).toBe(0);
    }
  });

  it("forgets the company when the transaction ends, so a pooled connection can't pass it on", async () => {
    const after = await withDb(env.HYPERDRIVE, async (db) => {
      await db.query("begin");
      await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      const during = (await db.query("select count(*)::int as n from orders")).rows[0].n;
      await db.query("commit");
      // The same connection, as the next request on it would get it.
      const setting = (await db.query("select current_setting('app.tenant_id', true) as s")).rows[0].s;
      const orders = (await db.query("select count(*)::int as n from orders")).rows[0].n;
      return { during, setting, orders };
    });
    expect(after.during).toBe(124);
    expect(after.setting ?? "").toBe("");
    expect(after.orders).toBe(0);
  });
});

describe("what row-level security doesn't cover (lesson 19.10)", () => {
  it("leaves no SECURITY DEFINER function the Worker's role could run", async () => {
    const functions = await asAdmin(async (db) =>
      (
        await db.query(
          `select p.oid::regprocedure::text as name
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where p.prosecdef and n.nspname not in ('pg_catalog', 'information_schema')
             and has_function_privilege($1, p.oid, 'EXECUTE')`,
          [CONNECTOR],
        )
      ).rows,
    );
    expect(functions).toEqual([]);
  });

  it("leaves no view the Worker's role can read unless it is security_invoker, and no materialized view", async () => {
    // A view runs with its owner's rights by default, which could skip the policies; a
    // materialized view is a stored copy with no policies at all.
    const views = await asAdmin(async (db) =>
      (
        await db.query(
          `select format('%I.%I', n.nspname, c.relname) as name, c.relkind
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where c.relkind in ('v', 'm') and n.nspname not in ('pg_catalog', 'information_schema')
             and has_table_privilege($1, c.oid, 'SELECT')
             and (c.relkind = 'm' or not coalesce('security_invoker=true' = any(c.reloptions), false))`,
          [CONNECTOR],
        )
      ).rows,
    );
    expect(views).toEqual([]);
  });

  it("lets neither the owner nor the Worker's role TRUNCATE, which ignores the policies", async () => {
    for (const { name, owner } of await tenantTables()) {
      const rights = await asAdmin(async (db) =>
        (
          await db.query<{ owner: boolean; connector: boolean }>(
            `select has_table_privilege($1, $3::regclass, 'TRUNCATE') as owner,
                    has_table_privilege($2, $3::regclass, 'TRUNCATE') as connector`,
            [owner, CONNECTOR, name],
          )
        ).rows[0],
      );
      expect(rights, name).toEqual({ owner: false, connector: false });
    }
  });
});

describe("logs", () => {
  afterEach(() => vi.restoreAllMocks());

  it("never write a database error's message, which can quote a row's values", () => {
    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((line: unknown) => void logged.push(String(line)));
    const error = Object.assign(new Error('Key (email)=(orders@secret-customer.example) already exists.'), {
      code: "23505",
      constraint: "customers_org_id_email_key",
    });
    const result = storeFailure("create_order", error, "The order could not be saved.");

    expect(result.isError).toBe(true);
    expect(logged).toHaveLength(1);
    expect(logged[0]).not.toContain("secret-customer");
    expect(JSON.parse(logged[0]!)).toEqual({
      event: "store_failure",
      tool: "create_order",
      name: "Error",
      code: "23505",
      constraint: "customers_org_id_email_key",
    });
  });
});
