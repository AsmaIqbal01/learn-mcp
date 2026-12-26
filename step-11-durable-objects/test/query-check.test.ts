import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COMPARISON_NAMES } from "../src/sales/compare.js";
import { QUESTION_NAMES } from "../src/sales/questions.js";
import { signUpTestUser, type TestUser } from "./auth.js";
import { callTool, useToken } from "./mcp.js";
import { addSecretSale, loadTestPolicies, seedTestCompany } from "./sales.js";
import { asOwnerOf } from "./owner.js";
import { TEST_ADMIN_URL } from "./test-database.js";

// The query check: does every tool query filter by the company itself, or does it only
// look right because row-level security hides the other companies' rows?
//
// The data matrix can't tell those apart: with the policies on, a query that forgot its
// "org_id = $1" still sees only A's rows. So this check runs every read tool twice for
// company A: once as the Worker really does (the connector role, policies on), and once
// with the policies out of the way (the test superuser, which bypasses row-level
// security). A query that filters by the company itself gives the same answer both
// times; one that relies on the policies suddenly sees every company's rows.
//
// The swap only changes env.HYPERDRIVE inside this test file's own isolate; the other
// test files keep the connector role.

let a: TestUser;
const connector = env.HYPERDRIVE;
const bypass = { ...connector, connectionString: TEST_ADMIN_URL } as Hyperdrive;

function useDatabase(binding: Hyperdrive): void {
  (env as { HYPERDRIVE: Hyperdrive }).HYPERDRIVE = binding;
}

beforeAll(async () => {
  a = await signUpTestUser("Query Quinn");
  const b = await signUpTestUser("Query Rafe");
  await seedTestCompany(a.orgId);
  await seedTestCompany(b.orgId);
  await addSecretSale(b.orgId);
  // Rows only B has, for the questions the secret sale doesn't reach: a customer who has
  // never ordered (so counts as lapsed) and a product that has never sold. Every question
  // then has some of B's rows it could wrongly pick up. (The demo data alone has no lapsed
  // customers at all, so a lapsed_customers query that forgot its company would look
  // fine with the policies on or off.)
  await asOwnerOf(b.orgId, async (db) => {
    await db.query(
      `insert into customers (org_id, name, email, city) values ($1, 'Zebra Lapsed Lane', 'lapsed@zebra.example', 'Zebraville')`,
      [b.orgId],
    );
    await db.query(
      `insert into products (org_id, category_id, name, list_price)
       select $1::text, category_id, 'Zebra Unsold Umbrella', 12.00 from categories where org_id = $1::text and name = 'Snacks'`,
      [b.orgId],
    );
  });
  // Policies for both (step 8), with B's close to A's in meaning: a search that forgot its
  // company would rank some of B's rules among A's, and the answers would differ.
  await loadTestPolicies(a.orgId, "company-a");
  await loadTestPolicies(b.orgId, "company-b");
  useToken(a.token);
});

afterAll(() => useDatabase(connector));

// Every read tool and the calls that exercise every query it has.
const CALLS: [string, Record<string, unknown>][] = [
  ["describe_schema", {}],
  ...QUESTION_NAMES.map((question): [string, Record<string, unknown>] => ["answer_business_question", { question, limit: 100 }]),
  ...COMPARISON_NAMES.map((question): [string, Record<string, unknown>] => ["compare_designs", { question }]),
  ["list_orders", { limit: 50 }],
  ["list_orders", { customer: "bluebell", product: "soap", limit: 50 }],
  ...["month", "product", "customer"].map((groupBy): [string, Record<string, unknown>] => ["get_sales_summary", { groupBy, limit: 50 }]),
  ["create_order", { customerEmail: "secret@zebra.example", items: [{ product: "Dish Soap 1L", quantity: 1 }] }],
  ["search_sales_policy", { question: "What's the most discount I can give a customer?" }],
  ["search_sales_policy", { question: "Can a customer send back opened goods?" }],
  ["find_products", { description: "something to wipe down kitchen counters", limit: 5 }],
];

describe("query check: every tool query filters by the company itself", () => {
  it("really switches to a role that bypasses row-level security", async () => {
    useDatabase(bypass);
    // As the superuser, the policies don't apply: the company setting no longer limits
    // what is visible, so describe_schema's catalog query still works and the comparison
    // below means something.
    expect(env.HYPERDRIVE.connectionString).toBe(TEST_ADMIN_URL);
    useDatabase(connector);
    expect(env.HYPERDRIVE.connectionString).not.toBe(TEST_ADMIN_URL);
  });

  for (const [tool, args] of CALLS) {
    it(`${tool} ${JSON.stringify(args)} gives the same answer with the policies on and off`, async () => {
      useDatabase(connector);
      const withPolicies = await callTool(tool, args);
      useDatabase(bypass);
      const withoutPolicies = await callTool(tool, args);
      useDatabase(connector);

      expect(withPolicies.isError ?? false).toBe(withoutPolicies.isError ?? false);
      expect(withoutPolicies.structuredContent).toEqual(withPolicies.structuredContent);
      expect(withoutPolicies.content).toEqual(withPolicies.content);
    });
  }
});
