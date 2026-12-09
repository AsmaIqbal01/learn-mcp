import { beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db/client.js";
import { signUpTestUser, type TestUser } from "./auth.js";
import { callTool, useToken } from "./mcp.js";
import { addSecretSale, SECRET_PRODUCT, seedTestCompany } from "./sales.js";
import { TEST_OWNER_URL } from "./test-database.js";

// create_order, called through /mcp as Claude or ChatGPT would. The company starts with a
// copy of the demo data: 124 orders (SO-0001 to SO-0124), 7222.21 in revenue.

const BLUEBELL = "stock@bluebellpharmacy.example";
const OWNER = { connectionString: TEST_OWNER_URL };

interface Created {
  order: {
    order_no: string;
    order_date: string;
    customer: string;
    items: { product: string; quantity: number; unit_price: string; line_total: string }[];
    total: string;
  };
}

let user: TestUser;
let other: TestUser; // another company, with a customer and product only it has

beforeAll(async () => {
  user = await signUpTestUser("Ordering Olu");
  other = await signUpTestUser("Other Oona");
  await seedTestCompany(user.orgId);
  await seedTestCompany(other.orgId);
  await addSecretSale(other.orgId);
  useToken(user.token);
});

// How many orders and items the company has, read directly as the owner.
async function counts(orgId: string): Promise<{ orders: number; items: number }> {
  return withDb(OWNER, async (db) => {
    const { rows } = await db.query<{ orders: number; items: number }>(
      `select (select count(*)::int from orders where org_id = $1)      as orders,
              (select count(*)::int from order_items where org_id = $1) as items`,
      [orgId],
    );
    return rows[0]!;
  });
}

async function create(args: Record<string, unknown>): Promise<Created> {
  const result = await callTool("create_order", args);
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result.structuredContent as unknown as Created;
}

describe("create_order", () => {
  it("saves the order and its items, at today's catalog prices, with the next number", async () => {
    const before = await counts(user.orgId);
    const { order } = await create({
      customerEmail: "Stock@BluebellPharmacy.example", // any case
      orderDate: "2026-12-01",
      items: [
        { product: "dish soap 1l", quantity: 3 }, // any case
        { product: "Black Tea (240 bags)", quantity: 2 },
      ],
    });

    expect(order).toEqual({
      order_no: "SO-0125",
      order_date: "2026-12-01",
      customer: "Bluebell Pharmacy",
      items: [
        { product: "Dish Soap 1L", quantity: 3, unit_price: "3.52", line_total: "10.56" },
        { product: "Black Tea (240 bags)", quantity: 2, unit_price: "7.25", line_total: "14.50" },
      ],
      total: "25.06",
    });
    expect(await counts(user.orgId)).toEqual({ orders: before.orders + 1, items: before.items + 2 });

    // The other tools see it straight away.
    const listed = await callTool("list_orders", { customer: "bluebell", limit: 1 });
    expect((listed.structuredContent as { orders: { order_no: string; total: string }[] }).orders[0]).toMatchObject({
      order_no: "SO-0125",
      total: "25.06",
    });
    const summary = await callTool("get_sales_summary", { groupBy: "month", from: "2026-12-01", to: "2026-12-01" });
    expect((summary.structuredContent as { totals: { revenue: string } }).totals.revenue).toBe("25.06");
  });

  it("dates the order today (UTC) when no date is given", async () => {
    const { order } = await create({ customerEmail: BLUEBELL, items: [{ product: "Dish Soap 1L", quantity: 1 }] });
    expect(order.order_date).toBe(new Date().toISOString().slice(0, 10));
  });

  it("saves nothing when an item fails halfway, not even the order header", async () => {
    // Plant a failure the tool can't see coming: a trigger that refuses an order item
    // with quantity 7777 for this company only (other test files share this database).
    // The header and the first item are already inserted when it fires.
    const fn = `fail_item_${user.orgId.replace(/-/g, "_")}`;
    await withDb(OWNER, async (db) => {
      await db.query(
        `create function public.${fn}() returns trigger language plpgsql as $$
         begin raise exception 'planted failure: this item is refused'; end $$`,
      );
      await db.query(
        `create trigger ${fn} before insert on order_items for each row
         when (new.org_id = '${user.orgId}' and new.quantity = 7777) execute function public.${fn}()`,
      );
    });

    try {
      const before = await counts(user.orgId);
      const result = await callTool("create_order", {
        customerEmail: BLUEBELL,
        orderDate: "2026-12-02",
        items: [
          { product: "Dish Soap 1L", quantity: 1 },
          { product: "Black Tea (240 bags)", quantity: 7777 },
        ],
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain("nothing was saved");
      // The error doesn't hand the database's message to the model.
      expect(result.content[0]!.text).not.toContain("planted failure");

      // The rollback undid everything: no half-saved order, no stray header.
      expect(await counts(user.orgId)).toEqual(before);
      const headers = await withDb(OWNER, async (db) =>
        (await db.query("select count(*)::int as n from orders where org_id = $1 and order_date = '2026-12-02'", [user.orgId]))
          .rows[0]!.n,
      );
      expect(headers).toBe(0);
    } finally {
      await withDb(OWNER, async (db) => {
        await db.query(`drop trigger if exists ${fn} on order_items`);
        await db.query(`drop function if exists public.${fn}()`);
      });
    }

    // And with the failure gone, the same order goes through, numbered with no gap.
    const before = await counts(user.orgId);
    await create({ customerEmail: BLUEBELL, orderDate: "2026-12-02", items: [{ product: "Dish Soap 1L", quantity: 1 }] });
    expect((await counts(user.orgId)).orders).toBe(before.orders + 1);
  });

  it("gives two orders created at the same moment two different, consecutive numbers", async () => {
    const order = { customerEmail: BLUEBELL, orderDate: "2026-12-03", items: [{ product: "Dish Soap 1L", quantity: 1 }] };
    const [a, b] = await Promise.all([create(order), create(order)]);
    const numbers = [a.order.order_no, b.order.order_no].map((no) => Number(no.slice(3))).sort((x, y) => x - y);
    expect(numbers[1]).toBe(numbers[0]! + 1);
  });

  it("answers a missing customer or product the same way as another company's, and saves nothing", async () => {
    const before = await counts(user.orgId);
    const otherBefore = await counts(other.orgId);
    const ask = (customerEmail: string, product: string) =>
      callTool("create_order", { customerEmail, items: [{ product, quantity: 1 }] });

    const noCustomer = await ask("nobody@nowhere.example", "Dish Soap 1L");
    const theirCustomer = await ask("secret@zebra.example", "Dish Soap 1L");
    const noProduct = await ask(BLUEBELL, "Imaginary Widget");
    const theirProduct = await ask(BLUEBELL, SECRET_PRODUCT);

    for (const result of [noCustomer, theirCustomer, noProduct, theirProduct]) {
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain("Nothing was saved");
    }
    // Word for word the same, once the name asked about is taken out.
    expect(noCustomer.content[0]!.text.replace("nobody@nowhere.example", "X")).toBe(
      theirCustomer.content[0]!.text.replace("secret@zebra.example", "X"),
    );
    expect(noProduct.content[0]!.text.replace("Imaginary Widget", "X")).toBe(
      theirProduct.content[0]!.text.replace(SECRET_PRODUCT, "X"),
    );

    expect(await counts(user.orgId)).toEqual(before);
    expect(await counts(other.orgId)).toEqual(otherBefore);
  });

  it("names every product it couldn't find", async () => {
    const result = await callTool("create_order", {
      customerEmail: BLUEBELL,
      items: [
        { product: "Dish Soap 1L", quantity: 1 },
        { product: "Moon Cheese", quantity: 1 },
        { product: "Sun Cream", quantity: 1 },
      ],
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('"Moon Cheese", "Sun Cream"');
  });

  it("refuses bad input before touching the database", async () => {
    const before = await counts(user.orgId);
    const bad: Record<string, unknown>[] = [
      { customerEmail: "not-an-email", items: [{ product: "Dish Soap 1L", quantity: 1 }] },
      { customerEmail: BLUEBELL, items: [] },
      { customerEmail: BLUEBELL, items: [{ product: "Dish Soap 1L", quantity: 0 }] },
      { customerEmail: BLUEBELL, items: [{ product: "Dish Soap 1L", quantity: 1.5 }] },
      { customerEmail: BLUEBELL, items: [{ product: "Dish Soap 1L", quantity: 1 }, { product: "dish soap 1l", quantity: 2 }] },
      { customerEmail: BLUEBELL, orderDate: "2099-01-01", items: [{ product: "Dish Soap 1L", quantity: 1 }] },
      { customerEmail: BLUEBELL, orderDate: "2026-02-30", items: [{ product: "Dish Soap 1L", quantity: 1 }] },
      // No way to pass a company, a price or an order number.
      { customerEmail: BLUEBELL, orgId: other.orgId, items: [{ product: "Dish Soap 1L", quantity: 1 }] },
      { customerEmail: BLUEBELL, items: [{ product: "Dish Soap 1L", quantity: 1, unit_price: "0.01" }] },
      { customerEmail: BLUEBELL, order_no: "SO-0001", items: [{ product: "Dish Soap 1L", quantity: 1 }] },
    ];
    for (const args of bad) {
      const result = await callTool("create_order", args);
      expect(result.isError, JSON.stringify(args)).toBe(true);
    }
    expect(await counts(user.orgId)).toEqual(before);
  });
});
