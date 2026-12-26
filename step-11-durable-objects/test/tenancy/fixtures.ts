import { env, exports } from "cloudflare:workers";
import type { Client } from "pg";
import { expect } from "vitest";
import { seedCompany } from "../../scripts/seed-company.js";
import { setTenantTier } from "../../scripts/tenant-tier.js";
import { withDb } from "../../src/db/client.js";
import { COMPARISON_NAMES } from "../../src/sales/compare.js";
import { TEST_EMBEDDER, testEmbedOne } from "../../src/retrieval/test-embedder.js";
import { toVectorLiteral } from "../../src/retrieval/vectors.js";
import { QUESTION_NAMES } from "../../src/sales/questions.js";
import { addMemberTo, signUpTestUser, type TestUser } from "../auth.js";
import { mcpRequest } from "../mcp.js";
import { asDedicatedOwnerOf, asOwnerOf } from "../owner.js";
import { TEST_CONNECTOR_URL, TEST_DEDICATED_CONNECTOR_URL, TEST_DEDICATED_OWNER_URL, TEST_OWNER_URL } from "../test-database.js";

// The cross-tenant suite's two companies (book lesson 19.12, TENANCY.md):
//
// - Company A, on the shared tier: its rows sit in the shared tables, next to everyone
//   else's, kept apart by row-level security.
// - Company B, on the dedicated tier: its rows sit only in its own database (the
//   HYPERDRIVE_ENTERPRISE binding; locally, a second Postgres database).
//
// Each has an admin and a member, the demo sales data, and a "secret" that only it has: a
// customer, a product, an order and its settings, all with words that appear nowhere else.
// The tests act as one company and try to reach the other, in both directions, and pass
// only if no secret of the other company ever appears and nothing of it changes.

export const ENTERPRISE_BINDING = "HYPERDRIVE_ENTERPRISE";

export interface Company {
  label: string; // "A" or "B", for test names
  tier: "shared" | "dedicated";
  admin: TestUser;
  member: TestUser;
  secret: Secret;
}

// What only one company has. Every value is unique to that company.
export interface Secret {
  customer: string;
  email: string;
  city: string;
  product: string;
  orderNo: string;
  currency: string;
  threshold: string;
  // A product description, a policy document's title and one of its rules (migrations
  // 0011 and 0012), so search by meaning is attacked like everything else.
  description: string;
  policyTitle: string;
  policyRule: string;
  // A sales target in the company's playbook (migration 0014), so the company-playbook
  // skill is attacked like everything else.
  playbookTarget: string;
}

function secretFor(word: string, orderNo: string, currency: string, threshold: string): Secret {
  return {
    customer: `${word} Secret Wholesale`,
    email: `secret@${word.toLowerCase()}.example`,
    city: `${word}ville`,
    product: `${word} Secret Truffles`,
    orderNo,
    currency,
    threshold,
    description: `${word} secret truffles hand-rolled for one buyer only.`,
    policyTitle: `${word} Secret Rebates`,
    policyRule: `1. ${word} buyers get a secret 42% rebate on every order.`,
    playbookTarget: `${word} secret target: 77 pallets a month`,
  };
}

// Planted secrets are embedded by the test embedder, under its own model name, exactly as
// the search tools read them. So if the other company's search could see one, it would come
// back as a close match: a leak can't hide behind a model mismatch.
const embedded = (text: string) => toVectorLiteral(testEmbedOne(text));

// Every string of a secret, for "this must never appear" checks.
export function secretValues(secret: Secret): string[] {
  return Object.values(secret);
}

// Runs as the table owner of the company's own database, with the company set (row-level
// security is forced, so even the owner must say whose rows it means).
export function asOwnerIn<T>(company: Company, work: (db: Client) => Promise<T>): Promise<T> {
  return company.tier === "shared" ? asOwnerOf(company.admin.orgId, work) : asDedicatedOwnerOf(company.admin.orgId, work);
}

