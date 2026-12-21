import { z } from "zod";
import type { TenantContext } from "../tenant/context.js";
import { companyQuery } from "./db.js";

// list_orders: the company's orders, newest first, one page at a time.
//
// Cursor (keyset) pagination, not offset. A page ends with a bookmark: the last order's
// date and ID. The next page asks for orders that come *after* that bookmark in the
// sort order, so:
// - a new order created while the model is paging can't shift the pages and make it see
//   an order twice or miss one (with OFFSET 40, one new order moves everything along);
// - every page is equally fast, because the index (migration 0007) jumps straight to the
//   bookmark instead of reading and discarding all the earlier rows.
// The sort is order_date, then order_id, both descending: the ID breaks ties between
// orders on the same day, so every order has exactly one place in the order.

// What the cursor holds. The model treats it as an opaque string and only copies it back.
const Bookmark = z.strictObject({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  id: z.number().int().positive(),
});
type Bookmark = z.infer<typeof Bookmark>;

export function encodeCursor(bookmark: Bookmark): string {
  return btoa(JSON.stringify(bookmark)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Returns null for anything that isn't a cursor this server made, so the tool can say so
// instead of failing. A cursor holds no company: it only says where to resume, and every
// query still filters by the caller's own company.
export function decodeCursor(cursor: string): Bookmark | null {
  try {
    const json = atob(cursor.replace(/-/g, "+").replace(/_/g, "/"));
    const parsed = Bookmark.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export interface OrderFilters {
  from: string | null; // first day included
  to: string | null; // last day included
  customer: string | null; // part of the customer's name or email
  product: string | null; // part of a product name the order contains
}

export interface OrderRow {
  order_no: string;
  order_date: string;
  customer: string;
  city: string;
  items: number; // different products in the order
  units: number;
  total: string; // money as text, as in every sales tool
}

export interface OrdersPage {
  orders: OrderRow[];
  nextCursor: string | null; // null on the last page
}

// "Contains", for ILIKE, with the user's own % and _ treated as plain characters.
function contains(text: string | null): string | null {
  return text === null ? null : `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

// $1 company (added by companyQuery), $2 from, $3 to, $4 customer pattern, $5 product
// pattern, $6 and $7 the bookmark's date and ID (both null on the first page), $8 rows.
// Two parts: "page" picks the orders (using the index), then the outer query totals just
// those orders' items. Every join matches org_id on both sides.
const LIST_ORDERS_SQL = `
  with page as (
    select o.org_id, o.order_id, o.order_no, o.order_date, cu.name as customer, cu.city
    from orders o
    join customers cu on cu.org_id = o.org_id and cu.customer_id = o.customer_id
    where o.org_id = $1
      and o.order_date between coalesce($2::date, '-infinity'::date) and coalesce($3::date, 'infinity'::date)
      and ($4::text is null or cu.name ilike $4 or cu.email ilike $4)
      and ($5::text is null or exists (
            select 1
            from order_items i
            join products p on p.org_id = i.org_id and p.product_id = i.product_id
            where i.org_id = o.org_id and i.order_id = o.order_id and p.name ilike $5))
      and ($6::date is null or (o.order_date, o.order_id) < ($6::date, $7::bigint))
    order by o.order_date desc, o.order_id desc
    limit $8::int
  )
  select page.order_id::int                                                        as order_id,
         page.order_no,
         page.order_date::text                                                     as order_date,
         page.customer,
         page.city,
         count(i.product_id)::int                                                  as items,
         coalesce(sum(i.quantity), 0)::int                                         as units,
         coalesce(sum(i.quantity * i.unit_price), 0)::numeric(12,2)::text          as total
  from page
  left join order_items i on i.org_id = page.org_id and i.order_id = page.order_id
  group by page.order_id, page.order_no, page.order_date, page.customer, page.city
  order by page.order_date desc, page.order_id desc`;

export async function listOrders(
  caller: Pick<TenantContext, "orgId" | "database">,
  filters: OrderFilters,
  after: Bookmark | null,
  limit: number,
): Promise<OrdersPage> {
  // Ask for one more than the page holds: if it arrives, there is a next page.
  const rows = await companyQuery<OrderRow & { order_id: number }>(caller, LIST_ORDERS_SQL, [
    filters.from,
    filters.to,
    contains(filters.customer),
    contains(filters.product),
    after?.date ?? null,
    after?.id ?? null,
    limit + 1,
  ]);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const nextCursor = rows.length > limit && last ? encodeCursor({ date: last.order_date, id: last.order_id }) : null;
  // The internal ID only lives inside the cursor; the model sees the order number.
  return { orders: page.map(({ order_id: _id, ...order }) => order), nextCursor };
}
