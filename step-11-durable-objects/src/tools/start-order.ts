import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context.js";
import { orderOptions } from "../sales/order-options.js";
import { WIDGETS } from "../widgets/catalog.js";
import { storeFailure } from "./tool-error.js";

// The most customers and products the form lists. Far below the hosts' result limit
// (about 150,000 characters), and a company with more can still type a value.
const OPTION_LIMIT = 200;

// Opens the order form. It saves nothing: it only reads what the form offers and passes
// on what the model already knows (a customer, some products) to fill the form in. The
// user checks the form and presses Create order, and the widget then calls create_order.
// That press is the user's confirmation. Strict, and no company: that comes from the token.
const inputSchema = z.strictObject({
  customerEmail: z
    .string()
    .trim()
    .max(254)
    .optional()
    .describe("The customer's email, only if the user gave it. Never guess one: pass customerName instead."),
  customerName: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "The customer's name as the user said it, such as Bluebell Pharmacy. The server looks it up among the " +
        "company's own customers and fills in the email when exactly one fits. Not needed with customerEmail.",
    ),
  items: z
    .array(
      z.strictObject({
        product: z.string().trim().min(1).max(200).describe("A product name the user mentioned."),
        quantity: z.number().int().min(1).max(10_000).describe("How many units, from 1 to 10000."),
      }),
    )
    .max(50)
    .optional()
    .describe("Products and quantities the user mentioned, to fill in. Leave out if none."),
});

const outputSchema = z.object({
  customers: z.array(z.object({ name: z.string(), email: z.string(), city: z.string() })),
  products: z.array(z.object({ name: z.string(), list_price: z.string().describe("Today's catalog price, two decimals.") })),
  truncated: z.object({ customers: z.boolean(), products: z.boolean() }),
  draft: z.object({
    customerEmail: z.string().nullable(),
    customerName: z.string().nullable().describe("The name the user gave, if it didn't fit exactly one customer."),
    items: z.array(z.object({ product: z.string(), quantity: z.number().int() })),
  }),
});

export function registerStartOrder(server: McpServer, caller: TenantContext): void {
  registerAppTool(
    server,
    "start_order",
    {
      title: "Start an order",
      description:
        "Open an order form in the chat for the user's company, where the user picks the customer and products, " +
        "checks the estimated total and presses Create order. It saves nothing itself. This is the usual way to " +
        "place an order in one go: use it whenever the user wants to place, start or enter an order now, even if details " +
        "are missing. If the user is building an order up over several messages, or asks about their draft, use " +
        "add_to_draft, view_draft and submit_draft instead. Fill in customerName (or customerEmail) and items with whatever the user already said, and " +
        "leave the rest for the form. The form calls create_order when the user presses Create order, so don't call create_order " +
        "yourself afterwards.",
      inputSchema,
      outputSchema,
      // Only reads: calling it twice opens two forms and changes nothing.
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.orderForm.uri } },
    },
    async ({ customerEmail, customerName, items }) => {
      // An email the user gave is exact, so it wins and the name isn't looked up.
      const email = customerEmail?.toLowerCase() || null;
      const name = email ? undefined : customerName;
      let found;
      try {
        found = await orderOptions(caller, OPTION_LIMIT, name);
      } catch (error) {
        return storeFailure("start_order", error, "The order form could not be opened just now. Try again in a moment.");
      }
      const { options, matched } = found;
      const unmatched = name && !matched ? name : null;
      const draft = { customerEmail: email ?? matched?.email ?? null, customerName: unmatched, items: items ?? [] };
      // The same words whether the name fits nobody, several customers or only another
      // company's customer (which this query can't see), so they give nothing away.
      const customerNote = matched
        ? `Customer filled in: ${matched.name} (${matched.email}). `
        : unmatched
          ? `"${unmatched}" doesn't match exactly one customer, so the customer is blank: the user must choose. `
          : "";
      // What a client without widgets shows instead of the form.
      const text =
        `Order form opened: ${options.customers.length} customer(s) and ${options.products.length} product(s) to choose from. ` +
        customerNote +
        "Nothing has been saved. If no form appears, confirm the customer's email, the products and the quantities " +
        "with the user, then call create_order.";
      return { content: [{ type: "text", text }], structuredContent: { ...options, draft } };
    },
  );
}