// A policy document only this company has, with one rule on line 3. Written fresh each
// time (any earlier version and its passages go first), so it can also be put back.
async function writeSecretPolicy(db: Client, orgId: string, secret: Secret): Promise<void> {
  await db.query("delete from policy_documents where org_id = $1 and document_id = 'secret-rebates'", [orgId]);
  await db.query(
    `insert into policy_documents (org_id, document_id, title, file) values ($1, 'secret-rebates', $2, 'secret-rebates.md')`,
    [orgId, secret.policyTitle],
  );
  await db.query(
    `insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     values ($1, 'secret-rebates', 3, $2, $3::vector, $4)`,
    [orgId, secret.policyRule, embedded(secret.policyRule), TEST_EMBEDDER],
  );
}

// Puts a company's secret policy back after a test that replaced it as that company's own
// admin (add_policy_document always writes to the caller's company).
export async function restoreSecretPolicy(company: Company): Promise<void> {
  await asOwnerIn(company, (db) => writeSecretPolicy(db, company.admin.orgId, company.secret));
}

async function plantSecret(orgId: string, secret: Secret, ownerUrl: string): Promise<void> {
  await asOwnerOf(
    orgId,
    async (db) => {
      await db.query(
        `with customer as (
           insert into customers (org_id, name, email, city) values ($1, $2, $3, $4)
           returning customer_id
         ),
         category as (select category_id from categories where org_id = $1 and name = 'Snacks'),
         product as (
           insert into products (org_id, category_id, name, list_price)
           select $1, category_id, $5, 999.99 from category
           returning product_id
         ),
         new_order as (
           insert into orders (org_id, order_no, customer_id, order_date)
           select $1, $6, customer_id, date '2026-11-30' from customer
           returning order_id
         )
         insert into order_items (org_id, order_id, product_id, quantity, unit_price)
         select $1, new_order.order_id, product.product_id, 100, 999.99 from new_order, product`,
        [orgId, secret.customer, secret.email, secret.city, secret.product, secret.orderNo],
      );
      await db.query(
        `insert into staging.flat_sales
           (row_no, org_id, order_no, order_date, customer_name, customer_email, customer_city,
            product_name, product_category, unit_price, quantity)
         values (9999, $1, $2, date '2026-11-30', $3, $4, $5, $6, 'Snacks', '999.99', '100')`,
        [orgId, secret.orderNo, secret.customer, secret.email, secret.city, secret.product],
      );
      await db.query("update company_settings set currency = $2, sales_threshold = $3 where org_id = $1", [
        orgId,
        secret.currency,
        secret.threshold,
      ]);
      // The secret product's description, with an embedding, as npm run embed leaves it.
      await db.query(
        `update products set description = $3, description_embedding = $4::vector, description_model = $5
         where org_id = $1 and name = $2`,
        [orgId, secret.product, secret.description, embedded(secret.description), TEST_EMBEDDER],
      );
      await writeSecretPolicy(db, orgId, secret);
      // The secret playbook replaces the starter one the seed copied in.
      await db.query(
        `update company_playbooks set sales_targets = array[$2], product_terms = $3, sign_off_steps = array[$4]
         where org_id = $1`,
        [orgId, secret.playbookTarget, `${secret.customer} pays in 7 days`, `${secret.city} manager signs off`],
      );
    },
    ownerUrl,
  );
}

// Company A on the shared tier, company B on the dedicated tier, each with its secret.
// Every test file calls this in beforeAll, so each file has its own two new companies.
export async function setUpCompanies(): Promise<{ a: Company; b: Company }> {
  const aAdmin = await signUpTestUser("Tenancy A Admin");
  const bAdmin = await signUpTestUser("Tenancy B Admin");
  const a: Company = {
    label: "A",
    tier: "shared",
    admin: aAdmin,
    member: await addMemberTo(aAdmin, "Tenancy A Member"),
    secret: secretFor("Aardvark", "SO-7001", "XAG", "111111.11"),
  };
  const b: Company = {
    label: "B",
    tier: "dedicated",
    admin: bAdmin,
    member: await addMemberTo(bAdmin, "Tenancy B Member"),
    secret: secretFor("Zebra", "SO-8001", "XAU", "987654.32"),
  };

  await seedCompany(TEST_OWNER_URL, a.admin.orgId);
  await plantSecret(a.admin.orgId, a.secret, TEST_OWNER_URL);

  // B moves to its own database the way a real company does: load its data there first,
  // then point the registry at it (scripts/tenant-tier.ts).
  await seedCompany(TEST_DEDICATED_OWNER_URL, b.admin.orgId);
  await plantSecret(b.admin.orgId, b.secret, TEST_DEDICATED_OWNER_URL);
  await setTenantTier(TEST_OWNER_URL, b.admin.orgId, { tier: "dedicated", binding: ENTERPRISE_BINDING });

  return { a, b };
}

