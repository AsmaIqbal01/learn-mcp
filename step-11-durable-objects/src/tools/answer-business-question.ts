import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context.js";
import { Row } from "../sales/db.js";
import { answerQuestion, QUESTION_NAMES, QUESTIONS } from "../sales/questions.js";
import { Day } from "./day.js";
import { storeFailure, toolError } from "./tool-error.js";
import { MONEY_RULE } from "./money.js";

// The model picks a question by name and may narrow it. There is no way to pass SQL, a
// table name or a company: strictObject refuses any other argument.
const inputSchema = z.strictObject({
  question: z
    .enum(QUESTION_NAMES)
    .describe(QUESTION_NAMES.map((name) => `${name}: ${QUESTIONS[name].description}`).join("; ")),
  from: Day.optional().describe("First day of the period, YYYY-MM-DD. Leave out to start from the first order."),
  to: Day.optional().describe("Last day of the period, YYYY-MM-DD. Leave out to include up to the latest order."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(24)
    .describe("The most rows to return, from 1 to 100. Defaults to 24. Use a small number, such as 5, for a top-5."),
});

const outputSchema = z.object({
  question: z.enum(QUESTION_NAMES),
  title: z.string(),
  period: z.object({
    from: z.string().nullable().describe("First day included, or null for the beginning."),
    to: z.string().nullable().describe("Last day included, or null for the latest order."),
  }),
  rows: z.array(Row).describe("The answer. Money is text with two decimals, such as \"7222.21\"."),
  truncated: z.boolean().describe("True if more rows exist: call again with a larger limit to see them."),
});

export function registerAnswerBusinessQuestion(server: McpServer, caller: TenantContext): void {
  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer one of ten fixed business questions from the user's company's sales data, optionally for a date range: " +
        "revenue by month, top products, top customers, revenue by category, average order value, sales by city, " +
        "repeat customers, products with no sales, lapsed customers, and products sold at more than one price. " +
        "Use it for the questions get_sales_summary doesn't cover: categories, average order value, cities, repeat " +
        "or lapsed customers, unsold products and price changes. For revenue by month, top products or top " +
        "customers, use get_sales_summary instead, which shows them as a chart. Pick the question that fits best " +
        "and say which one you used. It can't run other queries. For how the tables are organized, use describe_schema." +
        MONEY_RULE,
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ question, from, to, limit }) => {
      if (from && to && from > to) {
        return toolError(`The period starts (${from}) after it ends (${to}). Swap from and to, or leave one out.`);
      }
      const period = { from: from ?? null, to: to ?? null };

      let answer;
      try {
        answer = await answerQuestion(caller, question, period, limit);
      } catch (error) {
        return storeFailure("answer_business_question", error, "The sales data could not be read just now. Try again in a moment.");
      }

      const { title } = QUESTIONS[question];
      const range = from || to ? ` (${from ?? "start"} to ${to ?? "latest"})` : "";
      const body =
        answer.rows.length === 0
          ? "No rows: nothing in your company's data matches this question for this period."
          : answer.rows
              .map((row) => `- ${Object.entries(row).map(([key, value]) => `${key}: ${value ?? "none"}`).join(", ")}`)
              .join("\n");
      const more = answer.truncated ? `\nMore rows exist: call again with a limit above ${limit} to see them.` : "";
      return {
        content: [{ type: "text", text: `${title}${range}:\n${body}${more}` }],
        structuredContent: { question, title, period, rows: answer.rows, truncated: answer.truncated },
      };
    },
  );
}
