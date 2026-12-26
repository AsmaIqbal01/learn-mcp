import { beforeAll, describe, expect, it } from "vitest";
import { QUESTION_NAMES } from "../src/sales/questions.js";
import { signUpTestUser, type TestUser } from "./auth.js";
import { callTool, rpc, useToken } from "./mcp.js";
import { seedTestCompany } from "./sales.js";

// The three read-only sales tools, called through /mcp exactly as Claude or ChatGPT
// would, for a signed-in user whose company holds a copy of the demo data.

let user: TestUser;

beforeAll(async () => {
  user = await signUpTestUser("Sales Sana");
  await seedTestCompany(user.orgId);
  useToken(user.token);
});

type Rows = Record<string, string | number | null>[];

describe("the tool list", () => {
  it("offers the sales and company tools, with the right annotations, and no notes tools", async () => {
    const body = await rpc("tools/list");
    const tools = (body.result as { tools: { name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }[] })
      .tools;
    // [readOnlyHint, destructiveHint] for each tool. In MCP, "destructive" means more than
    // adding: remove_member takes access away and update_company_settings overwrites the
    // old values, while create_order and invite_member only add rows.
    const expected: Record<string, [boolean, boolean]> = {
      answer_business_question: [true, false],
      compare_designs: [true, false],
      create_order: [false, false],
      describe_schema: [true, false],
      get_company_settings: [true, false],
      get_sales_summary: [true, false],
      invite_member: [false, false],
      list_company_members: [true, false],
      list_my_companies: [true, false],
      list_orders: [true, false],
      remove_member: [false, true],
      update_company_settings: [false, true],
      // Overwrites the company's playbook (step 10), like update_company_settings.
      update_company_playbook: [false, true],
      // Search by meaning (step 8): both only read.
      search_sales_policy: [true, false],
      find_products: [true, false],
      // Replaces a document of the same name, so destructive, like update_company_settings.
      add_policy_document: [false, true],
      // The order form (step 9): it only reads; the form's own create_order call writes.
      start_order: [true, false],
      // The draft order (step 11). Clearing it throws the user's work away; submitting only adds.
      add_to_draft: [false, false],
      view_draft: [true, false],
      clear_draft: [false, true],
      submit_draft: [false, false],
    };
    expect(tools.map((tool) => tool.name).sort()).toEqual(Object.keys(expected).sort());
    for (const tool of tools) {
      expect([tool.annotations?.readOnlyHint, tool.annotations?.destructiveHint ?? false], tool.name).toEqual(expected[tool.name]);
    }
  });
});

