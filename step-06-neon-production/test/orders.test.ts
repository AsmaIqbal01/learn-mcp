import { beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db/client.js";
import { encodeCursor } from "../src/sales/orders.js";
import { signUpTestUser, type TestUser } from "./auth.js";
import { callTool, useToken } from "./mcp.js";
import { addSecretSale, SECRET_CUSTOMER, SECRET_PRODUCT, seedTestCompany } from "./sales.js";
import { TEST_OWNER_URL } from "./test-database.js";

// list_orders and get_sales_summary, called through /mcp as Claude or ChatGPT would, for a
// company holding a copy of the demo data (124 orders, 7222.21 in revenue).

interface Order {
  order_no: string;
  order_date: string;
  customer: string;
  city: string;
  items: number;
  units: number;
  total: string;
}
interface Page {
  orders: Order[];
  page: { orders: number; revenue: string };
  nextCursor: string | null;
}

let user: TestUser; // the company the tests page through
let other: TestUser; // another company, with a secret customer and product

beforeAll(async () => {
  user = await signUpTestUser("Paging Priya");
  other = await signUpTestUser("Other Omar");
  await seedTestCompany(user.orgId);
  await seedTestCompany(other.orgId);
  await addSecretSale(other.orgId);
  useToken(user.token);
});

async function listOrders(args: Record<string, unknown>): Promise<Page> {
  const result = await callTool("list_orders", args);
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result.structuredContent as unknown as Page;
}

// Follows nextCursor until the last page, the way a model would.
async function allPages(args: Record<string, unknown>): Promise<Page[]> {
  const pages: Page[] = [];
  let cursor: string | null = null;
  do {
    const page = await listOrders({ ...args, ...(cursor ? { cursor } : {}) });
    pages.push(page);
    cursor = page.nextCursor;
  } while (cursor && pages.length < 50);
  return pages;
}

// Newest first: by date, and by order number within a day (order numbers grow with IDs here).
function isNewestFirst(orders: Order[]): boolean {
  return orders.every((o, i) => i === 0 || orders[i - 1]!.order_date >= o.order_date);
}

describe("list_orders", () => {
  it("pages through every order exactly once, newest first", async () => {
    const pages = await allPages({ limit: 50 });
    expect(pages.map((p) => p.orders.length)).toEqual([50, 50, 24]);
    expect(pages.at(-1)!.nextCursor).toBeNull();

    const orders = pages.flatMap((p) => p.orders);
    expect(new Set(orders.map((o) => o.order_no)).size).toBe(124); // no repeats, none missing
    expect(isNewestFirst(orders)).toBe(true);

    // Every page's summary adds up, and together they make the company's revenue.
    const cents = pages.reduce((sum, p) => sum + Math.round(Number(p.page.revenue) * 100), 0);
    expect((cents / 100).toFixed(2)).toBe("7222.21");
  });

  it("defaults to 20 orders a page, and gives a short text summary with the cursor", async () => {
    const result = await callTool("list_orders", {});
    const page = result.structuredContent as unknown as Page;
    expect(page.orders).toHaveLength(20);
    expect(page.nextCursor).toBeTypeOf("string");
    expect(result.content[0]!.text).toContain(page.nextCursor!);
  });

  it("isn't thrown off by a new order created while the model is paging", async () => {
    // This is why it uses a cursor, not an offset. Page 1, then a brand-new order (the
    // newest of all, which an offset would push into page 2's place), then page 2.
    const first = await listOrders({ limit: 10 });
    await withDb({ connectionString: TEST_OWNER_URL }, (db) =>
      db.query(
        `insert into orders (org_id, order_no, customer_id, order_date)
         select $1::text, 'SO-8888', customer_id, date '2026-12-31' from customers where org_id = $1::text limit 1`,
        [user.orgId],
      ),
    );
    const second = await listOrders({ limit: 10, cursor: first.nextCursor });

    const firstNos = first.orders.map((o) => o.order_no);
    const secondNos = second.orders.map((o) => o.order_no);
    expect(secondNos.filter((no) => firstNos.includes(no))).toEqual([]); // no repeats
    expect(secondNos).not.toContain("SO-8888");
    // Page 2 starts right after page 1's last order.
    expect(second.orders[0]!.order_date <= first.orders.at(-1)!.order_date).toBe(true);

    // Clean up, so the other tests still see 124 orders.
    await withDb({ connectionString: TEST_OWNER_URL }, (db) =>
      db.query("delete from orders where org_id = $1 and order_no = 'SO-8888'", [user.orgId]),
    );
  });

  it("filters by period, and every filtered page stays inside it", async () => {
    const orders = (await allPages({ from: "2026-06-01", to: "2026-06-30", limit: 7 })).flatMap((p) => p.orders);
    expect(orders.length).toBeGreaterThan(0);
    for (const o of orders) expect(o.order_date >= "2026-06-01" && o.order_date <= "2026-06-30").toBe(true);
  });

  it("filters by customer and by product, ignoring case", async () => {
    const bluebell = (await allPages({ customer: "bluebell", limit: 50 })).flatMap((p) => p.orders);
    expect(bluebell.length).toBeGreaterThan(1);
    for (const o of bluebell) expect(o.customer).toBe("Bluebell Pharmacy");

    // The same count the database gives for orders containing a product named like "soap".
    const expected = await withDb({ connectionString: TEST_OWNER_URL }, async (db) => {
      const { rows } = await db.query<{ n: number }>(
        `select count(distinct i.order_id)::int as n
         from order_items i join products p on p.org_id = i.org_id and p.product_id = i.product_id
         where i.org_id = $1 and p.name ilike '%soap%'`,
        [user.orgId],
      );
      return rows[0]!.n;
    });
    expect(expected).toBeGreaterThan(0);
    const soap = (await allPages({ product: "SOAP", limit: 50 })).flatMap((p) => p.orders);
    expect(soap).toHaveLength(expected);
  });

  it("treats % and _ in a filter as plain text, not wildcards", async () => {
    const page = await listOrders({ customer: "%" });
    expect(page.orders).toEqual([]);
  });

  it("refuses a cursor it didn't make, with a way forward", async () => {
    for (const cursor of ["not-a-cursor", btoa("{}"), encodeCursor({ date: "2026-01-01", id: 1 }).slice(0, -2)]) {
      const result = await callTool("list_orders", { cursor });
      expect(result.isError, cursor).toBe(true);
      expect(result.content[0]!.text).toContain("without a cursor");
    }
  });

  it("refuses a period that ends before it starts, and any extra argument", async () => {
    expect((await callTool("list_orders", { from: "2026-06-30", to: "2026-06-01" })).isError).toBe(true);
    expect((await callTool("list_orders", { orgId: other.orgId })).isError).toBe(true);
    expect((await callTool("list_orders", { limit: 500 })).isError).toBe(true);
  });

  it("never shows another company's orders, even when filtering for them", async () => {
    const all = (await allPages({ limit: 50 })).flatMap((p) => p.orders);
    expect(all.map((o) => o.order_no)).not.toContain("SO-9999");
    expect((await listOrders({ customer: SECRET_CUSTOMER })).orders).toEqual([]);
    expect((await listOrders({ product: SECRET_PRODUCT })).orders).toEqual([]);
  });
});

describe("get_sales_summary", () => {
  interface Summary {
    totals: { orders: number; revenue: string };
    groups: Record<string, string | number | null>[];
    truncated: boolean;
  }
  async function summary(args: Record<string, unknown>): Promise<Summary> {
    const result = await callTool("get_sales_summary", args);
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    return result.structuredContent as unknown as Summary;
  }

  it("gives the company's totals and one row per month that add up to them", async () => {
    const s = await summary({ groupBy: "month" });
    expect(s.totals).toEqual({ orders: 124, revenue: "7222.21" });
    expect(s.groups).toHaveLength(12);
    expect(s.truncated).toBe(false);
    const cents = s.groups.reduce((sum, g) => sum + Math.round(Number(g.revenue) * 100), 0);
    expect((cents / 100).toFixed(2)).toBe("7222.21");
  });

  it("ranks products and customers, and says when it cut the list short", async () => {
    const products = await summary({ groupBy: "product", limit: 3 });
    expect(products.groups).toHaveLength(3);
    expect(products.truncated).toBe(true);
    const revenues = products.groups.map((g) => Number(g.revenue));
    expect(revenues).toEqual([...revenues].sort((a, b) => b - a));

    const customers = await summary({ groupBy: "customer" });
    expect(customers.groups.map((g) => g.customer)).toContain("Bluebell Pharmacy");
  });

  it("narrows to a period", async () => {
    const june = await summary({ groupBy: "month", from: "2026-06-01", to: "2026-06-30" });
    expect(june.groups.map((g) => g.month)).toEqual(["2026-06"]);
    expect(june.totals.orders).toBe(june.groups[0]!.orders);
  });

  it("returns zero totals, not an error, for a period with no sales", async () => {
    const s = await summary({ groupBy: "product", from: "2030-01-01" });
    expect(s.totals).toEqual({ orders: 0, revenue: "0.00" });
    expect(s.groups).toEqual([]);
  });

  it("never counts another company's sales", async () => {
    const customers = await summary({ groupBy: "customer", limit: 50 });
    const products = await summary({ groupBy: "product", limit: 50 });
    expect(customers.groups.map((g) => g.customer)).not.toContain(SECRET_CUSTOMER);
    expect(products.groups.map((g) => g.product)).not.toContain(SECRET_PRODUCT);
  });

  it("refuses an unknown grouping or an extra argument", async () => {
    expect((await callTool("get_sales_summary", { groupBy: "city" })).isError).toBe(true);
    expect((await callTool("get_sales_summary", { groupBy: "month", orgId: other.orgId })).isError).toBe(true);
  });
});
