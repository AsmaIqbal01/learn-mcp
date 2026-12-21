import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context.js";
import { describeSchema, TableInfo } from "../sales/schema-info.js";
import { storeFailure } from "./tool-error.js";

// No arguments: the schema is the same for everyone, and the row counts come from the
// caller's verified company. strictObject refuses any argument, such as an orgId.
const inputSchema = z.strictObject({});

const outputSchema = z.object({
  tables: z.array(TableInfo).describe("The sales tables, with their columns, keys, rules and your company's row counts."),
});

export function registerDescribeSchema(server: McpServer, caller: TenantContext): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describe the sales database: its tables (customers, categories, products, orders, order_items), " +
        "each table's purpose, columns and types, primary and foreign keys, unique and check rules, and how many " +
        "rows the user's company has in each. Use it when the user asks how the data is organized, what a table " +
        "or column means, or how tables relate. To get actual sales figures, use answer_business_question instead.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      let tables;
      try {
        tables = await describeSchema(caller);
      } catch (error) {
        return storeFailure("describe_schema", error, "The database schema could not be read just now. Try again in a moment.");
      }

      const lines = tables.map(
        (table) =>
          `- ${table.name} (${table.rowsInYourCompany} rows in your company): ${table.purpose}\n` +
          `  columns: ${table.columns.map((column) => `${column.name} ${column.type}`).join(", ")}\n` +
          `  key: ${table.primaryKey}` +
          (table.foreignKeys.length ? `\n  links: ${table.foreignKeys.join("; ")}` : ""),
      );
      const text =
        `The sales database has ${tables.length} tables. Every key starts with org_id, the company, ` +
        `so a row can only point at rows of the same company.\n${lines.join("\n")}`;
      return { content: [{ type: "text", text }], structuredContent: { tables } };
    },
  );
}
