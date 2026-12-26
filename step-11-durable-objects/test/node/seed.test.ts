import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "../../scripts/migrate.js";
import { seedCompany } from "../../scripts/seed-company.js";
import { TEST_DATABASE_URL } from "../test-database.js";

// A brand-new database on the local Docker Postgres with every real migration applied,
// so the seed runs against exactly the schema the branches have.

const dbName = `seed_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const dbUrl = TEST_DATABASE_URL.replace(/\/[^/]+$/, `/${dbName}`);

async function on<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

// What a company has, in natural keys only, so two companies can be compared.
async function snapshot(orgId: string) {
  return on(dbUrl, async (db) => {
    const { rows } = await db.query(
      `select o.order_no, o.order_date::text, c.email, c.city, p.name as product,
              cat.name as category, p.list_price::text, i.quantity, i.unit_price::text
       from order_items i
       join orders o     on o.org_id = i.org_id and o.order_id = i.order_id
       join customers c  on c.org_id = o.org_id and c.customer_id = o.customer_id
       join products p   on p.org_id = i.org_id and p.product_id = i.product_id
       join categories cat on cat.org_id = p.org_id and cat.category_id = p.category_id
       where i.org_id = $1
       order by o.order_no, p.name`,
      [orgId],
    );
    return rows;
  });
}

beforeAll(async () => {
  await on(TEST_DATABASE_URL, (db) => db.query(`create database ${dbName}`));
  await migrate(dbUrl);
});

afterAll(async () => {
  await on(TEST_DATABASE_URL, (db) => db.query(`drop database if exists ${dbName} with (force)`));
});

describe("the seed script", () => {
  it("copies every demo row into the company, then adds nothing on a second run", async () => {
    expect(await seedCompany(dbUrl, "org_seed_a")).toEqual({
      spreadsheetRows: 256,
      categories: 4,
      customers: 9,
      products: 13,
      orders: 124,
      orderItems: 260,
      settings: 1, // the demo company's settings (migration 0010)
      playbook: 1, // and its starter playbook (migration 0014)
    });
    expect(await seedCompany(dbUrl, "org_seed_a")).toEqual({
      spreadsheetRows: 0,
      categories: 0,
      customers: 0,
      products: 0,
      orders: 0,
      orderItems: 0,
      settings: 0,
      playbook: 0,
    });

    const demo = await snapshot("demo");
    expect(demo).toHaveLength(260);
    expect(await snapshot("org_seed_a")).toEqual(demo);
  });

  it("links every copied row to its own company's rows, never to the demo's", async () => {
    await seedCompany(dbUrl, "org_seed_b");
    // The foreign keys already guarantee this; the test makes it visible.
    const crossLinks = await on(dbUrl, async (db) => {
      const { rows } = await db.query<{ n: number }>(
        `select count(*)::int as n
         from orders o join customers c on c.customer_id = o.customer_id
         where o.org_id = 'org_seed_b' and c.org_id <> 'org_seed_b'`,
      );
      return rows[0]?.n;
    });
    expect(crossLinks).toBe(0);
  });

  it("refuses the demo company itself and an ID the server could never issue", async () => {
    await expect(seedCompany(dbUrl, "demo")).rejects.toThrow(/demo company itself/);
    await expect(seedCompany(dbUrl, "org:1; drop table orders")).rejects.toThrow(/isn't a company ID/);
  });
});
