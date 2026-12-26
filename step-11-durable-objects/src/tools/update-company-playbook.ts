import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { CompanyPlaybook, PlaybookChange, updatePlaybook } from "../skills/playbook.js";
import type { TenantContext } from "../tenant/context.js";
import { adminOnly, storeFailure } from "./tool-error.js";
import { writeLimit } from "./write-limit.js";

const outputSchema = z.object({ playbook: CompanyPlaybook });

// The admin's way to change the company's playbook, which the server serves to the
// company's users as the company-playbook skill (src/skills/playbook.ts). Separate from
// update_company_settings on purpose: settings are numbers the tools compute with, and the
// playbook is text the skill quotes.
export function registerUpdateCompanyPlaybook(server: McpServer, caller: TenantContext): void {
  server.registerTool(
    "update_company_playbook",
    {
      title: "Update company playbook",
      description:
        "Change the user's company playbook: its sales targets, product terms and sign-off steps for sales " +
        "reviews. Give only the parts that change; each part given replaces that part whole (a list replaces the " +
        "whole list). Up to 10 targets and 8 steps of one line each (200 characters), and 2,000 characters of " +
        "terms. The playbook is served to this company's users as the company-playbook skill, and clients ask " +
        "users to approve it again after a change. Only company admins may use this; for anyone else it returns " +
        "a permission error. Confirm the new text with the user first.",
      inputSchema: PlaybookChange,
      outputSchema,
      // Destructive in the MCP sense: it overwrites the previous text (not only adds).
      // Idempotent: calling it again with the same text changes nothing more.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (change) => {
      const limited = await writeLimit(caller, "update_company_playbook");
      if (limited) return limited;

      const refused = adminOnly(caller, "change the company's playbook");
      if (refused) return refused;

      let playbook;
      try {
        playbook = await updatePlaybook(caller, change);
      } catch (error) {
        return storeFailure(
          "update_company_playbook",
          error,
          "The playbook could not be saved just now, so nothing changed. Try again in a moment.",
        );
      }
      return {
        content: [
          {
            type: "text",
            text:
              `Saved the company playbook: ${playbook.salesTargets.length} sales target(s), ` +
              `${playbook.productTerms.length} characters of product terms, ${playbook.signOffSteps.length} sign-off step(s). ` +
              "The company-playbook skill now has new content, so a client that loaded it before will ask to approve it again.",
          },
        ],
        structuredContent: { playbook },
      };
    },
  );
}
