import { beforeAll, describe, expect, it } from "vitest";
import { TEST_EMBEDDER, testEmbedOne } from "../src/retrieval/test-embedder.js";
import { BGE_M3, toVectorLiteral } from "../src/retrieval/vectors.js";
import { signUpTestUser, type TestUser } from "./auth.js";
import { callTool, useToken } from "./mcp.js";
import { asOwnerOf } from "./owner.js";
import { loadTestPolicies, seedTestCompany } from "./sales.js";

// search_sales_policy and find_products through /mcp, as Claude or ChatGPT would call them,
// with the test embedder (EMBEDDINGS=test). The numbers it gives are predictable, so each
// expectation below can be worked out by hand from src/retrieval/test-embedder.ts.

interface PolicyResult {
  abstained: boolean;
  passages: { title: string; file: string; line: number; text: string; similarity: number }[];
  message: string;
  model: string;
  threshold: number;
}
interface ProductResult {
  abstained: boolean;
  products: { name: string; category: string; list_price: string; description: string; similarity: number }[];
  message: string;
}

let a: TestUser; // company-a's policies: discounts up to 15%
let b: TestUser; // company-b's policies: discounts up to 10%
let empty: TestUser; // no policies loaded
let stale: TestUser; // policies embedded with a model the server isn't using

async function ask(user: TestUser, question: string) {
  useToken(user.token);
  const result = await callTool("search_sales_policy", { question });
  return { ...result, policy: result.structuredContent as unknown as PolicyResult };
}

beforeAll(async () => {
  a = await signUpTestUser("Search Aiza");
  b = await signUpTestUser("Search Bilal");
  empty = await signUpTestUser("Search Esa");
  stale = await signUpTestUser("Search Sami");
  for (const user of [a, b, empty, stale]) await seedTestCompany(user.orgId);
  await loadTestPolicies(a.orgId, "company-a");
  await loadTestPolicies(b.orgId, "company-b");
  // A passage stored as if bge-m3 had embedded it, while the tests embed questions with
  // the test embedder: the two can't be compared.
  await asOwnerOf(stale.orgId, async (db) => {
    await db.query("insert into policy_documents (org_id, document_id, title, file) values ($1, 'discounts', 'Discounts', 'discounts.md')", [
      stale.orgId,
    ]);
    await db.query(
      `insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model)
       values ($1, 'discounts', 5, '1. Up to 5% off without approval.', $2::vector, $3)`,
      [stale.orgId, toVectorLiteral(testEmbedOne("1. Up to 5% off without approval.")), BGE_M3],
    );
  });
});

