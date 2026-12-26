import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { userState } from "../state/user-state.js";
import type { TenantContext } from "../tenant/context.js";
import { lockedError } from "./draft.js";
import { storeFailure } from "./tool-error.js";
import { writeLimit } from "./write-limit.js";

const inputSchema = z.strictObject({});
const outputSchema = z.object({
  cleared: z.boolean().describe("False when there was no draft to clear."),
  mayHaveBeenOrdered: z.boolean().describe("True when an earlier submit didn't finish, so its order may be saved."),
});

export function registerClearDraft(server: McpServer, caller: TenantContext): void {
  server.registerTool(
    "clear_draft",
    {
      title: "Clear the draft order",
      description:
        "Delete the user's draft order and everything in it. It can't be undone, so call it only when the user asks to " +
        "discard or restart the draft. It never touches orders already placed. submit_draft clears the draft itself.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const limited = await writeLimit(caller, "clear_draft");
      if (limited) return limited;

      let result;
      try {
        result = await userState(caller).clearDraft();
      } catch (error) {
        return storeFailure("clear_draft", error, "The draft could not be cleared just now. Try again in a moment.");
      }
      if (result.status === "locked") return lockedError(result.lock);
      const { cleared, mayHaveBeenOrdered } = result;
      const text = !cleared
        ? "There was no draft to clear."
        : mayHaveBeenOrdered
          ? "Draft cleared. An earlier submit of it didn't finish, so its order may have been saved: check list_orders before ordering again."
          : "Draft cleared.";
      return { content: [{ type: "text", text }], structuredContent: { cleared, mayHaveBeenOrdered } };
    },
  );
}
