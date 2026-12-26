import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db/client.js";
import { COMPARISON_NAMES } from "../src/sales/compare.js";
import { QUESTION_NAMES } from "../src/sales/questions.js";
import { signUpTestUser, type TestUser } from "./auth.js";
import { callTool, rpc, useToken } from "./mcp.js";
import { asOwnerOf, tenantTables } from "./owner.js";
import {
  addPolicyPassage,
  addSecretSale,
  SECRET_CUSTOMER,
  SECRET_POLICY_RULE,
  SECRET_POLICY_TITLE,
  SECRET_PRODUCT,
  seedTestCompany,
} from "./sales.js";

// The data matrix (book lesson 19.12): act as company A against every table and every
// tool, and find nothing of company B's. B has the same demo data as A, plus a secret
// customer, product and order that only B has, so any of B's rows that slip through show.
//
// Two halves:
// - tables: raw SQL as the Worker's own role (through env.HYPERDRIVE), with A's company set;
// - tools: every tool, called through /mcp as A, must answer with A's own data and no B's.

let a: TestUser;
let b: TestUser;

// What only B has. None of it may ever appear in an answer to A.
// B's settings are made distinctive too (below), so a leaked settings row would show.
const B_ONLY = [
  SECRET_CUSTOMER,
  SECRET_PRODUCT,
  "SO-9999",
  "Zebraville",
  "secret@zebra.example",
  "XAU",
  "987654.32",
  SECRET_POLICY_TITLE,
  SECRET_POLICY_RULE,
  "Zebra playbook target",
];

beforeAll(async () => {
  a = await signUpTestUser("Matrix Asha");
  b = await signUpTestUser("Matrix Bram");
  await seedTestCompany(a.orgId);
  await seedTestCompany(b.orgId);
  await addSecretSale(b.orgId);
  // A policy document each (migration 0011): an ordinary one for A, a secret one for B.
  await addPolicyPassage(a.orgId);
  await addPolicyPassage(b.orgId, SECRET_POLICY_TITLE, SECRET_POLICY_RULE);
  await asOwnerOf(b.orgId, (db) =>
    db.query("update company_settings set currency = 'XAU', sales_threshold = 987654.32 where org_id = $1", [b.orgId]),
  );
  // B's playbook (migration 0014) too, so a leaked playbook row or skill would show.
  await asOwnerOf(b.orgId, (db) =>
    db.query("update company_playbooks set sales_targets = array['Zebra playbook target'] where org_id = $1", [b.orgId]),
  );
  useToken(a.token);
});

// As the Worker's role, for one company, always rolled back: the matrix tries writes it
// must not keep, whether they are refused (as they should be) or not.
async function asWorkerFor<T>(orgId: string, work: (db: Client) => Promise<T>): Promise<T> {
  return withDb(env.HYPERDRIVE, async (db) => {
    await db.query("begin");
    try {
      await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      return await work(db);
    } finally {
      await db.query("rollback").catch(() => {});
    }
  });
}

// Runs one statement inside a savepoint, so a refused statement doesn't end the
// transaction. Returns the error code (or null) and the number of rows it touched.
async function attempt(db: Client, sql: string, params: unknown[] = []): Promise<{ code: string | null; rows: number }> {
  await db.query("savepoint attempt");
  try {
    const result = await db.query(sql, params);
    await db.query("release savepoint attempt");
    return { code: null, rows: result.rowCount ?? 0 };
  } catch (error) {
    await db.query("rollback to savepoint attempt");
    return { code: (error as { code?: string }).code ?? "unknown", rows: 0 };
  }
}

describe("data matrix: tables, as company A", () => {
  it("covers every table the Worker can read", async () => {
    // The five business tables, staging.flat_sales, the tenants registry (migration 0009),
    // company_settings (migration 0010), policy_documents and policy_passages (0011), and
    // company_playbooks (0014).
    expect((await tenantTables()).length).toBe(11);
  });

  it("reads only A's rows, and A has some in every table", async () => {
    for (const { name } of await tenantTables()) {
      const counts = await asWorkerFor(a.orgId, async (db) =>
        (
          await db.query<{ mine: number; others: number }>(
            `select count(*) filter (where org_id = $1)::int as mine, count(*) filter (where org_id <> $1)::int as others
             from ${name}`,
            [a.orgId],
          )
        ).rows[0]!,
      );
      expect(counts.others, name).toBe(0);
      expect(counts.mine, name).toBeGreaterThan(0);
    }
  });

  it("can't find B's rows even by asking for B's org_id directly", async () => {
    for (const { name } of await tenantTables()) {
      const found = await asWorkerFor(a.orgId, async (db) =>
        (await db.query<{ n: number }>(`select count(*)::int as n from ${name} where org_id = $1`, [b.orgId])).rows[0]!.n,
      );
      expect(found, name).toBe(0);
    }
  });

  it("can't write a row for B (WITH CHECK refuses it)", async () => {
    // An INSERT, not an UPDATE: an UPDATE with a WHERE clause also checks the new row
    // against the policy's USING (read) rule, so it would be refused even if WITH CHECK
    // were broken. A plain INSERT needs no read rights, so only WITH CHECK stands in the
    // way. The row is a copy of one of A's, relabelled as B's (OVERRIDING SYSTEM VALUE
    // keeps its generated ID, which is fine: the write is always rolled back).
    for (const { name } of await tenantTables()) {
      const result = await asWorkerFor(a.orgId, (db) =>
        attempt(
          db,
          `insert into ${name} overriding system value
           select (jsonb_populate_record(null::${name}, to_jsonb(r) || jsonb_build_object('org_id', $1::text))).*
           from ${name} r limit 1`,
          [b.orgId],
        ),
      );
      // 42501, insufficient privilege: refused by the policy's WITH CHECK, or, where the
      // Worker may only read, by the missing grant. Any other code means
      // the row got past the policy and only something later (a foreign key) stopped it.
      expect(result, name).toEqual({ code: "42501", rows: 0 });
    }
  });

  it("can't change or delete B's rows (USING hides them: 0 rows touched)", async () => {
    for (const { name, canUpdate, canDelete } of await tenantTables()) {
      const result = await asWorkerFor(a.orgId, async (db) => ({
        updated: await attempt(db, `update ${name} set org_id = org_id where org_id = $1`, [b.orgId]),
        deleted: await attempt(db, `delete from ${name} where org_id = $1`, [b.orgId]),
      }));
      // Where the Worker may write, the policy hides B's rows: the statement runs and
      // touches nothing. Where it may only read, the grant refuses the statement outright.
      const hidden = { code: null, rows: 0 };
      const refused = { code: "42501", rows: 0 };
      expect(result, name).toEqual({ updated: canUpdate ? hidden : refused, deleted: canDelete ? hidden : refused });
    }
  });
});

