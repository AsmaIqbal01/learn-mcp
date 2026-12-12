import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db/client.js";
import { asAdmin, asOwnerOf } from "./owner.js";

// These run inside the Workers runtime, like production, against the run's own Postgres
// (test/global-setup.ts), so they prove pg really connects from a Worker. env.HYPERDRIVE
// is the Worker's own path, as the connector role; asOwnerOf reads, as one company, the
// staging copies the connector isn't allowed to see.

describe("withDb", () => {
  it("connects from the Worker and runs a query", async () => {
    const value = await withDb(env.HYPERDRIVE, async (db) => {
      const { rows } = await db.query<{ answer: number }>("select 41 + 1 as answer");
      return rows[0]?.answer;
    });
    expect(value).toBe(42);
  });

  it("sees the schema the migration runner created", async () => {
    const exists = await withDb(env.HYPERDRIVE, async (db) => {
      const { rows } = await db.query<{ table: string | null }>("select to_regclass('public.schema_migrations') as table");
      return rows[0]?.table;
    });
    expect(exists).toBe("schema_migrations");
  });

  it("turns a dropped connection into a rejected promise, not a crash", async () => {
    // The server ends this connection from its side mid-request, the way a Neon compute
    // scaling to zero would. The error listener in withDb keeps the "error" event from
    // crashing the request (Vitest would fail the run on an unhandled error), and the
    // caller gets an ordinary rejection it can turn into a tool error.
    await expect(
      withDb(env.HYPERDRIVE, (db) => db.query("select pg_terminate_backend(pg_backend_pid())")),
    ).rejects.toThrow();
  });

  it("loads the flat spreadsheet with the problems the next migrations fix", async () => {
    const stats = await asOwnerOf("demo", async (db) => {
      const { rows } = await db.query<{
        rows: number;
        orders: number;
        first_day: string;
        last_day: string;
        multi_product_rows: number;
        bluebell_cities: number;
      }>(`
        select count(*)::int                                                     as rows,
               count(distinct order_no)::int                                     as orders,
               min(order_date)::text                                             as first_day,
               max(order_date)::text                                             as last_day,
               (count(*) filter (where product_name like '%;%'))::int            as multi_product_rows,
               (count(distinct customer_city)
                  filter (where customer_name = 'Bluebell Pharmacy'))::int       as bluebell_cities
        from staging.flat_sales
        -- Only the demo company's rows: other test files seed their own companies into
        -- this same database, in any order.
        where org_id = 'demo'`);
      return rows[0];
    });
    expect(stats).toEqual({
      rows: 256,
      orders: 124,
      first_day: "2025-12-01",
      last_day: "2026-11-30",
      multi_product_rows: 3, // not even 1NF
      bluebell_cities: 2, // the update anomaly, already happened
    });
  });

  it("normalizes to 3NF without losing a line, a unit or a penny", async () => {
    const stats = await asOwnerOf("demo", async (db) => {
      // The demo company only, as in the test above: other files add their own companies.
      const { rows } = await db.query<Record<string, string | number>>(`
        select (select count(*)::int from staging.sales_1nf where org_id = 'demo')                    as lines_1nf,
               (select count(*)::int from order_items where org_id = 'demo')                          as order_items,
               (select count(*)::int from orders where org_id = 'demo')                               as orders,
               (select count(*)::int from customers where org_id = 'demo')                            as customers,
               (select count(*)::int from products where org_id = 'demo')                             as products,
               (select count(*)::int from categories where org_id = 'demo')                           as categories,
               (select sum(unit_price * quantity)::text from staging.sales_1nf where org_id = 'demo') as revenue_1nf,
               (select sum(unit_price * quantity)::text from order_items where org_id = 'demo')       as revenue_final,
               (select city from customers where org_id = 'demo' and name = 'Bluebell Pharmacy')      as bluebell_city`);
      return rows[0];
    });
    expect(stats).toEqual({
      lines_1nf: 260, // 256 rows, with the 3 multi-product cells split into 7 lines
      order_items: 260,
      orders: 124,
      customers: 9,
      products: 13,
      categories: 4,
      revenue_1nf: "7222.21",
      revenue_final: "7222.21",
      bluebell_city: "Harrogate", // one city now: the latest order's
    });
  });

  it("refuses a row of one company that points at another company's row", async () => {
    // The company is in every key, so the foreign key itself refuses this, whatever the
    // code does. As the superuser, which bypasses row-level security: this checks the key
    // on its own, not the policies. Rolled back, because other test files share this database.
    const error = await asAdmin(async (db) => {
      await db.query("begin");
      try {
        await db.query(
          `insert into orders (org_id, order_no, customer_id, order_date)
           values ('acme', 'SO-0001', (select customer_id from customers where org_id = 'demo' limit 1), '2026-12-01')`,
        );
        return null;
      } catch (caught) {
        return caught as { code?: string; constraint?: string };
      } finally {
        await db.query("rollback");
      }
    });
    expect(error?.code).toBe("23503"); // foreign_key_violation
    expect(error?.constraint).toBe("orders_org_id_customer_id_fkey");
  });

  it("rejects cleanly when the database can't be reached", async () => {
    // Port 1 has no Postgres behind it.
    await expect(
      withDb({ connectionString: "postgres://nobody:nothing@localhost:1/none" }, async () => "unreachable"),
    ).rejects.toThrow();
  });
});