describe("describe_schema", () => {
  it("describes the five tables, with the company first in every key", async () => {
    const result = await callTool("describe_schema", {});
    expect(result.isError).toBeFalsy();
    const { tables } = result.structuredContent as {
      tables: { name: string; rowsInYourCompany: number; primaryKey: string; foreignKeys: string[]; columns: { name: string; type: string }[] }[];
    };
    expect(tables.map((table) => table.name)).toEqual(["customers", "categories", "products", "orders", "order_items"]);
    for (const table of tables) {
      expect(table.primaryKey).toMatch(/^PRIMARY KEY \(org_id, /);
      for (const foreignKey of table.foreignKeys) expect(foreignKey).toMatch(/^FOREIGN KEY \(org_id, /);
      expect(table.columns[0]).toEqual({ name: "org_id", type: "company_id", nullable: false });
    }
    const counts = Object.fromEntries(tables.map((table) => [table.name, table.rowsInYourCompany]));
    expect(counts).toEqual({ customers: 9, categories: 4, products: 13, orders: 124, order_items: 260 });
  });

  it("refuses any argument, such as a company ID", async () => {
    const result = await callTool("describe_schema", { orgId: "demo" });
    expect(result.isError).toBe(true);
  });
});

describe("answer_business_question", () => {
  it("answers every one of the ten questions", async () => {
    expect(QUESTION_NAMES).toHaveLength(10);
    for (const question of QUESTION_NAMES) {
      const result = await callTool("answer_business_question", { question });
      expect(result.isError, question).toBeFalsy();
      expect(result.content[0]!.text, question).not.toContain("could not be read");
    }
  });

  it("adds up monthly revenue to the same total as the order items: 12 months, 7222.21", async () => {
    const result = await callTool("answer_business_question", { question: "monthly_revenue" });
    const rows = (result.structuredContent as { rows: Rows }).rows;
    expect(rows).toHaveLength(12);
    expect(rows[0]!.month).toBe("2025-12");
    expect(rows[11]!.month).toBe("2026-11");
    const cents = rows.reduce((sum, row) => sum + Math.round(Number(row.revenue) * 100), 0);
    expect(cents).toBe(722221);
  });

  it("narrows to a period and a limit, and says when there's more", async () => {
    const result = await callTool("answer_business_question", {
      question: "top_products",
      from: "2026-06-01",
      to: "2026-08-31",
      limit: 3,
    });
    const { rows, truncated, period } = result.structuredContent as { rows: Rows; truncated: boolean; period: unknown };
    expect(rows).toHaveLength(3);
    expect(truncated).toBe(true);
    expect(period).toEqual({ from: "2026-06-01", to: "2026-08-31" });
    expect(result.content[0]!.text).toContain("More rows exist");
  });

  it("finds the cleaning products whose price went up in June", async () => {
    const result = await callTool("answer_business_question", { question: "price_changes" });
    const rows = (result.structuredContent as { rows: Rows }).rows;
    expect(rows.map((row) => row.product)).toEqual(["Dish Soap 1L", "Multi-Surface Spray 750ml", "Sponges (pack of 10)"]);
    expect(rows[0]).toMatchObject({ lowest_price: "3.20", highest_price: "3.52", list_price: "3.52" });
  });

  it("returns clear errors for a period that ends before it starts, a non-date and an unknown question", async () => {
    const backwards = await callTool("answer_business_question", {
      question: "monthly_revenue",
      from: "2026-06-01",
      to: "2026-01-01",
    });
    expect(backwards.isError).toBe(true);
    expect(backwards.content[0]!.text).toContain("Swap from and to");

    const notADate = await callTool("answer_business_question", { question: "monthly_revenue", from: "2026-02-30" });
    expect(notADate.isError).toBe(true);

    const unknown = await callTool("answer_business_question", { question: "drop_tables" });
    expect(unknown.isError).toBe(true);
  });

  it("refuses SQL and other extra arguments", async () => {
    const result = await callTool("answer_business_question", {
      question: "top_customers",
      sql: "select * from customers",
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain("Corner Fresh Market");
  });
});

describe("compare_designs", () => {
  it("finds Bluebell Pharmacy's two cities in the spreadsheet, and one in the customers table", async () => {
    const result = await callTool("compare_designs", { question: "customer_details" });
    expect(result.isError).toBeFalsy();
    const { differences } = result.structuredContent as { differences: string[] };
    const bluebell = differences.find((line) => line.includes("Bluebell Pharmacy"));
    expect(bluebell).toContain("2 different cities");
    expect(bluebell).toContain("York on 24 rows");
    expect(bluebell).toContain("Harrogate on 9 rows");
    expect(bluebell).toContain("stores one: Harrogate");
  });

  it("shows revenue the spreadsheet can't add up because of lists in cells", async () => {
    const result = await callTool("compare_designs", { question: "revenue_by_category" });
    const { differences } = result.structuredContent as { differences: string[] };
    expect(differences).toHaveLength(3); // Cleaning, Snacks and Beverages each have one list row
    for (const line of differences) expect(line).toContain("1NF problem");
  });

  it("spots the cells that hold several products and the prices kept on purpose", async () => {
    const result = await callTool("compare_designs", { question: "product_list" });
    const { differences } = result.structuredContent as { differences: string[] };
    expect(differences[0]).toBe("The spreadsheet has 16 different product texts; the products table has 13 products.");
    expect(differences.filter((line) => line.startsWith("1NF problem"))).toHaveLength(3);
    expect(differences.filter((line) => line.startsWith("A copy on purpose"))).toHaveLength(3);
  });

  it("tells a company with no spreadsheet that there's nothing to compare", async () => {
    const fresh = await signUpTestUser("Fresh Farid");
    useToken(fresh.token);
    try {
      const result = await callTool("compare_designs", { question: "customer_details" });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain("no old spreadsheet");
    } finally {
      useToken(user.token);
    }
  });
});
