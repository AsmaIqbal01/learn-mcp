import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { listMyCompanies, MyCompany } from "../auth/companies.js";
import type { TenantContext } from "../tenant/context.js";
import { storeFailure } from "./tool-error.js";

const inputSchema = z.strictObject({});

const outputSchema = z.object({
  companies: z.array(MyCompany).describe("Every company the user belongs to, with their role in each."),
  howToSwitch: z.string().describe("What the user does to work in another company."),
});

// Lists the caller's companies and says how to work in another one. It never switches:
// a token speaks for the one company chosen when the user connected, for its whole life,
// so switching means reconnecting and choosing again on the sign-in page (TENANCY.md).
const HOW_TO_SWITCH =
  "This connection works in one company only. To work in another, disconnect this server in your AI app, " +
  "connect it again, and choose that company when the sign-in page asks.";

export function registerListMyCompanies(server: McpServer, caller: TenantContext): void {
  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List every company the user belongs to, with their role in each, and mark the one this connection is " +
        "working in. Use it when the user asks which companies they can see or how to work in another company. " +
        "It can't switch companies: tell the user to reconnect and choose the company when signing in.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      let companies;
      try {
        companies = await listMyCompanies(caller);
      } catch (error) {
        return storeFailure("list_my_companies", error, "Your companies could not be read just now. Try again in a moment.");
      }
      const lines = companies.map((c) => `- ${c.name}: ${c.role}${c.current ? " (this connection)" : ""}`);
      return {
        content: [{ type: "text", text: `${companies.length} company(ies):\n${lines.join("\n")}\n\n${HOW_TO_SWITCH}` }],
        structuredContent: { companies, howToSwitch: HOW_TO_SWITCH },
      };
    },
  );
}
