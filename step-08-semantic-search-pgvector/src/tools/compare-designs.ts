import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context.js";
import { COMPARISON_NAMES, COMPARISONS, compareDesigns, NoSpreadsheet } from "../sales/compare.js";
import { Row } from "../sales/db.js";
import { storeFailure, toolError } from "./tool-error.js";

const inputSchema = z.strictObject({
  question: z
    .enum(COMPARISON_NAMES)
    .describe(COMPARISON_NAMES.map((name) => `${name}: ${COMPARISONS[name]}`).join("; ")),
});

const outputSchema = z.object({
  question: z.enum(COMPARISON_NAMES),
  spreadsheet: z.array(Row).describe("The answer from the old flat spreadsheet (staging.flat_sales)."),
  normalized: z.array(Row).describe("The answer from the normalized tables."),
  differences: z.array(z.string()).describe("What differs between the two, and which normalization problem causes it."),
});

export function registerCompareDesigns(server: McpServer, caller: TenantContext): void {
  server.registerTool(
    "compare_designs",
    {
      title: "Compare the spreadsheet with the normalized tables",
      // The first sentence names the trigger (the old spreadsheet) because in testing Claude
      // sent "why did the spreadsheet show two cities?" to answer_business_question: the word
      // "cities" matched its sales_by_city question better than this description matched.
      description:
        "Use this for any question about the company's old sales spreadsheet: what it showed, why it disagreed with " +
        "itself, or why it gave a different answer from today's data. That includes a customer shown with two cities " +
        "or two emails (question: customer_details), category totals the spreadsheet couldn't add up " +
        "(revenue_by_category), and cells listing several products (product_list). It is the only tool that can read " +
        "the spreadsheet: answer_business_question sees only the normalized tables, so it can't explain the " +
        "spreadsheet even when the question mentions cities, revenue or products. It asks one question of both designs " +
        "and reports each difference with the anomaly or normal form that explains it. For sales questions that don't " +
        "mention the spreadsheet, use answer_business_question.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ question }) => {
      let result;
      try {
        result = await compareDesigns(caller, question);
      } catch (error) {
        if (error instanceof NoSpreadsheet) {
          return toolError(
            "Your company has no old spreadsheet loaded, so there is nothing to compare: its sales were entered " +
              "straight into the normalized tables. Use answer_business_question or describe_schema instead. Don't retry this tool.",
          );
        }
        return storeFailure("compare_designs", error, "The two designs could not be compared just now. Try again in a moment.");
      }

      const text =
        `Spreadsheet vs normalized tables, ${question}:\n` + result.differences.map((line) => `- ${line}`).join("\n");
      return { content: [{ type: "text", text }], structuredContent: { question, ...result } };
    },
  );
}
