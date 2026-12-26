import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { CompanySettings, SettingsIncomplete, updateSettings } from "../settings/settings.js";
import type { TenantContext } from "../tenant/context.js";
import { adminOnly, storeFailure, toolError } from "./tool-error.js";
import { writeLimit } from "./write-limit.js";

const inputSchema = z
  .strictObject({
    currency: z
      .string()
      .regex(/^[A-Za-z]{3}$/, "Use a three-letter ISO 4217 code, such as USD or PKR.")
      .transform((code) => code.toUpperCase())
      .optional()
      .describe("The company's currency, as a three-letter ISO 4217 code such as USD or PKR."),
    fiscalYearStartMonth: z
      .number()
      .int()
      .min(1)
      .max(12)
      .optional()
      .describe("The month the fiscal year starts, 1 = January ... 12 = December."),
    salesThreshold: z
      .number()
      .min(0)
      .max(1_000_000_000)
      .multipleOf(0.01, "Use at most two decimal places.")
      .optional()
      .describe("The sales amount to watch for, in the company's currency, such as 5000 or 2500.50."),
  })
  .refine((change) => Object.values(change).some((value) => value !== undefined), "Give at least one setting to change.");

const outputSchema = z.object({ settings: CompanySettings });

export function registerUpdateCompanySettings(server: McpServer, caller: TenantContext): void {
  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Change the user's company settings: currency, fiscal year start month, and sales threshold. Give only " +
        "what changes; the rest stays. A company with no settings yet needs all three. Only company admins may " +
        "use this; for anyone else it returns a permission error. Confirm the new values with the user first.",
      inputSchema,
      outputSchema,
      // Destructive in the MCP sense: it overwrites the previous values (not only adds).
      // Idempotent: calling it again with the same values changes nothing more.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (change) => {
      const limited = await writeLimit(caller, "update_company_settings");
      if (limited) return limited;

      const refused = adminOnly(caller, "change the company's settings");
      if (refused) return refused;

      let settings;
      try {
        settings = await updateSettings(caller, change);
      } catch (error) {
        if (error instanceof SettingsIncomplete) return toolError(`${error.message} Ask the user for any that are missing.`);
        return storeFailure(
          "update_company_settings",
          error,
          "The settings could not be saved just now, so nothing changed. Check with get_company_settings, then try again.",
        );
      }
      return {
        content: [
          {
            type: "text",
            text:
              `Saved. Currency ${settings.currency}, fiscal year starts in month ${settings.fiscalYearStartMonth}, ` +
              `sales threshold ${settings.salesThreshold} ${settings.currency}.`,
          },
        ],
        structuredContent: { settings },
      };
    },
  );
}