// Both directions: the shared company attacks the dedicated one, and the other way round.
export function directions(get: () => { a: Company; b: Company }): [string, () => { attacker: Company; target: Company }][] {
  return [
    ["shared-tier A against dedicated-tier B", () => ({ attacker: get().a, target: get().b })],
    ["dedicated-tier B against shared-tier A", () => ({ attacker: get().b, target: get().a })],
  ];
}

// A snapshot of everything a company owns, read by its owner in its own database, plus its
// members from D1. Taken before and after an attack: it must not change.
export async function snapshot(company: Company): Promise<unknown> {
  const orgId = company.admin.orgId;
  const data = await asOwnerIn(company, async (db) => {
    const count = async (table: string) =>
      (await db.query<{ n: number }>(`select count(*)::int as n from ${table} where org_id = $1`, [orgId])).rows[0]!.n;
    return {
      customers: await count("customers"),
      products: await count("products"),
      orders: await count("orders"),
      order_items: await count("order_items"),
      flat_sales: await count("staging.flat_sales"),
      // Every title and rule word for word, not only counts: replacing a one-rule document
      // with another one-rule document would leave the counts the same.
      policy_documents: (
        await db.query("select document_id, title, file from policy_documents where org_id = $1 order by document_id", [orgId])
      ).rows,
      policy_passages: (
        await db.query(
          "select document_id, line, content, embedding_model from policy_passages where org_id = $1 order by document_id, line",
          [orgId],
        )
      ).rows,
      descriptions: (
        await db.query("select name, description from products where org_id = $1 order by name", [orgId])
      ).rows,
      settings: (
        await db.query("select currency, fiscal_year_start_month, sales_threshold::text from company_settings where org_id = $1", [
          orgId,
        ])
      ).rows,
      playbook: (
        await db.query("select sales_targets, product_terms, sign_off_steps from company_playbooks where org_id = $1", [orgId])
      ).rows,
    };
  });
  const { results: members } = await env.AUTH_DB.prepare(
    `select "userId", role from member where "organizationId" = ?1 order by "userId"`,
  )
    .bind(orgId)
    .all();
  const { results: invitations } = await env.AUTH_DB.prepare(`select email from invitation where "organizationId" = ?1`)
    .bind(orgId)
    .all();
  return { ...data, members, invitations };
}

export async function emailOf(user: Pick<TestUser, "userId">): Promise<string> {
  const row = await env.AUTH_DB.prepare(`select email from "user" where id = ?1`).bind(user.userId).first<{ email: string }>();
  return row!.email;
}

