import type { TenantContext } from "../tenant/context.js";
import { companyQuery, type Row } from "./db.js";

// The ten business questions answer_business_question can answer. Each one is a fixed,
// parameterized SQL statement: the model chooses a question by name and may narrow it to
// a date range and a row limit, but it never writes or changes SQL.
//
// Every statement takes the same parameters:
//   $1 the caller's company (added by companyQuery, from the verified token)
//   $2 the first day of the period, or null for "from the beginning"
//   $3 the last day of the period, or null for "until the latest order"
//   $4 the most rows to return (one more than the caller asked for, to detect "there's more")
//
// Every join matches org_id on both sides as well as the ID, so a join can only ever
// meet rows of the same company.

// Orders in the period. Used inside each statement on an orders table aliased "o".
const IN_PERIOD = `o.order_date between coalesce($2::date, '-infinity'::date) and coalesce($3::date, 'infinity'::date)`;

// Money as text with two decimals (see Row in db.ts).
const money = (expression: string) => `(${expression})::numeric(12,2)::text`;

const ORDERS_WITH_ITEMS = `
  orders o
  join order_items i on i.org_id = o.org_id and i.order_id = o.order_id`;

interface Question {
  title: string;
  description: string; // for the model: what the question answers
  sql: string;
}

export const QUESTIONS = {
  monthly_revenue: {
    title: "Revenue by month",
    description: "orders and revenue for each calendar month, oldest first",
    sql: `
      select to_char(date_trunc('month', o.order_date), 'YYYY-MM') as month,
             count(distinct o.order_id)::int                     as orders,
             ${money("sum(i.quantity * i.unit_price)")}          as revenue
      from ${ORDERS_WITH_ITEMS}
      where o.org_id = $1 and ${IN_PERIOD}
      group by 1
      order by 1
      limit $4::int`,
  },
  top_products: {
    title: "Top products by revenue",
    description: "the best-selling products by revenue, with units sold",
    sql: `
      select p.name                                     as product,
             c.name                                     as category,
             sum(i.quantity)::int                       as units,
             ${money("sum(i.quantity * i.unit_price)")} as revenue
      from ${ORDERS_WITH_ITEMS}
      join products p   on p.org_id = i.org_id and p.product_id = i.product_id
      join categories c on c.org_id = p.org_id and c.category_id = p.category_id
      where o.org_id = $1 and ${IN_PERIOD}
      group by p.product_id, p.name, c.name
      order by sum(i.quantity * i.unit_price) desc, p.name
      limit $4::int`,
  },
  top_customers: {
    title: "Top customers by revenue",
    description: "the customers who spent the most, with their city and number of orders",
    sql: `
      select cu.name                                    as customer,
             cu.city                                    as city,
             count(distinct o.order_id)::int            as orders,
             ${money("sum(i.quantity * i.unit_price)")} as revenue
      from ${ORDERS_WITH_ITEMS}
      join customers cu on cu.org_id = o.org_id and cu.customer_id = o.customer_id
      where o.org_id = $1 and ${IN_PERIOD}
      group by cu.customer_id, cu.name, cu.city
      order by sum(i.quantity * i.unit_price) desc, cu.name
      limit $4::int`,
  },
  revenue_by_category: {
    title: "Revenue by product category",
    description: "orders, units and revenue for each product category",
    sql: `
      select c.name                                     as category,
             count(distinct o.order_id)::int            as orders,
             sum(i.quantity)::int                       as units,
             ${money("sum(i.quantity * i.unit_price)")} as revenue
      from ${ORDERS_WITH_ITEMS}
      join products p   on p.org_id = i.org_id and p.product_id = i.product_id
      join categories c on c.org_id = p.org_id and c.category_id = p.category_id
      where o.org_id = $1 and ${IN_PERIOD}
      group by c.category_id, c.name
      order by sum(i.quantity * i.unit_price) desc, c.name
      limit $4::int`,
  },
  average_order_value: {
    title: "Average order value",
    description: "the number of orders, total revenue, and the average, smallest and largest order",
    sql: `
      with per_order as (
        select o.order_id, sum(i.quantity * i.unit_price) as total
        from ${ORDERS_WITH_ITEMS}
        where o.org_id = $1 and ${IN_PERIOD}
        group by o.order_id
      )
      select count(*)::int        as orders,
             ${money("sum(total)")} as revenue,
             ${money("avg(total)")} as average_order_value,
             ${money("min(total)")} as smallest_order,
             ${money("max(total)")} as largest_order
      from per_order
      limit $4::int`,
  },
  sales_by_city: {
    title: "Sales by customer city",
    description: "customers, orders and revenue for each city the customers are in",
    sql: `
      select cu.city                                    as city,
             count(distinct cu.customer_id)::int        as customers,
             count(distinct o.order_id)::int            as orders,
             ${money("sum(i.quantity * i.unit_price)")} as revenue
      from ${ORDERS_WITH_ITEMS}
      join customers cu on cu.org_id = o.org_id and cu.customer_id = o.customer_id
      where o.org_id = $1 and ${IN_PERIOD}
      group by cu.city
      order by sum(i.quantity * i.unit_price) desc, cu.city
      limit $4::int`,
  },
  repeat_customers: {
    title: "Repeat customers",
    description: "customers with more than one order, with their first and last order dates",
    sql: `
      select cu.name                         as customer,
             count(distinct o.order_id)::int as orders,
             min(o.order_date)::text         as first_order,
             max(o.order_date)::text         as last_order
      from orders o
      join customers cu on cu.org_id = o.org_id and cu.customer_id = o.customer_id
      where o.org_id = $1 and ${IN_PERIOD}
      group by cu.customer_id, cu.name
      having count(distinct o.order_id) > 1
      order by count(distinct o.order_id) desc, cu.name
      limit $4::int`,
  },
  products_never_sold: {
    title: "Products with no sales",
    description: "catalog products that had no sales in the period (a fact the old spreadsheet couldn't even store)",
    sql: `
      select p.name             as product,
             c.name             as category,
             p.list_price::text as list_price
      from products p
      join categories c on c.org_id = p.org_id and c.category_id = p.category_id
      where p.org_id = $1
        and not exists (
          select 1
          from ${ORDERS_WITH_ITEMS}
          where i.org_id = p.org_id and i.product_id = p.product_id and ${IN_PERIOD}
        )
      order by p.name
      limit $4::int`,
  },
  lapsed_customers: {
    title: "Lapsed customers",
    description:
      "customers whose last order was more than 60 days before the end of the period (or the latest order), or who never ordered",
    sql: `
      with period_end as (
        select coalesce($3::date, (select max(order_date) from orders where org_id = $1)) as day
      )
      select cu.name                                  as customer,
             cu.city                                  as city,
             max(o.order_date)::text                  as last_order,
             (period_end.day - max(o.order_date))::int as days_since_last_order
      from customers cu
      cross join period_end
      left join orders o
        on o.org_id = cu.org_id and o.customer_id = cu.customer_id
       and o.order_date <= period_end.day
       and o.order_date >= coalesce($2::date, '-infinity'::date)
      where cu.org_id = $1
      group by cu.customer_id, cu.name, cu.city, period_end.day
      having max(o.order_date) is null or period_end.day - max(o.order_date) > 60
      order by max(o.order_date) nulls first, cu.name
      limit $4::int`,
  },
  price_changes: {
    title: "Products sold at more than one price",
    description:
      "products whose sale price changed, with the lowest and highest price they sold at and today's list price",
    sql: `
      select p.name                            as product,
             min(i.unit_price)::text           as lowest_price,
             max(i.unit_price)::text           as highest_price,
             p.list_price::text                as list_price,
             count(distinct i.unit_price)::int as prices
      from ${ORDERS_WITH_ITEMS}
      join products p on p.org_id = i.org_id and p.product_id = i.product_id
      where o.org_id = $1 and ${IN_PERIOD}
      group by p.product_id, p.name, p.list_price
      having count(distinct i.unit_price) > 1
      order by p.name
      limit $4::int`,
  },
} satisfies Record<string, Question>;

export type QuestionName = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];

export interface Answer {
  rows: Row[];
  truncated: boolean; // true when more rows exist than the limit allowed
}

export async function answerQuestion(
  caller: Pick<TenantContext, "orgId" | "database">,
  question: QuestionName,
  period: { from: string | null; to: string | null },
  limit: number,
): Promise<Answer> {
  // Ask for one row more than allowed: if it arrives, there's more to see.
  const rows = await companyQuery(caller, QUESTIONS[question].sql, [period.from, period.to, limit + 1]);
  return { rows: rows.slice(0, limit), truncated: rows.length > limit };
}
