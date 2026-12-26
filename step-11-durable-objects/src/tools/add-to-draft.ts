import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { MAX_DRAFT_ITEMS, MAX_QUANTITY, userState } from "../state/user-state.js";
import type { TenantContext } from "../tenant/context.js";
import { CustomerEmail, OrderItems } from "./create-order.js";
import { DraftOutput, draftText, lockedError } from "./draft.js";
import { storeFailure, toolError } from "./tool-error.js";
import { writeLimit } from "./write-limit.js";

// The same rules as create_order, except that everything may arrive bit by bit.
const inputSchema = z
  .strictObject({
    customerEmail: CustomerEmail.optional().describe(
      "The email of an existing customer. Only if the user gave it or a tool returned it. Replaces the draft's customer.",
    ),
    items: OrderItems.optional().describe("Products and quantities to add. A product already in the draft gets this much more."),
  })
  .refine((input) => input.customerEmail !== undefined || input.items !== undefined, "Give a customerEmail, items, or both.");

const outputSchema = z.object({ draft: DraftOutput });

export function registerAddToDraft(server: McpServer, caller: TenantContext): void {
  server.registerTool(
    "add_to_draft",
    {
      title: "Add to the draft order",
      description:
        "Add products, the customer, or both to the user's draft order, which is kept between messages and chats until 24 hours after its last change. Use " +
        "it when the user is building an order up over several messages (\"add 3 Dish Soap to my draft\"). For an order " +
        "placed in one go, use start_order instead. Quantities add to what is already there, so don't repeat a call that " +
        "worked. To lower a quantity or remove a product, call clear_draft and add the right items again. It creates no " +
        "order, and product names and the customer are only checked by submit_draft.",
      inputSchema,
      outputSchema,
      // Changes only the user's own draft. Adding twice adds twice (not idempotent).
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ customerEmail, items }) => {
      const limited = await writeLimit(caller, "add_to_draft");
      if (limited) return limited;

      let result;
      try {
        result = await userState(caller).addToDraft({ customerEmail, items: items ?? [] });
      } catch (error) {
        return storeFailure("add_to_draft", error, "The draft could not be changed just now. Call view_draft to see it before trying again.");
      }
      switch (result.status) {
        case "locked":
          return lockedError(result.lock);
        case "too_many_items":
          return toolError(`A draft can have at most ${MAX_DRAFT_ITEMS} products. Nothing was added.`);
        case "too_many_units":
          return toolError(`That would make more than ${MAX_QUANTITY} units of ${result.product}, the most one order can have. Nothing was added.`);
        case "ok":
          return {
            content: [{ type: "text", text: `Draft updated. It isn't an order yet.\n${draftText(result.draft)}` }],
            structuredContent: { draft: result.draft },
          };
      }
    },
  );
}
