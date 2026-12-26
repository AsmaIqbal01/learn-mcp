import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createOrder } from "../sales/create-order.js";
import { userState } from "../state/user-state.js";
import type { TenantContext } from "../tenant/context.js";
import { createdText, notFoundText, OrderOutput, today } from "./create-order.js";
import { lockedError } from "./draft.js";
import { MONEY_RULE } from "./money.js";
import { storeFailure, toolError } from "./tool-error.js";
import { writeLimit } from "./write-limit.js";

const inputSchema = z.strictObject({});
const outputSchema = z.object({
  order: OrderOutput,
  alreadySaved: z.boolean().describe("True when an earlier submit had already saved this order, so none was added now."),
});

// Turns the draft into an order. The draft is in the user's Durable Object and the order in
// Neon, and no transaction covers both, so it takes three steps:
//   1. the object locks the draft and gives this submit a ticket (a second submit is refused);
//   2. createOrder saves the order in Neon, marked with the ticket's submission ID;
//   3. the object clears the draft, or unlocks it if nothing was saved.
// If the Worker stops anywhere in between, the next submit reuses the same ID, and
// createOrder returns the order that ID already has instead of adding one.
export function registerSubmitDraft(server: McpServer, caller: TenantContext): void {
  server.registerTool(
    "submit_draft",
    {
      title: "Submit the draft order",
      description:
        "Create a real order from the user's draft, dated today and priced at today's catalog prices, then clear the " +
        "draft. Call it only after the user has seen the draft (view_draft) and confirmed it. If it fails, the draft is " +
        "kept, and calling it again never creates a second order. Don't call create_order for the same items." +
        MONEY_RULE,
      inputSchema,
      outputSchema,
      // Writes and only adds. Repeating it after a success finds no draft, and after a failure
      // finds the same order, so a retry adds nothing (idempotent).
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const limited = await writeLimit(caller, "submit_draft");
      if (limited) return limited;

      const state = userState(caller);
      let begun;
      try {
        begun = await state.beginSubmit();
      } catch (error) {
        return storeFailure("submit_draft", error, "The draft could not be submitted just now. Try again in a moment.");
      }
      if (begun.status === "locked") return lockedError(begun.lock);
      if (begun.status === "empty") {
        return toolError(
          "There is no draft order to submit. If it was submitted a moment ago, list_orders shows the order; otherwise start one with add_to_draft.",
        );
      }
      if (begun.status === "incomplete") {
        return toolError(`The draft still needs ${begun.missing.join(" and ")}. Ask the user, then call add_to_draft. No order was created.`);
      }
      const { ticket, customerEmail, items } = begun;

      let result;
      try {
        result = await createOrder(caller, { customerEmail, orderDate: today(), items, submissionId: ticket.submissionId });
      } catch (error) {
        // The connection may have dropped after Neon saved the order, so the outcome is unknown.
        await settle(() => state.releaseSubmit(ticket, "unknown"));
        return storeFailure(
          "submit_draft",
          error,
          "The order could not be confirmed. The draft is kept. Call submit_draft again in a moment: it never creates a second order.",
        );
      }

      if (!result.ok) {
        await settle(() => state.releaseSubmit(ticket, "not_saved"));
        return toolError(
          `${notFoundText(result)} The draft is kept. A wrong customer can be replaced with add_to_draft; for a wrong product, ` +
            "call clear_draft and add the right items again.",
        );
      }

      // Saved. If clearing fails, the order still stands and the user must hear so: the draft keeps
      // its submission ID, so submitting it again returns this same order and clears it.
      await settle(() => state.finishSubmit(ticket));
      const { order, alreadySaved } = result;
      const note = alreadySaved ? "An earlier submit had already saved this order, so no new one was added.\n" : "";
      return { content: [{ type: "text", text: note + createdText(order) }], structuredContent: { order, alreadySaved } };
    },
  );
}

// Tells the object how the submit ended. A failure here must not hide the answer the user is
// waiting for: it is logged, and the lock runs out by itself (LOCK_MS).
async function settle(tell: () => Promise<unknown>): Promise<void> {
  try {
    await tell();
  } catch (error) {
    storeFailure("submit_draft", error, "");
  }
}