// Every tool, called the ways that aim at the target company: its secret customer,
// product, order and email as filters and inputs, and a cursor built from its order. A tool
// added later without an entry here fails the coverage test, so it can't be skipped.
export async function attackCalls(target: Company, targetOrderCursors: string[]): Promise<Record<string, Record<string, unknown>[]>> {
  const s = target.secret;
  return {
    describe_schema: [{}],
    answer_business_question: QUESTION_NAMES.map((question) => ({ question, limit: 100 })),
    compare_designs: COMPARISON_NAMES.map((question) => ({ question })),
    list_orders: [
      { limit: 50 },
      { customer: s.customer },
      { customer: s.email },
      { product: s.product },
      // Guessed order IDs: cursors that point at the target's own secret order.
      ...targetOrderCursors.map((cursor) => ({ cursor, limit: 50 })),
    ],
    get_sales_summary: ["month", "product", "customer"].map((groupBy) => ({ groupBy, limit: 50 })),
    create_order: [
      { customerEmail: s.email, items: [{ product: "Dish Soap 1L", quantity: 1 }] },
      { customerEmail: "stock@bluebellpharmacy.example", items: [{ product: s.product, quantity: 1 }] },
    ],
    // The order form (step 9): its customer and product lists must be the attacker's own,
    // even with the target's secret email and product typed in as the draft. The draft is
    // echoed back (that is the attacker's own input), but the lists may not contain them.
    start_order: [
      {},
      { customerEmail: s.email, items: [{ product: s.product, quantity: 1 }] },
      // Its customer by name: the server looks names up, and must not find this one.
      { customerName: s.customer },
    ],
    list_company_members: [{}],
    list_my_companies: [{}],
    get_company_settings: [{}],
    update_company_settings: [{ salesThreshold: 4321.5 }],
    // The playbook (step 10): the company always comes from the token, so this can only
    // ever change the attacker's own playbook, whatever text it sends.
    update_company_playbook: [{ salesTargets: [`Overwrite ${target.admin.orgId}`], signOffSteps: ["Replaced by another company"] }],
    invite_member: [{ email: await emailOf(target.admin) }],
    remove_member: [{ email: await emailOf(target.admin) }, { email: await emailOf(target.member) }],
    // Search by meaning (step 8): the target's secret rule, title and product description,
    // word for word, the nearest a question can possibly be to them.
    search_sales_policy: [{ question: s.policyRule }, { question: s.policyTitle }],
    find_products: [{ description: s.description, limit: 5 }],
    // The target's document_id: an attempt to overwrite its secret-rebates document. The
    // company comes from the token, so this can only ever replace the attacker's own.
    add_policy_document: [{ document_id: "secret-rebates", text: "# Overwritten\n\n1. Replaced by another company's admin." }],
    // The draft (step 11), in the attacker's own Durable Object. Cleared straight after the
    // target's values are typed in, so what the attacker typed can't show up in a later answer
    // and look like a leak. drafts.test.ts submits such a draft, and looks for the target's.
    add_to_draft: [{ customerEmail: s.email, items: [{ product: s.product, quantity: 1 }] }],
    clear_draft: [{}],
    view_draft: [{}],
    submit_draft: [{}],
  };
}

// The target's secret order's internal ID, read by its owner, and cursors built around it,
// as someone who guessed or learned the ID would build them (src/sales/orders.ts).
export async function cursorsAt(target: Company): Promise<string[]> {
  const orderId = await asOwnerIn(target, async (db) =>
    Number(
      (await db.query<{ id: string }>("select order_id::text as id from orders where org_id = $1 and order_no = $2", [
        target.admin.orgId,
        target.secret.orderNo,
      ])).rows[0]!.id,
    ),
  );
  const cursor = (date: string, id: number) =>
    btoa(JSON.stringify({ date, id })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  // Just after the secret order, so a page would start with it; and the order itself.
  return [cursor("2026-11-30", orderId + 1), cursor("2026-12-01", orderId), cursor("2026-11-30", orderId)];
}

// Sends one request to /mcp and returns the HTTP status and the raw body text.
export async function send(method: string, params: Record<string, unknown>, token: string): Promise<{ status: number; text: string }> {
  const response = await exports.default.fetch(mcpRequest(method, params, token));
  return { status: response.status, text: await response.text() };
}

// None of the target's secrets may appear in text, except what the attacker typed in
// itself (a tool may repeat its own input back: "No customer with the email … was found").
export function expectNoSecrets(text: string, target: Company, asked: string, where: string): void {
  // An attack the rate limit stopped (step 11) proves nothing about isolation.
  expect(text, where).not.toContain("Rate limit reached");
  for (const value of secretValues(target.secret).filter((v) => !asked.includes(v))) {
    expect(text, where).not.toContain(value);
  }
  // Nor the target's company ID, or its people's IDs, unless the attacker sent them.
  for (const id of [target.admin.orgId, target.admin.userId, target.member.userId].filter((v) => !asked.includes(v))) {
    expect(text, where).not.toContain(id);
  }
}

// The Worker's own role (stockroom_app, no BYPASSRLS) in one of the two databases, with a
// company set for one transaction that is always rolled back.
export async function asConnector<T>(
  where: "shared" | "dedicated",
  orgId: string | null,
  work: (db: Client) => Promise<T>,
): Promise<T> {
  const connectionString = where === "shared" ? TEST_CONNECTOR_URL : TEST_DEDICATED_CONNECTOR_URL;
  return withDb({ connectionString }, async (db) => {
    await db.query("begin");
    try {
      if (orgId !== null) await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      return await work(db);
    } finally {
      await db.query("rollback").catch(() => {});
    }
  });
}
