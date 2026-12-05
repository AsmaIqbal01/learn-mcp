import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { NoteSummary } from "../notes/schema.js";
import { listNotes } from "../notes/store.js";
import { storeFailure, toolError } from "./tool-error.js";

const inputSchema = z.strictObject({
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(10)
    .describe("How many notes to return, from 1 to 50. Defaults to 10."),
  cursor: z
    .string()
    .min(1)
    .max(1000)
    .optional()
    .describe("The nextCursor from a previous list_notes result, to get the next page. Leave out for the first page."),
});

const outputSchema = z.object({
  notes: z.array(NoteSummary).describe("Note summaries, newest first. They leave out the note body."),
  nextCursor: z
    .string()
    .nullable()
    .describe("Pass this as cursor to get the next page, or null if there are no more notes."),
});

export function registerListNotes(server: McpServer): void {
  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "List the saved account notes, newest first, as short summaries: ID, title, customer, kind and date, " +
        "without the full text. Use this when the user asks what notes they have or wants to find a note, " +
        "and to look up a note's ID. To read one note in full, use get_note.",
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
      let page;
      try {
        page = await listNotes(limit, cursor);
      } catch (error) {
        if (cursor !== undefined) {
          // KV may reject a cursor it didn't issue, for example one the model made up.
          return toolError("That cursor is not valid. Call list_notes without a cursor to start from the newest notes.");
        }
        return storeFailure("list_notes", error, "The notes could not be read just now. Try list_notes again in a moment.");
      }

      if (page.notes.length === 0) {
        // An empty page after a cursor doesn't mean there are no notes, so say which case this is.
        const text =
          cursor === undefined
            ? "There are no notes yet. Use create_note to save one."
            : "There are no more notes after this cursor. The cursor may be out of date or made up: " +
              "call list_notes without a cursor to start from the newest notes.";
        return { content: [{ type: "text", text }], structuredContent: page };
      }

      const lines = page.notes.map(
        (note) =>
          `- ${note.id}: ${note.title} (${note.kind}${note.customer ? `, ${note.customer}` : ""}, ${note.createdAt.slice(0, 10)})`,
      );
      const summary = `${page.notes.length} note(s), newest first:\n${lines.join("\n")}`;
      const more = page.nextCursor ? "\nMore notes exist: call list_notes again with the nextCursor." : "";

      return {
        content: [{ type: "text", text: summary + more }],
        structuredContent: page,
      };
    },
  );
}