describe("search_sales_policy: answers that cite", () => {
  it("finds the rule for a question in the user's own words, with its title, file and line", async () => {
    const { isError, policy, content } = await ask(a, "Can I knock 15% off for a brand-new customer?");
    expect(isError).toBeFalsy();
    expect(policy.abstained).toBe(false);
    // Rule 4 of discounts.md, on line 8: "A new customer's first order may get at most 5% off ...".
    expect(policy.passages[0]).toMatchObject({ title: "Discounts", file: "discounts.md", line: 8 });
    expect(policy.passages[0]!.text).toMatch(/^4\. A new customer's first order/);
    for (const passage of policy.passages) expect(passage.similarity).toBeGreaterThanOrEqual(policy.threshold);
    expect(policy).toMatchObject({ model: TEST_EMBEDDER, threshold: 0.3 });
    // The text the model reads tells it to cite, and shows the citation.
    expect(JSON.stringify(content)).toContain("Discounts, line 8");
    expect(policy.message).toMatch(/cite each rule/);
  });

  it("returns at most three passages, best first", async () => {
    const { policy } = await ask(a, "What is the most discount any order can get?");
    expect(policy.passages.length).toBeGreaterThan(0);
    expect(policy.passages.length).toBeLessThanOrEqual(3);
    const similarities = policy.passages.map((p) => p.similarity);
    expect(similarities).toEqual([...similarities].sort((x, y) => y - x));
  });

  it("gives each company its own rule for the same question", async () => {
    const question = "What is the most discount any order can get?";
    const limitRule = (policy: PolicyResult) => policy.passages.find((p) => p.text.startsWith("3. No order may get more than"));
    const forA = (await ask(a, question)).policy;
    const forB = (await ask(b, question)).policy;
    expect(limitRule(forA)?.text).toContain("15%");
    expect(limitRule(forB)?.text).toContain("10%");
    // And never the other's wording.
    expect(JSON.stringify(forA)).not.toContain("10% off list price");
    expect(JSON.stringify(forB)).not.toContain("15% off list price");
  });
});

describe("search_sales_policy: abstaining", () => {
  it("abstains on a question the policies don't cover, with no passage at all", async () => {
    const { isError, policy, content } = await ask(a, "What's the weather like in Lahore tomorrow?");
    expect(isError).toBeFalsy();
    expect(policy.abstained).toBe(true);
    expect(policy.passages).toEqual([]);
    expect(policy.message).toMatch(/don't cover it/);
    // Nothing of any rule reaches the model, so it can't present the closest wrong one.
    expect(JSON.stringify(content)).not.toMatch(/line \d/);
  });

  it("says so when the company has no policies loaded", async () => {
    const { policy } = await ask(empty, "Can I give a new customer a discount?");
    expect(policy.abstained).toBe(true);
    expect(policy.message).toMatch(/no sales policies loaded/);
  });

  it("refuses to compare a question with passages from another model, and says how to fix it", async () => {
    const { policy } = await ask(stale, "Can I give 5% off without approval?");
    expect(policy.abstained).toBe(true);
    expect(policy.message).toContain(`embedded with ${BGE_M3}, not ${TEST_EMBEDDER}`);
    expect(policy.message).toContain("npm run embed");
  });

  it("rejects a question too short to search, with a recoverable error", async () => {
    useToken(a.token);
    expect((await callTool("search_sales_policy", { question: "hi" })).isError).toBe(true);
  });
});

describe("find_products", () => {
  it("finds a product by what it is for, not by its name", async () => {
    useToken(a.token);
    const result = await callTool("find_products", { description: "something to wipe down kitchen counters" });
    const found = result.structuredContent as unknown as ProductResult;
    expect(found.abstained).toBe(false);
    expect(found.products[0]).toMatchObject({ name: "Multi-Surface Spray 750ml", category: "Cleaning" });
    // Today's list price (the latest price it sold at), as money text.
    expect(found.products[0]!.list_price).toMatch(/^\d+\.\d{2}$/);
  });

  it("abstains when nothing in the catalog fits", async () => {
    useToken(a.token);
    const result = await callTool("find_products", { description: "tickets for the cricket final" });
    const found = result.structuredContent as unknown as ProductResult;
    expect(found).toMatchObject({ abstained: true, products: [] });
    expect(found.message).toMatch(/nothing that fits/);
  });

  it("says the descriptions aren't searchable yet when the company's products were never embedded", async () => {
    useToken(empty.token);
    const found = (await callTool("find_products", { description: "something to wipe down kitchen counters" }))
      .structuredContent as unknown as ProductResult;
    expect(found.abstained).toBe(true);
    expect(found.message).toMatch(/npm run embed/);
  });
});

describe("one company's search never returns another company's passage", () => {
  it("doesn't show A company B's rule, even when A asks with B's exact words", async () => {
    const bRule = "3. No order may get more than 10% off list price, for any customer.";
    const { policy, content } = await ask(a, bRule);
    expect(JSON.stringify({ policy, content })).not.toContain(bRule);
    // A gets its own rule 3 instead: the check can't pass by returning nothing.
    expect(policy.passages.some((p) => p.text.startsWith("3. No order may get more than 15%"))).toBe(true);
  });

  it("doesn't show B company A's rule either", async () => {
    const aRule = "3. No order may get more than 15% off list price, whoever approves it.";
    const { policy } = await ask(b, aRule);
    expect(JSON.stringify(policy)).not.toContain(aRule);
    expect(policy.passages.some((p) => p.text.startsWith("3. No order may get more than 10%"))).toBe(true);
  });
});
