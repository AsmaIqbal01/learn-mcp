import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { userState } from "../state/user-state.js";
import type { TenantContext } from "../tenant/context.js";
import { DraftOutput, draftText } from "./draft.js";
import { storeFailure } from "./tool-error.js";

const inputSchema = z.strictObject({});
const outputSchema = z.object({ draft: DraftOutput.nullable().describe("Null when the user has no draft.") });

export function registerViewDraft(server: McpServer, caller: TenantContext): void {
  server.registerTool(
    "view_draft",
    {
      title: "View the draft order",
      description:
        "Show the user's own draft order: its customer, products and quantities. Call it before submit_draft, so the " +
        "user can confirm what will be ordered. For orders already placed, use list_orders.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const draft = await userState(caller).getDraft();
        return {
          content: [{ type: "text", text: draft ? draftText(draft) : "There is no draft order. Start one with add_to_draft." }],
          structuredContent: { draft },
        };
      } catch (error) {
        return storeFailure("view_draft", error, "The draft could not be read just now. Try again in a moment.");
      }
    },
  );
}
