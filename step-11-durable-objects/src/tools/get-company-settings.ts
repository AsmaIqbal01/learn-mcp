import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { CompanySettings, getSettings } from "../settings/settings.js";
import type { TenantContext } from "../tenant/context.js";
import { storeFailure, toolError } from "./tool-error.js";

const inputSchema = z.strictObject({});

const outputSchema = z.object({ settings: CompanySettings });

// Any member may read the settings: they shape how the company's numbers are read
// (which currency, when the fiscal year starts, what counts as a big sale).
export function registerGetCompanySettings(server: McpServer, caller: TenantContext): void {
  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Get the user's company settings: its currency (an ISO 4217 code), the month its fiscal year starts, and the " +
        "sales amount it watches for. The other tools return money without a currency, so this is where the " +
        "currency comes from; the start month turns a fiscal year or quarter into from and to dates.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      let settings;
      try {
        settings = await getSettings(caller);
      } catch (error) {
        return storeFailure("get_company_settings", error, "The company settings could not be read just now. Try again in a moment.");
      }
      if (settings === null) {
        // No default is guessed: a wrong currency is worse than none (TENANCY.md).
        return toolError(
          "This company has no settings yet. A company admin can set all three (currency, fiscal year start month " +
            "and sales threshold) with update_company_settings.",
        );
      }
      return {
        content: [
          {
            type: "text",
            text:
              `Currency ${settings.currency}, fiscal year starts in month ${settings.fiscalYearStartMonth}, ` +
              `sales threshold ${settings.salesThreshold} ${settings.currency}.`,
          },
        ],
        structuredContent: { settings },
      };
    },
  );
}
