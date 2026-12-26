import type { TenantContext } from "../tenant/context.js";
import { companyTransaction, type TxQuery } from "./db.js";

// What the order form offers to pick from: the caller's company's customers and its
// products with today's catalog price. Both lists are read in one transaction, so they
// come from the same moment, and both go through forTenant (src/db/tenant.ts): the
// company is $1, and row-level security is the second guard.

export interface OrderOptions {
  customers: { name: string; email: string; city: string }[];
  products: { name: string; list_price: string }[];
  // True when a list was cut at the limit; the form then also accepts typed values.
  truncated: { customers: boolean; products: boolean };
}

type Customer = OrderOptions["customers"][number];

// The caller's company's one customer with this name, or null when none or several fit:
// the form then asks the user, because a guess could bill the wrong customer. The whole
// name counts first (ignoring case), then part of one ("Bluebell"). It searches the table,
// not the form's list, which may be cut at its limit. The name is a parameter and strpos
// takes it literally, so a typed % or _ is no wildcard.
async function customerNamed(query: TxQuery, name: string): Promise<Customer | null> {
  const found = await query<Customer & { whole: boolean }>(
    `select name, email, city, lower(name) = lower($2) as whole
     from customers
     where org_id = $1 and strpos(lower(name), lower($2)) > 0
     order by whole desc, name, email
     limit 2`,
    [name],
  );
  const [first, second] = found;
  // Two rows are enough to tell: a second whole match, or a second partial one, is a tie.
  if (!first || (second && second.whole === first.whole)) return null;
  return { name: first.name, email: first.email, city: first.city };
}

// customerName is what the user called the customer, if the model passed one on; matched
// is the customer it stands for.
export async function orderOptions(
  caller: Pick<TenantContext, "orgId" | "database">,
  limit: number,
  customerName?: string,
): Promise<{ options: OrderOptions; matched: Customer | null }> {
  return companyTransaction(caller, async (query) => {
    // One row more than the limit, to tell "exactly the limit" from "more than that".
    const customers = await query<{ name: string; email: string; city: string }>(
      "select name, email, city from customers where org_id = $1 order by name, email limit $2",
      [limit + 1],
    );
    const products = await query<{ name: string; list_price: string }>(
      // Money as text with two decimals, as every other tool returns it.
      "select name, list_price::numeric(12,2)::text as list_price from products where org_id = $1 order by name limit $2",
      [limit + 1],
    );
    const matched = customerName ? await customerNamed(query, customerName) : null;
    const listed = customers.slice(0, limit);
    // A match past the limit joins the list, so the form can show who the email belongs to.
    if (matched && !listed.some((customer) => customer.email === matched.email)) listed.push(matched);
    return {
      options: {
        customers: listed,
        products: products.slice(0, limit),
        truncated: { customers: customers.length > limit, products: products.length > limit },
      },
      matched,
    };
  });
}
