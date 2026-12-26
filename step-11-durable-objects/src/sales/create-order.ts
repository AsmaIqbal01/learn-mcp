import type { TenantContext } from "../tenant/context.js";
import { companyTransaction, type TxQuery } from "./db.js";

// create_order: one new order and its items, saved together or not at all.
//
// Everything below runs in one companyTransaction (BEGIN ... COMMIT). The order header
// goes in first and its items after it, so if an item fails halfway (a refused row, a
// dropped connection), ROLLBACK removes the header too. There is never an order with
// missing lines, and a retry after an error can't leave a second copy behind.
//
// Every statement has the caller's company as $1, from the verified token: a customer or
// product of another company is simply not found, exactly like one that doesn't exist.

export interface NewOrder {
  customerEmail: string; // lower case
  orderDate: string; // YYYY-MM-DD
  items: { product: string; quantity: number }[]; // product names, unique ignoring case
  // Set only by submit_draft, from the user's Durable Object, never from a tool argument. The
  // same ID never makes a second order (migration 0015).
  submissionId?: string;
}

export interface CreatedOrder {
  order_no: string;
  order_date: string;
  customer: string;
  items: { product: string; quantity: number; unit_price: string; line_total: string }[];
  total: string;
}

export type CreateOrderResult =
  | { ok: true; order: CreatedOrder; alreadySaved: boolean }
  | { ok: false; notFound: "customer"; email: string }
  | { ok: false; notFound: "products"; names: string[] };

export async function createOrder(caller: Pick<TenantContext, "orgId" | "database">, input: NewOrder): Promise<CreateOrderResult> {
  return companyTransaction(caller, async (query) => {
    // 0. A draft submitted before? Then its order is the answer. Checked under the same lock
    // as the numbering below, so if the first try is still running, this one waits for it.
    if (input.submissionId) {
      await query(LOCK_COMPANY);
      const saved = await orderBySubmission(query, input.submissionId);
      if (saved) return { ok: true, order: saved, alreadySaved: true };
    }

    // 1. The customer, by email, in the caller's company only.
    const [customer] = await query<{ customer_id: string; name: string }>(
      "select customer_id, name from customers where org_id = $1 and email = $2",
      [input.customerEmail],
    );
    if (!customer) return { ok: false, notFound: "customer", email: input.customerEmail };

    // 2. The products, by name ignoring case, in the caller's company only.
    const wanted = input.items.map((item) => item.product.toLowerCase());
    const products = await query<{ product_id: string; name: string }>(
      "select product_id, name from products where org_id = $1 and lower(name) = any($2::text[])",
      [wanted],
    );
    const byName = new Map(products.map((p) => [p.name.toLowerCase(), p]));
    const missing = input.items.filter((item) => !byName.has(item.product.toLowerCase())).map((item) => item.product);
    if (missing.length > 0) return { ok: false, notFound: "products", names: missing };
    // Nothing has been written yet, so returning here (and committing nothing) is safe.

    // 3. The next order number. Two orders created at the same moment could both read the
    // same "last number", so first take a lock for this company. It is held until this
    // transaction commits or rolls back, so the second order waits, then reads the first
    // one's number. Other companies don't wait: the lock key includes the company. (The
    // unique (org_id, order_no) key would refuse a duplicate anyway; the lock avoids it.)
    // Taking a lock this transaction already holds (step 0) is harmless.
    await query(LOCK_COMPANY);
    const [{ order_no } = { order_no: "" }] = await query<{ order_no: string }>(
      `select 'SO-' || lpad((coalesce(max(substring(order_no from 4)::bigint), 0) + 1)::text, 4, '0') as order_no
       from orders where org_id = $1`,
    );

    // 4. The header.
    const [created] = await query<{ order_id: string }>(
      `insert into orders (org_id, order_no, customer_id, order_date, submission_id)
       values ($1, $2, $3, $4::date, $5::uuid)
       returning order_id`,
      [order_no, customer.customer_id, input.orderDate, input.submissionId ?? null],
    );

    // 5. Every item in one statement, each with the product's list price as it is right
    // now: the price this order is sold at, kept even if the catalog price changes later
    // (the design from step 5). The ID pairs go in as JSON, read back as rows.
    const lines = input.items.map((item) => ({
      product_id: byName.get(item.product.toLowerCase())!.product_id,
      quantity: item.quantity,
    }));
    const inserted = await query<{ product_id: string; quantity: number; unit_price: string; line_total: string }>(
      `insert into order_items (org_id, order_id, product_id, quantity, unit_price)
       select $1::text, $2::bigint, p.product_id, x.quantity, p.list_price
       from jsonb_to_recordset($3::jsonb) as x(product_id bigint, quantity int)
       join products p on p.org_id = $1::text and p.product_id = x.product_id
       returning product_id::text, quantity, unit_price::text, (quantity * unit_price)::numeric(12,2)::text as line_total`,
      [created!.order_id, JSON.stringify(lines)],
    );

    // 6. The total, from what was actually saved.
    const [{ total } = { total: "0.00" }] = await query<{ total: string }>(
      `select coalesce(sum(quantity * unit_price), 0)::numeric(12,2)::text as total
       from order_items where org_id = $1 and order_id = $2`,
      [created!.order_id],
    );

    const nameById = new Map(products.map((p) => [String(p.product_id), p.name]));
    const items = input.items.map((item) => {
      const id = String(byName.get(item.product.toLowerCase())!.product_id);
      const row = inserted.find((r) => r.product_id === id)!;
      return { product: nameById.get(id)!, quantity: row.quantity, unit_price: row.unit_price, line_total: row.line_total };
    });

    return {
      ok: true,
      order: { order_no, order_date: input.orderDate, customer: customer.name, items, total },
      alreadySaved: false,
    };
  });
}

// One order at a time per company, until the transaction ends.
const LOCK_COMPANY = "select pg_advisory_xact_lock(hashtextextended('create_order:' || $1::text, 0))";

// The order an earlier try of this submission saved, as it was saved, or null.
async function orderBySubmission(query: TxQuery, submissionId: string): Promise<CreatedOrder | null> {
  const [header] = await query<{ order_id: string; order_no: string; order_date: string; customer: string; total: string }>(
    `select o.order_id::text, o.order_no, o.order_date::text, c.name as customer,
            (select coalesce(sum(i.quantity * i.unit_price), 0)::numeric(12,2)::text
             from order_items i where i.org_id = $1 and i.order_id = o.order_id) as total
     from orders o
     join customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
     where o.org_id = $1 and o.submission_id = $2::uuid`,
    [submissionId],
  );
  if (!header) return null;
  const items = await query<CreatedOrder["items"][number]>(
    `select p.name as product, i.quantity, i.unit_price::text, (i.quantity * i.unit_price)::numeric(12,2)::text as line_total
     from order_items i
     join products p on p.org_id = i.org_id and p.product_id = i.product_id
     where i.org_id = $1 and i.order_id = $2::bigint
     order by p.name`,
    [header.order_id],
  );
  const { order_no, order_date, customer, total } = header;
  return { order_no, order_date, customer, items, total };
}
