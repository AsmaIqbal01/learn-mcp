import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context.js";
import { decodeCursor, listOrders } from "../sales/orders.js";
import { Day } from "./day.js";
import { storeFailure, toolError } from "./tool-error.js";

// The model may filter and page, but never names a company: strictObject refuses any
// other argument, and the company comes from the verified token.
const inputSchema = z.strictObject({
  from: Day.optional().describe("Only orders on or after this day, YYYY-MM-DD."),
  to: Day.optional().describe("Only orders on or before this day, YYYY-MM-DD."),
  customer: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("Only orders from customers whose name or email contains this text, ignoring case."),
  product: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("Only orders that include a product whose name contains this text, ignoring case."),
  limit: z.number().int().min(1).max(50).default(20).describe("Orders per page, from 1 to 50. Defaults to 20."),
  cursor: z
    .string()
    .max(200)
    .optional()
    .describe("Leave out for the first page. For the next page, pass nextCursor from the previous result unchanged."),
});

const Order = z.object({
  order_no: z.string(),
  order_date: z.string(),
  customer: z.string(),
  city: z.string(),
  items: z.number().int().describe("Different products in the order."),
  units: z.number().int(),
  total: z.string().describe('The order total as text with two decimals, such as "86.40".'),
});

const outputSchema = z.object({
  orders: z.array(Order).describe("This page of orders, newest first."),
  page: z.object({
    orders: z.number().int(),
    revenue: z.string().describe("The total of the orders on this page."),
  }),
  nextCursor: z
    .string()
    .nullable()
    .describe("Pass as cursor to get the next page. Null when this is the last page."),
});

export function registerListOrders(server: McpServer, caller: TenantContext): void {
  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description:
        "List the user's company's individual orders, newest first, one page at a time, with each order's number, " +
        "date, customer, city, items and total. Filter by period, customer and product. For the next page, call " +
        "again with the same filters and the cursor from nextCursor. Use it to find or show specific orders; for " +
        "totals by month, product or customer, use get_sales_summary instead of paging through everything.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ from, to, customer, product, limit, cursor }) => {
      if (from && to && from > to) {
        return toolError(`The period starts (${from}) after it ends (${to}). Swap from and to, or leave one out.`);
      }
      const after = cursor === undefined ? null : decodeCursor(cursor);
      if (cursor !== undefined && after === null) {
        return toolError(
          "That cursor isn't one this tool gave out. Call list_orders again without a cursor to start from the first page.",
        );
      }

      let result;
      try {
        result = await listOrders(
          caller,
          { from: from ?? null, to: to ?? null, customer: customer ?? null, product: product ?? null },
          after,
          limit,
        );
      } catch (error) {
        return storeFailure("list_orders", error, "The orders could not be read just now. Try again in a moment.");
      }

      const { orders, nextCursor } = result;
      // Sum in cents, so the page total has no floating-point error.
      const cents = orders.reduce((sum, order) => sum + Math.round(Number(order.total) * 100), 0);
      const page = { orders: orders.length, revenue: (cents / 100).toFixed(2) };

      const lines =
        orders.length === 0
          ? "No orders match."
          : orders
              .map((o) => `- ${o.order_no} ${o.order_date}: ${o.customer} (${o.city}), ${o.items} item(s), ${o.units} unit(s), total ${o.total}`)
              .join("\n");
      const more = nextCursor
        ? `\nMore orders exist: call list_orders again with the same filters and cursor "${nextCursor}".`
        : "\nThis is the last page.";
      return {
        content: [{ type: "text", text: `${page.orders} order(s), ${page.revenue} in total on this page:\n${lines}${more}` }],
        structuredContent: { orders, page, nextCursor },
      };
    },
  );
}
