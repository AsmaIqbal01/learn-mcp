import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { removeMember } from "../auth/companies.js";
import { ROLES } from "../auth/options.js";
import type { TenantContext } from "../tenant/context.js";
import { adminOnly, storeFailure, toolError } from "./tool-error.js";
import { writeLimit } from "./write-limit.js";

const inputSchema = z.strictObject({
  email: z
    .email("Give the member's email address.")
    .max(254)
    .transform((email) => email.toLowerCase())
    .describe("The email address of the member to remove from the user's company."),
});

const outputSchema = z.object({
  email: z.string(),
  role: z.enum(ROLES).describe("The role they had."),
});

const REASONS = {
  not_a_member: (email: string) => `${email} isn't a member of this company, so nothing was removed. Check the address with list_company_members.`,
  self: () => "You can't remove yourself. Ask another admin of this company to do it.",
};

export function registerRemoveMember(server: McpServer, caller: TenantContext): void {
  server.registerTool(
    "remove_member",
    {
      title: "Remove a member",
      description:
        "Remove someone from the user's company by email. They lose access on their very next request, and their " +
        "connected AI apps can't get new access for this company. Their other companies are not affected. Only " +
        "company admins may use this; for anyone else it returns a permission error. Confirm the email with the " +
        "user before calling.",
      inputSchema,
      outputSchema,
      // Takes access away. Removing someone already removed changes nothing more.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ email }) => {
      const limited = await writeLimit(caller, "remove_member");
      if (limited) return limited;

      const refused = adminOnly(caller, "remove members");
      if (refused) return refused;

      let result;
      try {
        result = await removeMember(caller, email);
      } catch (error) {
        return storeFailure("remove_member", error, "The member could not be removed just now, so nothing changed. Try again in a moment.");
      }
      if (!result.ok) return toolError(REASONS[result.reason](email));
      return {
        content: [
          {
            type: "text",
            text: `Removed ${email} (${result.role}) from this company. Their next request is refused.`,
          },
        ],
        structuredContent: { email: result.email, role: result.role },
      };
    },
  );
}
