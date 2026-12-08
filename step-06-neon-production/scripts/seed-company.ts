// Copies the demo company's sales data into one real company, so the account you sign in
// with sees data when the tools ask for its company's sales. Run from the step folder:
//
//   npm run neon:seed:dev  -- <orgId>    (your step-06-dev branch, from .env.dev)
//   npm run neon:seed:step -- <orgId>    (the step-06 branch, from .env.step-06)
//
// <orgId> is your company's ID from the sign-in database (D1), the same ID the server
// puts in org_id. See NOTES.md for how to look it up.
//
// Like the migration runner it runs in Node with the owner's connection string, never
// in the Worker. Running it twice is safe: every row is matched by its natural key
// (category name, customer email, product name, order number), and a row that's already
// there is left alone.
import { fileURLToPath } from "node:url";
import pg from "pg";

// The same rule as the company_id domain in 0004 and src/auth/identity.ts.
const ORG_ID = /^[A-Za-z0-9_-]{1,128}$/;
const DEMO = "demo";

export interface SeedResult {
  spreadsheetRows: number;
  categories: number;
  customers: number;
  products: number;
  orders: number;
  orderItems: number;
}

export async function seedCompany(connectionString: string, orgId: string): Promise<SeedResult> {
  if (!ORG_ID.test(orgId)) throw new Error(`"${orgId}" isn't a company ID: use letters, digits, - and _ only.`);
  if (orgId === DEMO) throw new Error(`"${DEMO}" is the demo company itself. Give your own company's ID.`);

  const client = new pg.Client({ connectionString });
  // As in withDb (src/db/client.ts): without a listener, a connection error emitted after
  // the work is done (the tests run this inside the Workers runtime, where closing the
  // socket can raise one) becomes an unhandled rejection. Any error during the work
  // still rejects the query in flight, so it still fails the seed.
  client.on("error", (error) => console.error(`seed: database connection error: ${String(error)}`));
  await client.connect();
  try {
    // One transaction: the company gets all of the demo data or none of it.
    await client.query("begin");

    // The spreadsheet itself, so compare_designs can set this company's spreadsheet
    // beside its own normalized tables. Same row numbers, this company's org_id.
    const spreadsheetRows = await client.query(
      `insert into staging.flat_sales
         (row_no, org_id, order_no, order_date, customer_name, customer_email, customer_city,
          product_name, product_category, unit_price, quantity)
       select row_no, $1, order_no, order_date, customer_name, customer_email, customer_city,
              product_name, product_category, unit_price, quantity
       from staging.flat_sales where org_id = $2
       on conflict (org_id, row_no) do nothing`,
      [orgId, DEMO],
    );

    // Parents first. Each child finds its new parent by the parent's natural key, because
    // the new company's rows get new generated IDs. $1 is the target company, $2 the demo.
    const categories = await client.query(
      `insert into categories (org_id, name)
       select $1, name from categories where org_id = $2
       on conflict (org_id, name) do nothing`,
      [orgId, DEMO],
    );

    const customers = await client.query(
      `insert into customers (org_id, name, email, city)
       select $1, name, email, city from customers where org_id = $2
       on conflict (org_id, email) do nothing`,
      [orgId, DEMO],
    );

    const products = await client.query(
      `insert into products (org_id, category_id, name, list_price)
       select $1, target_category.category_id, p.name, p.list_price
       from products p
       join categories demo_category
         on demo_category.org_id = p.org_id and demo_category.category_id = p.category_id
       join categories target_category
         on target_category.org_id = $1 and target_category.name = demo_category.name
       where p.org_id = $2
       on conflict (org_id, name) do nothing`,
      [orgId, DEMO],
    );

    const orders = await client.query(
      `insert into orders (org_id, order_no, customer_id, order_date)
       select $1, o.order_no, target_customer.customer_id, o.order_date
       from orders o
       join customers demo_customer
         on demo_customer.org_id = o.org_id and demo_customer.customer_id = o.customer_id
       join customers target_customer
         on target_customer.org_id = $1 and target_customer.email = demo_customer.email
       where o.org_id = $2
       on conflict (org_id, order_no) do nothing`,
      [orgId, DEMO],
    );

    const orderItems = await client.query(
      `insert into order_items (org_id, order_id, product_id, quantity, unit_price)
       select $1, target_order.order_id, target_product.product_id, i.quantity, i.unit_price
       from order_items i
       join orders demo_order
         on demo_order.org_id = i.org_id and demo_order.order_id = i.order_id
       join orders target_order
         on target_order.org_id = $1 and target_order.order_no = demo_order.order_no
       join products demo_product
         on demo_product.org_id = i.org_id and demo_product.product_id = i.product_id
       join products target_product
         on target_product.org_id = $1 and target_product.name = demo_product.name
       where i.org_id = $2
       on conflict (org_id, order_id, product_id) do nothing`,
      [orgId, DEMO],
    );

    await client.query("commit");
    return {
      spreadsheetRows: spreadsheetRows.rowCount ?? 0,
      categories: categories.rowCount ?? 0,
      customers: customers.rowCount ?? 0,
      products: products.rowCount ?? 0,
      orders: orders.rowCount ?? 0,
      orderItems: orderItems.rowCount ?? 0,
    };
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

// Run directly (npm run neon:seed:*), not when a test imports seedCompany().
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const url = process.env.MIGRATE_DATABASE_URL;
  const orgId = process.argv[2];
  if (!url || !orgId) {
    console.error(
      "Usage: npm run neon:seed:dev -- <orgId>\n" +
        "MIGRATE_DATABASE_URL comes from .env.dev or .env.step-06 (see .env.example), " +
        "and <orgId> is your company's ID from the sign-in database (see NOTES.md).",
    );
    process.exit(1);
  }
  try {
    const added = await seedCompany(url, orgId);
    console.log(`Copied the demo data into company ${orgId}. Rows added (0 = already there):`);
    console.table(added);
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error));
    process.exit(1);
  }
}
