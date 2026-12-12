import type { TenantContext } from "../tenant/context.js";
import { companyQuery, type Row } from "./db.js";

// compare_designs: one question, asked of the caller's old spreadsheet
// (staging.flat_sales) and of the normalized tables, with the differences spelled out.
// It shows, on the company's own data, what normalization fixed.

export const COMPARISONS = {
  customer_details:
    "each customer's email and city: the spreadsheet repeats them on every row and lets them disagree; the customers table stores each once",
  revenue_by_category:
    "revenue per category: the spreadsheet can't add up cells that hold lists of prices; the normalized tables can",
  product_list:
    "the products each design knows about: the spreadsheet mistakes a cell listing several products for one product, and the normalized design keeps each sale's own price",
} as const;
export type ComparisonName = keyof typeof COMPARISONS;
export const COMPARISON_NAMES = Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]];

export interface Comparison {
  spreadsheet: Row[];
  normalized: Row[];
  differences: string[];
}

// Thrown when the caller's company has no spreadsheet to compare: a company that signed
// up fresh, rather than one seeded from the demo data. The tool turns it into a clear message.
export class NoSpreadsheet extends Error {}

export async function compareDesigns(caller: Pick<TenantContext, "orgId" | "database">, name: ComparisonName): Promise<Comparison> {
  const [count] = await companyQuery<{ rows: number }>(
    caller,
    "select count(*)::int as rows from staging.flat_sales where org_id = $1",
  );
  if (!count?.rows) throw new NoSpreadsheet("This company has no spreadsheet loaded.");

  switch (name) {
    case "customer_details":
      return customerDetails(caller);
    case "revenue_by_category":
      return revenueByCategory(caller);
    case "product_list":
      return productList(caller);
  }
}

async function customerDetails(caller: Pick<TenantContext, "orgId" | "database">): Promise<Comparison> {
  // Every distinct (name, email, city) the spreadsheet holds, with how many rows say it.
  const spreadsheet = await companyQuery<{ customer: string; email: string; city: string; rows: number }>(
    caller,
    `select customer_name as customer, customer_email as email, customer_city as city, count(*)::int as rows
     from staging.flat_sales
     where org_id = $1
     group by customer_name, customer_email, customer_city
     order by customer_name, count(*) desc, customer_city`,
  );
  const normalized = await companyQuery<{ customer: string; email: string; city: string }>(
    caller,
    "select name as customer, email, city from customers where org_id = $1 order by name",
  );

  const differences: string[] = [];
  const totalRows = spreadsheet.reduce((sum, row) => sum + row.rows, 0);
  const names = [...new Set(spreadsheet.map((row) => row.customer))];
  differences.push(
    `The spreadsheet repeats customer details on all ${totalRows} rows for ${names.length} customers; ` +
      `the customers table stores ${normalized.length} rows, one per customer.`,
  );
  for (const customer of names) {
    const versions = spreadsheet.filter((row) => row.customer === customer);
    const now = normalized.find((row) => row.customer === customer);
    for (const field of ["city", "email"] as const) {
      const values = [...new Set(versions.map((row) => row[field]))];
      if (values.length > 1) {
        const counts = values.map(
          (value) => `${value} on ${versions.filter((row) => row[field] === value).reduce((s, r) => s + r.rows, 0)} rows`,
        );
        differences.push(
          `Update anomaly: ${customer} has ${values.length} different ${field === "city" ? "cities" : "emails"} ` +
            `in the spreadsheet (${counts.join(", ")}). The customers table stores one: ${now?.[field] ?? "(not found)"}.`,
        );
      }
    }
  }
  return { spreadsheet, normalized, differences };
}

async function revenueByCategory(caller: Pick<TenantContext, "orgId" | "database">): Promise<Comparison> {
  // The spreadsheet can only multiply cells holding one number. Rows whose cells hold a
  // list ("13.50; 9.90") are counted but can't be added up.
  const spreadsheet = await companyQuery<{ category: string; rows: number; revenue: string; rows_with_lists: number }>(
    caller,
    `select product_category as category,
            count(*)::int as rows,
            coalesce(sum(case when unit_price !~ ';' and quantity !~ ';'
                              then unit_price::numeric * quantity::numeric end), 0)::numeric(12,2)::text as revenue,
            (count(*) filter (where unit_price ~ ';' or quantity ~ ';'))::int as rows_with_lists
     from staging.flat_sales
     where org_id = $1
     group by product_category
     order by product_category`,
  );
  const normalized = await companyQuery<{ category: string; revenue: string }>(
    caller,
    `select c.name as category, sum(i.quantity * i.unit_price)::numeric(12,2)::text as revenue
     from order_items i
     join products p   on p.org_id = i.org_id and p.product_id = i.product_id
     join categories c on c.org_id = p.org_id and c.category_id = p.category_id
     where i.org_id = $1
     group by c.name
     order by c.name`,
  );

  const differences: string[] = [];
  for (const row of spreadsheet) {
    const real = normalized.find((n) => n.category === row.category);
    if (real && real.revenue !== row.revenue) {
      differences.push(
        `1NF problem: for ${row.category}, the spreadsheet can only add up ${row.revenue}, because ` +
          `${row.rows_with_lists} row(s) hold several prices in one cell, which can't be multiplied. ` +
          `The normalized tables give ${real.revenue}.`,
      );
    }
  }
  if (differences.length === 0) differences.push("Both designs give the same revenue for every category.");
  return { spreadsheet, normalized, differences };
}

async function productList(caller: Pick<TenantContext, "orgId" | "database">): Promise<Comparison> {
  // What the spreadsheet would call a "product": every distinct text in the product cell.
  const spreadsheet = await companyQuery<{ product: string; category: string; rows: number; prices: number }>(
    caller,
    `select product_name as product, product_category as category,
            count(*)::int as rows, count(distinct unit_price)::int as prices
     from staging.flat_sales
     where org_id = $1
     group by product_name, product_category
     order by product_name`,
  );
  // The catalog, and every price each product actually sold at.
  const normalized = await companyQuery<{ product: string; category: string; list_price: string; sold_at: string }>(
    caller,
    `select p.name as product, c.name as category, p.list_price::text as list_price,
            coalesce(string_agg(distinct i.unit_price::text, ', '), '') as sold_at
     from products p
     join categories c       on c.org_id = p.org_id and c.category_id = p.category_id
     left join order_items i on i.org_id = p.org_id and i.product_id = p.product_id
     where p.org_id = $1
     group by p.product_id, p.name, c.name, p.list_price
     order by p.name`,
  );

  const differences: string[] = [];
  const fakeProducts = spreadsheet.filter((row) => row.product.includes(";"));
  differences.push(
    `The spreadsheet has ${spreadsheet.length} different product texts; the products table has ${normalized.length} products.`,
  );
  for (const row of fakeProducts) {
    differences.push(
      `1NF problem: the spreadsheet treats "${row.product}" as one product, but it is ` +
        `${row.product.split(";").length} products in one cell. The normalized design splits it into one order item each.`,
    );
  }
  for (const row of normalized.filter((n) => n.sold_at.includes(","))) {
    differences.push(
      `A copy on purpose: ${row.product} sold at ${row.sold_at}. Each order item keeps the price it sold at; ` +
        `the products table holds today's list price, ${row.list_price}.`,
    );
  }
  return { spreadsheet, normalized, differences };
}