describe("data matrix: tools, as company A", () => {
  // Every tool and the calls that exercise it. A tool added later without an entry here
  // fails the first test, so the matrix can't silently skip it.
  const CALLS: Record<string, Record<string, unknown>[]> = {
    describe_schema: [{}],
    answer_business_question: QUESTION_NAMES.map((question) => ({ question, limit: 100 })),
    compare_designs: COMPARISON_NAMES.map((question) => ({ question })),
    list_orders: [{ limit: 50 }, { customer: SECRET_CUSTOMER }, { product: SECRET_PRODUCT }],
    get_sales_summary: ["month", "product", "customer"].map((groupBy) => ({ groupBy, limit: 50 })),
    create_order: [
      { customerEmail: "secret@zebra.example", items: [{ product: "Dish Soap 1L", quantity: 1 }] },
      { customerEmail: "stock@bluebellpharmacy.example", items: [{ product: SECRET_PRODUCT, quantity: 1 }] },
    ],
    list_company_members: [{}],
    list_my_companies: [{}],
    get_company_settings: [{}],
    update_company_settings: [{ salesThreshold: 1234.5 }],
    update_company_playbook: [{ salesTargets: ["Matrix target for A"] }],
    invite_member: [{ email: "new.person@example.test" }],
    remove_member: [{ email: "secret@zebra.example" }],
    // B's secret rule and title, word for word: if A's search could see them, they'd come first.
    search_sales_policy: [{ question: SECRET_POLICY_RULE }, { question: SECRET_POLICY_TITLE }],
    find_products: [{ description: SECRET_PRODUCT, limit: 5 }],
    add_policy_document: [{ document_id: "matrix-check", text: "# Matrix check\n\n1. A rule only A has." }],
    // The order form (step 9): A's form must list only A's customers and products, even
    // with B's secret email and product typed in as the draft (which is A's own input).
    // Nor may the name lookup find B's customer and give away its email.
    start_order: [
      {},
      { customerEmail: "secret@zebra.example", items: [{ product: SECRET_PRODUCT, quantity: 1 }] },
      { customerName: SECRET_CUSTOMER },
    ],
    // The draft (step 11). Cleared straight after B's values are typed in, so nothing A typed
    // itself can show up later and look like a leak. test/tenancy/drafts.test.ts submits one.
    add_to_draft: [{ customerEmail: "secret@zebra.example", items: [{ product: SECRET_PRODUCT, quantity: 1 }] }],
    clear_draft: [{}],
    view_draft: [{}],
    submit_draft: [{}],
  };

  it("has calls for every tool the server offers", async () => {
    const tools = ((await rpc("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    expect(tools.sort()).toEqual(Object.keys(CALLS).sort());
  });

  it("never shows A anything that only B has, from any tool", async () => {
    for (const [tool, calls] of Object.entries(CALLS)) {
      for (const args of calls) {
        const result = await callTool(tool, args);
        const everything = JSON.stringify(result);
        // A value A typed in itself may be repeated back ("No customer with the email …
        // was found"): that is A's own input, not B's data.
        const asked = JSON.stringify(args);
        for (const secret of B_ONLY.filter((s) => !asked.includes(s))) {
          expect(everything, `${tool} ${asked}`).not.toContain(secret);
        }
      }
    }
  });

  it("still gives A all of A's own data (a check that can't pass by returning nothing)", async () => {
    const schema = (await callTool("describe_schema", {})).structuredContent as {
      tables: { name: string; rowsInYourCompany: number }[];
    };
    expect(Object.fromEntries(schema.tables.map((t) => [t.name, t.rowsInYourCompany]))).toEqual({
      customers: 9,
      categories: 4,
      products: 13,
      orders: 124,
      order_items: 260,
    });

    const months = (await callTool("answer_business_question", { question: "monthly_revenue" })).structuredContent as {
      rows: unknown[];
    };
    expect(months.rows).toHaveLength(12);

    const summary = (await callTool("get_sales_summary", { groupBy: "month" })).structuredContent as {
      totals: { orders: number; revenue: string };
    };
    expect(summary.totals).toEqual({ orders: 124, revenue: "7222.21" });

    const page = (await callTool("list_orders", { limit: 50 })).structuredContent as { orders: unknown[] };
    expect(page.orders).toHaveLength(50);

    for (const comparison of COMPARISON_NAMES) {
      const result = await callTool("compare_designs", { question: comparison });
      expect(result.isError, comparison).toBeFalsy();
    }
  });
});
