import type { TenantContext } from "../tenant/context.js";
import { companyTransaction } from "./db.js";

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

export async function orderOptions(
  caller: Pick<TenantContext, "orgId" | "database">,
  limit: number,
): Promise<OrderOptions> {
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
    return {
      customers: customers.slice(0, limit),
      products: products.slice(0, limit),
      truncated: { customers: customers.length > limit, products: products.length > limit },
    };
  });
}
