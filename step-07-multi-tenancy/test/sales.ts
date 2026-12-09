import { seedCompany } from "../scripts/seed-company.js";
import { asOwnerOf } from "./owner.js";
import { TEST_OWNER_URL } from "./test-database.js";

// Test companies get their sales data the same way a real one does: the seed script
// copies the demo company's spreadsheet and normalized rows into them. Each test signs up
// fresh users, so every test company has its own new ID and tests can't collide, even
// though all the test files share one Postgres. Like the real seed script, it runs as the
// owner: the connector role the Worker uses can't read the demo company's staging copies.
export async function seedTestCompany(orgId: string): Promise<void> {
  await seedCompany(TEST_OWNER_URL, orgId);
}

export const SECRET_CUSTOMER = "Zebra Secret Wholesale";
export const SECRET_PRODUCT = "Zebra Secret Truffles";

// Gives one company a customer, a product and a big order that only it has, plus a row
// in its spreadsheet, so a test can check that no other company ever sees them.
export async function addSecretSale(orgId: string): Promise<void> {
  // As the owner too (the connector can't write the staging spreadsheet), for this company
  // only: row-level security is forced, so the owner must set the company like the Worker.
  await asOwnerOf(orgId, async (db) => {
    await db.query(
      `with customer as (
         insert into customers (org_id, name, email, city)
         values ($1, $2, 'secret@zebra.example', 'Zebraville')
         returning customer_id
       ),
       category as (
         select category_id from categories where org_id = $1 and name = 'Snacks'
       ),
       product as (
         insert into products (org_id, category_id, name, list_price)
         select $1, category_id, $3, 999.99 from category
         returning product_id
       ),
       new_order as (
         insert into orders (org_id, order_no, customer_id, order_date)
         select $1, 'SO-9999', customer_id, date '2026-11-30' from customer
         returning order_id
       )
       insert into order_items (org_id, order_id, product_id, quantity, unit_price)
       select $1, new_order.order_id, product.product_id, 100, 999.99 from new_order, product`,
      [orgId, SECRET_CUSTOMER, SECRET_PRODUCT],
    );
    await db.query(
      `insert into staging.flat_sales
         (row_no, org_id, order_no, order_date, customer_name, customer_email, customer_city,
          product_name, product_category, unit_price, quantity)
       values (9999, $1, 'SO-9999', date '2026-11-30', $2, 'secret@zebra.example', 'Zebraville',
               $3, 'Snacks', '999.99', '100')`,
      [orgId, SECRET_CUSTOMER, SECRET_PRODUCT],
    );
  });
}
