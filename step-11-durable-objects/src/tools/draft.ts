import { z } from "zod";
import type { Draft, DraftLock } from "../state/user-state.js";
import { toolError } from "./tool-error.js";

// What the four draft tools share: the draft's shape, its text, and the answer when a submit is
// in the way.

export const DraftOutput = z.object({
  customerEmail: z.string().nullable().describe("The customer's email, or null if none has been given yet."),
  items: z.array(z.object({ product: z.string(), quantity: z.number().int() })),
  updatedAt: z.string().describe("When the draft was last changed or submitted, as an ISO 8601 date and time. It is deleted 24 hours later."),
});

export function draftText(draft: Draft): string {
  const lines = draft.items.map((item) => `- ${item.product}: ${item.quantity}`);
  return [`Customer: ${draft.customerEmail ?? "not set yet"}`, ...(lines.length > 0 ? lines : ["No products yet."])].join("\n");
}

export function lockedError(lock: DraftLock) {
  return toolError(
    lock.reason === "submitting"
      ? `This draft is being submitted right now. Wait ${lock.retryAfterSeconds} seconds, then call view_draft. Nothing was changed.`
      : "An earlier submit of this draft didn't finish, so its order may already be saved, and the draft can't be changed. " +
          "Call submit_draft again to finish it: that never creates a second order. Nothing was changed.",
  );
}
