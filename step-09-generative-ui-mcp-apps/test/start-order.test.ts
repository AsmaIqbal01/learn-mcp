import { beforeAll, describe, expect, it } from "vitest";
import { signUpTestUser, type TestUser } from "./auth.js";
import { asOwnerOf } from "./owner.js";
import { callTool, rpc, useToken } from "./mcp.js";
import { addSecretSale, SECRET_CUSTOMER, SECRET_PRODUCT, seedTestCompany } from "./sales.js";

// start_order (step 9), called through /mcp as Claude or ChatGPT would. It opens the order
// form: it reads the company's customers and products and saves nothing. The cross-tenant
// attack on it is in test/tenancy/tools.test.ts.

interface Options {
  customers: { name: string; email: string; city: string }[];
  products: { name: string; list_price: string }[];
  truncated: { customers: boolean; products: boolean };
  draft: { customerEmail: string | null; items: { product: string; quantity: number }[] };
}

let user: TestUser; // the company that opens the form
let other: TestUser; // another company, with a secret customer and product
let empty: TestUser; // a company with no customers or products yet

beforeAll(async () => {
  user = await signUpTestUser("Form Fatima");
  other = await signUpTestUser("Other Otto");
  empty = await signUpTestUser("Empty Emre");
  await seedTestCompany(user.orgId);
  await seedTestCompany(other.orgId);
  await addSecretSale(other.orgId);
  useToken(user.token);
});

async function startOrder(args: Record<string, unknown>): Promise<Options> {
  const result = await callTool("start_order", args);
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result.structuredContent as unknown as Options;
}

const count = (orgId: string, table: "customers" | "products" | "orders") =>
  asOwnerOf(orgId, async (db) => Number((await db.query(`select count(*) as n from ${table} where org_id = $1`, [orgId])).rows[0].n));

describe("start_order", () => {
  it("lists every customer and product of the caller's company, with catalog prices", async () => {
    const options = await startOrder({});
    expect(options.customers).toHaveLength(await count(user.orgId, "customers"));
    expect(options.products).toHaveLength(await count(user.orgId, "products"));
    expect(options.truncated).toEqual({ customers: false, products: false });
    for (const product of options.products) expect(product.list_price).toMatch(/^\d+\.\d{2}$/);
  });

  it("lists none of another company's customers or products", async () => {
    const options = await startOrder({});
    const text = JSON.stringify(options);
    expect(text).not.toContain(SECRET_CUSTOMER);
    expect(text).not.toContain(SECRET_PRODUCT);
    expect(text).not.toContain("secret@zebra.example");
  });

  it("passes on what the model already knows as the draft, with the email in lower case", async () => {
    const options = await startOrder({
      customerEmail: "Orders@Example.COM",
      items: [{ product: "Dish Soap 1L", quantity: 3 }],
    });
    expect(options.draft).toEqual({ customerEmail: "orders@example.com", items: [{ product: "Dish Soap 1L", quantity: 3 }] });
  });

  it("starts an empty draft when the model knows nothing yet", async () => {
    expect((await startOrder({})).draft).toEqual({ customerEmail: null, items: [] });
  });

  it("saves nothing, and says so for clients that show no form", async () => {
    const before = await count(user.orgId, "orders");
    const result = await callTool("start_order", { customerEmail: "x@example.com", items: [{ product: "Dish Soap 1L", quantity: 1 }] });
    expect(await count(user.orgId, "orders")).toBe(before);
    expect(result.content[0]!.text).toContain("Nothing has been saved");
    expect(result.content[0]!.text).toContain("create_order");
  });

  it("works for a company with no customers or products yet", async () => {
    useToken(empty.token);
    try {
      const options = await startOrder({});
      expect(options.customers).toEqual([]);
      expect(options.products).toEqual([]);
    } finally {
      useToken(user.token);
    }
  });

  it("refuses a company, or any argument it doesn't know, in its input", async () => {
    for (const args of [{ orgId: other.orgId }, { org_id: other.orgId }, { company: other.orgId }]) {
      const result = await callTool("start_order", args);
      expect(result.isError, JSON.stringify(args)).toBe(true);
    }
  });

  it("is marked read-only, so clients know it changes nothing", async () => {
    const tools = ((await rpc("tools/list")).result as { tools: { name: string; annotations?: Record<string, boolean> }[] }).tools;
    expect(tools.find((tool) => tool.name === "start_order")?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
    });
  });
});
