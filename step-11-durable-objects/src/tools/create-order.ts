import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context.js";
import { createOrder } from "../sales/create-order.js";
import { Day } from "./day.js";
import { storeFailure, toolError } from "./tool-error.js";
import { MONEY_RULE } from "./money.js";

// Today in UTC, the same calendar the database's dates use.
const today = () => new Date().toISOString().slice(0, 10);

const Item = z.strictObject({
  product: z.string().trim().min(1).max(200).describe("The product's name, as list_orders or get_sales_summary shows it."),
  quantity: z.number().int().min(1).max(10_000).describe("How many units, from 1 to 10000."),
});

// Strict on purpose: this tool writes. Every field is checked before anything is saved,
// and there is no way to pass a company, a price or an order number: the company comes
// from the token, the price from the catalog and the number from the database.
const inputSchema = z.strictObject({
  customerEmail: z
    .email("Give the customer's email address, for example orders@bluebell.example.")
    .max(254)
    .transform((email) => email.toLowerCase())
    .describe("The email of an existing customer of the company."),
  orderDate: Day.optional().describe("The order's date, YYYY-MM-DD. Leave out for today. Can't be in the future."),
  items: z
    .array(Item)
    .min(1, "An order needs at least one item.")
    .max(50, "An order can have at most 50 items.")
    .refine(
      (items) => new Set(items.map((item) => item.product.toLowerCase())).size === items.length,
      "Each product may appear only once: add the quantities together instead.",
    )
    .describe("The products and quantities. Each product once. Prices come from the catalog."),
});

const outputSchema = z.object({
  order: z.object({
    order_no: z.string().describe('The new order\'s number, such as "SO-0125".'),
    order_date: z.string(),
    customer: z.string(),
    items: z.array(
      z.object({
        product: z.string(),
        quantity: z.number().int(),
        unit_price: z.string().describe("The catalog price copied into the order, as text with two decimals."),
        line_total: z.string(),
      }),
    ),
    total: z.string().describe("The order total, as text with two decimals."),
  }),
});

export function registerCreateOrder(server: McpServer, caller: TenantContext): void {
  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Create a new order for an existing customer of the user's company, with one or more products and quantities, " +
        "priced at today's catalog prices. It saves a real order immediately and gives it the next order number. " +
        "To place an order, usually call start_order instead, which opens a form the user checks and submits. Call " +
        "this directly only when no form can be shown, or when the user has already confirmed the customer, products " +
        "and quantities in the chat. If it fails, nothing was " +
        "saved; if you are unsure whether an earlier call went through, check with list_orders before calling it again, " +
        "so the order isn't created twice." +
        MONEY_RULE,
      inputSchema,
      outputSchema,
      // It writes (not read-only), but only adds: it never changes or removes anything
      // (not destructive). Calling it twice creates two orders (not idempotent).
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ customerEmail, orderDate, items }) => {
      const date = orderDate ?? today();
      if (date > today()) {
        return toolError(`The order date ${date} is in the future. Use today's date (${today()}) or an earlier one.`);
      }

      let result;
      try {
        result = await createOrder(caller, { customerEmail, orderDate: date, items });
      } catch (error) {
        return storeFailure(
          "create_order",
          error,
          "The order could not be saved, and nothing was saved. Try again in a moment; if you're unsure, check list_orders first.",
        );
      }

      // Not found: the same answer whether it doesn't exist or belongs to another company.
      if (!result.ok && result.notFound === "customer") {
        return toolError(
          `No customer with the email ${result.email} was found. Check the address with the user; ` +
            "get_sales_summary grouped by customer lists the customers who have ordered. Nothing was saved.",
        );
      }
      if (!result.ok) {
        return toolError(
          `No product named ${result.names.map((name) => `"${name}"`).join(", ")} was found. Check the names with the user; ` +
            "get_sales_summary grouped by product lists the products that have sold. Nothing was saved.",
        );
      }

      const { order } = result;
      const lines = order.items
        .map((item) => `- ${item.product}: ${item.quantity} x ${item.unit_price} = ${item.line_total}`)
        .join("\n");
      return {
        content: [
          {
            type: "text",
            text: `Created order ${order.order_no} for ${order.customer} on ${order.order_date}:\n${lines}\nTotal: ${order.total}`,
          },
        ],
        structuredContent: { order },
      };
    },
  );
}
