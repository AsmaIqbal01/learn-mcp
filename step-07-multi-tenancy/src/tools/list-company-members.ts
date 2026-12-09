import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context.js";
import { CompanyMember, listCompanyMembers } from "../auth/members.js";
import { storeFailure, toolError } from "./tool-error.js";

const inputSchema = z.strictObject({
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(50)
    .describe("How many members to return, from 1 to 100. Defaults to 50."),
  cursor: z
    .string()
    .regex(/^\d{1,6}$/)
    .optional()
    .describe("The nextCursor from a previous list_company_members result. Leave out for the first page."),
});

const outputSchema = z.object({
  members: z.array(CompanyMember).describe("The company's members, in the order they joined."),
  nextCursor: z.string().nullable().describe("Pass this as cursor to get the next page, or null if there are no more."),
});

// Admin only. The tool is listed for everyone, and the role check runs here, in the
// handler, on every call: hiding a tool from a list doesn't stop anyone calling it by
// name, and the role comes from the membership table on this request, so a demoted
// admin is refused straight away.
export function registerListCompanyMembers(server: McpServer, caller: TenantContext): void {
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the user's company, with each one's name, email, role (member or admin) " +
        "and when they joined. Only company admins may use this; for anyone else it returns a " +
        "permission error. Use it when an admin asks who is in their company or what role someone has.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit, cursor }) => {
      if (caller.role !== "admin") {
        // A tool error rather than a protocol error, so the model sees the reason and
        // can explain it, instead of retrying or guessing.
        return toolError(
          "Forbidden (403): only company admins can list members, and your role in this company is " +
            `"${caller.role}". Ask a company admin if you need this information. Don't retry this tool.`,
        );
      }

      let page;
      try {
        page = await listCompanyMembers(caller.orgId, limit, cursor);
      } catch (error) {
        return storeFailure("list_company_members", error, "The member list could not be read just now. Try again in a moment.");
      }

      const lines = page.members.map((m) => `- ${m.name} <${m.email}>: ${m.role}, joined ${m.joinedAt.slice(0, 10)}`);
      const more = page.nextCursor ? "\nMore members exist: call list_company_members again with the nextCursor." : "";
      return {
        content: [{ type: "text", text: `${page.members.length} member(s):\n${lines.join("\n")}${more}` }],
        structuredContent: page,
      };
    },
  );
}
