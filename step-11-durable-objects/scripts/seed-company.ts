// Copies the demo company's sales data into one real company, so the account you sign in
// with sees data when the tools ask for its company's sales. Run from the step folder:
//
//   npm run neon:seed:dev  -- <orgId>    (your step-11-dev branch, from .env.dev)
//   npm run neon:seed:step -- <orgId>    (the step-11 branch, from .env.step-11)
//   npm run neon:seed:step -- <orgId> HYPERDRIVE_ENTERPRISE    (a dedicated database)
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
import { SHARED, tenantDatabase } from "./databases.ts";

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
  settings: number;
  // The demo company's starter playbook (migration 0014).
  playbook: number;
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

    // Row-level security (migration 0008) is forced on these tables and binds the owner
    // too, unless the owner has BYPASSRLS (neondb_owner on Neon does; the test owner
    // doesn't). A policy lets a transaction see one company at a time, the one in
    // app.tenant_id, so one statement can't read the demo's rows and write another
    // company's. The seed works in two phases instead, in the same transaction.

    // 1. Read: as the demo company, everything to copy, by natural keys (names, emails,
    //    order numbers), since the new company's rows will get new generated IDs.
    await client.query("select set_config('app.tenant_id', $1, true)", [DEMO]);
    const { rows: [demo] } = await client.query<Record<string, unknown>>(
      `select
         (select coalesce(jsonb_agg(to_jsonb(f) || jsonb_build_object('org_id', $2::text) order by f.row_no), '[]')
            from staging.flat_sales f where f.org_id = $1::text) as flat_sales,
         (select coalesce(jsonb_agg(c.name order by c.name), '[]')
            from categories c where c.org_id = $1::text) as categories,
         (select coalesce(jsonb_agg(jsonb_build_object('name', cu.name, 'email', cu.email, 'city', cu.city)), '[]')
            from customers cu where cu.org_id = $1::text) as customers,
         (select coalesce(jsonb_agg(jsonb_build_object('name', p.name, 'category', c.name, 'list_price', p.list_price,
                                                       'description', p.description)), '[]')
            from products p join categories c on c.org_id = p.org_id and c.category_id = p.category_id
            where p.org_id = $1::text) as products,
         (select coalesce(jsonb_agg(jsonb_build_object('order_no', o.order_no, 'order_date', o.order_date, 'email', cu.email)), '[]')
            from orders o join customers cu on cu.org_id = o.org_id and cu.customer_id = o.customer_id
            where o.org_id = $1::text) as orders,
         (select coalesce(jsonb_agg(jsonb_build_object('order_no', o.order_no, 'product', p.name,
                                                       'quantity', i.quantity, 'unit_price', i.unit_price)), '[]')
            from order_items i
            join orders o   on o.org_id = i.org_id and o.order_id = i.order_id
            join products p on p.org_id = i.org_id and p.product_id = i.product_id
            where i.org_id = $1::text) as order_items,
         (select to_jsonb(s) from company_settings s where s.org_id = $1::text) as settings,
         (select to_jsonb(pb) from company_playbooks pb where pb.org_id = $1::text) as playbook`,
      [DEMO, orgId],
    );
    const json = (key: string) => JSON.stringify(demo?.[key] ?? []);

    // 2. Write: as the target company. Parents first; each child finds its new parent by
    //    the parent's natural key. $1 is the target company in every statement.
    await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);

    // The spreadsheet itself, so compare_designs can set this company's spreadsheet beside
    // its own normalized tables. Same row numbers, this company's org_id.
    const spreadsheetRows = await client.query(
      `insert into staging.flat_sales
       select * from jsonb_populate_recordset(null::staging.flat_sales, $1::jsonb)
       on conflict (org_id, row_no) do nothing`,
      [json("flat_sales")],
    );

    const categories = await client.query(
      `insert into categories (org_id, name)
       select $1::text, name from jsonb_array_elements_text($2::jsonb) as name
       on conflict (org_id, name) do nothing`,
      [orgId, json("categories")],
    );

    const customers = await client.query(
      `insert into customers (org_id, name, email, city)
       select $1::text, x.name, x.email, x.city
       from jsonb_to_recordset($2::jsonb) as x(name text, email text, city text)
       on conflict (org_id, email) do nothing`,
      [orgId, json("customers")],
    );

    // The description (migration 0012) comes too; its embedding doesn't, because npm run
    // embed makes embeddings for each company with the model it uses.
    const products = await client.query(
      `insert into products (org_id, category_id, name, list_price, description)
       select $1::text, c.category_id, x.name, x.list_price, x.description
       from jsonb_to_recordset($2::jsonb) as x(name text, category text, list_price numeric, description text)
       join categories c on c.org_id = $1::text and c.name = x.category
       on conflict (org_id, name) do nothing`,
      [orgId, json("products")],
    );

    const orders = await client.query(
      `insert into orders (org_id, order_no, customer_id, order_date)
       select $1::text, x.order_no, cu.customer_id, x.order_date
       from jsonb_to_recordset($2::jsonb) as x(order_no text, order_date date, email text)
       join customers cu on cu.org_id = $1::text and cu.email = x.email
       on conflict (org_id, order_no) do nothing`,
      [orgId, json("orders")],
    );

    const orderItems = await client.query(
      `insert into order_items (org_id, order_id, product_id, quantity, unit_price)
       select $1::text, o.order_id, p.product_id, x.quantity, x.unit_price
       from jsonb_to_recordset($2::jsonb) as x(order_no text, product text, quantity int, unit_price numeric)
       join orders o   on o.org_id = $1::text and o.order_no = x.order_no
       join products p on p.org_id = $1::text and p.name = x.product
       on conflict (org_id, order_id, product_id) do nothing`,
      [orgId, json("order_items")],
    );

    // The demo company's settings (migration 0010), unless the company already has its own.
    const settings = await client.query(
      `insert into company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
       select $1::text, x.currency, x.fiscal_year_start_month, x.sales_threshold, 'seed'
       from jsonb_populate_record(null::company_settings, $2::jsonb) as x
       where jsonb_typeof($2::jsonb) = 'object'
       on conflict (org_id) do nothing`,
      [orgId, JSON.stringify(demo?.settings ?? null)],
    );

    // The demo company's starter playbook (migration 0014), unless the company already has
    // its own: an admin's edits are never overwritten by a second seed.
    const playbook = await client.query(
      `insert into company_playbooks (org_id, sales_targets, product_terms, sign_off_steps, updated_by)
       select $1::text, x.sales_targets, x.product_terms, x.sign_off_steps, 'seed'
       from jsonb_populate_record(null::company_playbooks, $2::jsonb) as x
       where jsonb_typeof($2::jsonb) = 'object'
       on conflict (org_id) do nothing`,
      [orgId, JSON.stringify(demo?.playbook ?? null)],
    );

    await client.query("commit");
    return {
      spreadsheetRows: spreadsheetRows.rowCount ?? 0,
      categories: categories.rowCount ?? 0,
      customers: customers.rowCount ?? 0,
      products: products.rowCount ?? 0,
      orders: orders.rowCount ?? 0,
      orderItems: orderItems.rowCount ?? 0,
      settings: settings.rowCount ?? 0,
      playbook: playbook.rowCount ?? 0,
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
  const [orgId, binding = SHARED] = process.argv.slice(2);
  if (!orgId) {
    console.error(
      "Usage: npm run neon:seed:dev -- <orgId> [HYPERDRIVE_<NAME>]\n" +
        "The connection string comes from .env.dev or .env.step-11 (see .env.example), " +
        "and <orgId> is your company's ID from the sign-in database (see NOTES.md). " +
        "Name a dedicated database's binding to seed the company there instead.",
    );
    process.exit(1);
  }
  try {
    const added = await seedCompany(tenantDatabase(binding).ownerUrl, orgId);
    console.log(`Copied the demo data into company ${orgId} on ${binding}. Rows added (0 = already there):`);
    console.table(added);
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error));
    process.exit(1);
  }
}
