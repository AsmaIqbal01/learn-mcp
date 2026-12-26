import { exports } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { COMPARISON_NAMES } from "../src/sales/compare.js";
import { QUESTION_NAMES } from "../src/sales/questions.js";
import { accessToken, addMemberTo, signUpTestUser, type TestUser } from "./auth.js";
import { callTool, mcpRequest, useToken } from "./mcp.js";
import { addSecretSale, SECRET_CUSTOMER, SECRET_PRODUCT, seedTestCompany } from "./sales.js";

// Sales data is company data: everyone in a company sees that company's sales, and no
// one sees another company's. Only admins can list a company's members.

async function as<T>(user: TestUser, work: () => Promise<T>): Promise<T> {
  useToken(user.token);
  return work();
}

describe("sales are private to their company", () => {
  let alice: TestUser; // company A, admin
  let carol: TestUser; // company A, member
  let bob: TestUser; // company B, which has a secret customer and product

  beforeAll(async () => {
    alice = await signUpTestUser("Alice");
    carol = await addMemberTo(alice, "Carol");
    bob = await signUpTestUser("Bob");
    await seedTestCompany(alice.orgId);
    await seedTestCompany(bob.orgId);
    await addSecretSale(bob.orgId);
  });

  // Every question and comparison, for both people in company A: none may mention
  // company B's secret customer or product.
  for (const [who, user] of [
    ["an admin of another company", () => alice],
    ["a member of another company", () => carol],
  ] as const) {
    describe(who, () => {
      for (const question of QUESTION_NAMES) {
        it(`never sees the other company's sales in ${question}`, async () => {
          const result = await as(user(), () => callTool("answer_business_question", { question, limit: 100 }));
          expect(result.isError).toBeFalsy();
          expect(JSON.stringify(result)).not.toContain("Zebra");
        });
      }

      for (const question of COMPARISON_NAMES) {
        it(`never sees the other company's spreadsheet in compare_designs ${question}`, async () => {
          const result = await as(user(), () => callTool("compare_designs", { question }));
          expect(result.isError).toBeFalsy();
          expect(JSON.stringify(result)).not.toContain("Zebra");
        });
      }
    });
  }

  it("shows the owning company its own secret sale, so the checks above aren't empty", async () => {
    const result = await as(bob, () => callTool("answer_business_question", { question: "top_customers", limit: 1 }));
    expect((result.structuredContent as { rows: { customer: string }[] }).rows[0]!.customer).toBe(SECRET_CUSTOMER);
    const products = await as(bob, () => callTool("answer_business_question", { question: "top_products", limit: 1 }));
    expect(JSON.stringify(products)).toContain(SECRET_PRODUCT);
  });

  it("gives two people in the same company the same answers", async () => {
    const forAlice = await as(alice, () => callTool("answer_business_question", { question: "revenue_by_category" }));
    const forCarol = await as(carol, () => callTool("answer_business_question", { question: "revenue_by_category" }));
    expect(forCarol.structuredContent).toEqual(forAlice.structuredContent);
  });

  it("counts only the caller's own rows in describe_schema", async () => {
    const counts = async (user: TestUser) => {
      const result = await as(user, () => callTool("describe_schema", {}));
      const { tables } = result.structuredContent as { tables: { name: string; rowsInYourCompany: number }[] };
      return Object.fromEntries(tables.map((table) => [table.name, table.rowsInYourCompany]));
    };
    expect(await counts(alice)).toEqual({ customers: 9, categories: 4, products: 13, orders: 124, order_items: 260 });
    expect(await counts(bob)).toEqual({ customers: 10, categories: 4, products: 14, orders: 125, order_items: 261 });
  });

  it("ignores a company ID smuggled into a tool argument", async () => {
    const result = await as(alice, () =>
      callTool("answer_business_question", { question: "top_customers", orgId: bob.orgId, org_id: bob.orgId }),
    );
    // Unknown arguments are refused by the strict input schema; they are never used.
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain("Zebra");
  });

  it("refuses a token for a company the user doesn't belong to", async () => {
    // Alice's own signature-valid token, but naming Bob's company: the membership check
    // on every request refuses it before any tool runs.
    const forged = await accessToken({ sub: alice.userId, org_id: bob.orgId });
    const response = await exports.default.fetch(
      mcpRequest("tools/call", { name: "answer_business_question", arguments: { question: "top_customers" } }, forged),
    );
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain("Zebra");
  });

  it("gives a new company with no sales empty answers, not someone else's", async () => {
    const newcomer = await signUpTestUser("Newcomer");
    const result = await as(newcomer, () => callTool("answer_business_question", { question: "top_customers" }));
    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { rows: unknown[] }).rows).toEqual([]);
    expect(result.content[0]!.text).toContain("No rows");
  });
});

describe("list_company_members", () => {
  let admin: TestUser;
  let member: TestUser;

  beforeEach(async () => {
    admin = await signUpTestUser("Admin Ayesha");
    member = await addMemberTo(admin, "Member Moiz");
  });

  it("refuses a member with a clear 403-style error", async () => {
    const result = await as(member, () => callTool("list_company_members", {}));
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("Forbidden (403)");
    expect(result.content[0]!.text).toContain("only company admins");
    expect(result.structuredContent).toBeUndefined();
  });

  it("lists the company's members, with their roles, for an admin", async () => {
    const result = await as(admin, () => callTool("list_company_members", {}));
    expect(result.isError).toBeFalsy();
    const { members, nextCursor } = result.structuredContent as {
      members: { userId: string; role: string }[];
      nextCursor: string | null;
    };
    expect(members.map(({ userId, role }) => ({ userId, role }))).toEqual([
      { userId: admin.userId, role: "admin" },
      { userId: member.userId, role: "member" },
    ]);
    expect(nextCursor).toBeNull();
  });

  it("never shows people from another company", async () => {
    const outsider = await signUpTestUser("Outsider");
    const result = await as(admin, () => callTool("list_company_members", {}));
    expect(JSON.stringify(result)).not.toContain(outsider.userId);
  });
});
