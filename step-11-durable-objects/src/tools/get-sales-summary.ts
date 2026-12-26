import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context.js";
import { Row } from "../sales/db.js";
import { answerQuestion, type QuestionName } from "../sales/questions.js";
import { WIDGETS } from "../widgets/catalog.js";
import { Day } from "./day.js";
import { storeFailure, toolError } from "./tool-error.js";
import { MONEY_RULE } from "./money.js";

// Totals, not rows: a handful of grouped lines the model can read in one go, instead of
// paging through every order to add them up. It reuses the tested queries behind
// answer_business_question rather than a second copy of the same SQL.
const GROUPINGS = {
  month: "monthly_revenue",
  product: "top_products",
  customer: "top_customers",
} as const satisfies Record<string, QuestionName>;
type Grouping = keyof typeof GROUPINGS;
const GROUPING_NAMES = Object.keys(GROUPINGS) as [Grouping, ...Grouping[]];

const inputSchema = z.strictObject({
  groupBy: z
    .enum(GROUPING_NAMES)
    .describe("month: orders and revenue per month, oldest first; product: revenue and units per product, best first; customer: revenue and orders per customer, best first."),
  from: Day.optional().describe("First day of the period, YYYY-MM-DD. Leave out to start from the first order."),
  to: Day.optional().describe("Last day of the period, YYYY-MM-DD. Leave out to include up to the latest order."),
  limit: z.number().int().min(1).max(50).default(12).describe("The most groups to return, from 1 to 50. Defaults to 12."),
});

const outputSchema = z.object({
  groupBy: z.enum(GROUPING_NAMES),
  period: z.object({ from: z.string().nullable(), to: z.string().nullable() }),
  totals: z.object({
    orders: z.number().int().describe("All orders in the period, not just the groups shown."),
    revenue: z.string().describe("All revenue in the period, as text with two decimals."),
  }),
  groups: z.array(Row).describe("One row per month, product or customer. Money is text with two decimals."),
  truncated: z.boolean().describe("True if more groups exist: call again with a larger limit to see them."),
});

export function registerGetSalesSummary(server: McpServer, caller: TenantContext): void {
  // registerAppTool links the tool to the sales chart (see list-orders.ts for why).
  registerAppTool(
    server,
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Show the user's company's sales for a period as a bar chart: total orders and revenue, plus revenue grouped " +
        "by month (a trend over time), by product or by customer (a ranking, best first). This is the tool for " +
        "\"how are sales going\", \"revenue by month\", \"which products sell best\", \"who are our biggest " +
        "customers\" or \"chart our sales\", rather than answer_business_question. For individual orders, use " +
        "list_orders." +
        MONEY_RULE,
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.salesChart.uri } },
    },
    async ({ groupBy, from, to, limit }) => {
      if (from && to && from > to) {
        return toolError(`The period starts (${from}) after it ends (${to}). Swap from and to, or leave one out.`);
      }
      const period = { from: from ?? null, to: to ?? null };

      let grouped, overall;
      try {
        // Two short queries: the groups, and the period's totals (one row).
        [grouped, overall] = await Promise.all([
          answerQuestion(caller, GROUPINGS[groupBy], period, limit),
          answerQuestion(caller, "average_order_value", period, 1),
        ]);
      } catch (error) {
        return storeFailure("get_sales_summary", error, "The sales data could not be read just now. Try again in a moment.");
      }

      const first = overall.rows[0];
      const totals = { orders: Number(first?.orders ?? 0), revenue: String(first?.revenue ?? "0.00") };
      const range = from || to ? ` from ${from ?? "the start"} to ${to ?? "the latest order"}` : "";
      const lines =
        grouped.rows.length === 0
          ? "No sales in this period."
          : grouped.rows.map((row) => `- ${Object.entries(row).map(([k, v]) => `${k}: ${v ?? "none"}`).join(", ")}`).join("\n");
      const more = grouped.truncated ? `\nMore groups exist: call again with a limit above ${limit} to see them.` : "";
      return {
        content: [
          {
            type: "text",
            text: `Sales${range}: ${totals.orders} orders, revenue ${totals.revenue}.\nBy ${groupBy}:\n${lines}${more}`,
          },
        ],
        structuredContent: { groupBy, period, totals, groups: grouped.rows, truncated: grouped.truncated },
      };
    },
  );
}
