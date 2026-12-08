import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Identity } from "../auth/identity.js";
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

export function registerCompareDesigns(server: McpServer, caller: Identity): void {
  server.registerTool(
    "compare_designs",
    {
      title: "Compare the spreadsheet with the normalized tables",
      description:
        "Ask one question of both the company's old flat sales spreadsheet and the normalized database, and report " +
        "the differences and which anomaly or normal form explains each one. Use it when the user asks why the " +
        "data was redesigned, why the spreadsheet gave a customer two cities, why its totals were wrong, or what " +
        "normalization fixed. For ordinary sales questions, use answer_business_question instead.",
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
