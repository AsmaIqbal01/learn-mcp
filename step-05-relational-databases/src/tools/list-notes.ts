import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { NoteSummary } from "../notes/schema.js";
import { listNotes, type Owner } from "../notes/store.js";
import { storeFailure } from "./tool-error.js";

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

// owner is the caller, from the verified token: the tool lists only their own notes.
export function registerListNotes(server: McpServer, owner: Owner): void {
  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "List your own saved account notes, newest first, as short summaries: ID, title, customer, kind and date, " +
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
        page = await listNotes(owner, limit, cursor);
      } catch (error) {
        // With a cursor, the failure may be a bad cursor (one KV didn't issue, or one the
        // model made up) or a store outage. KV doesn't document an error that tells them
        // apart, so the message names both and gives a next step that works for either.
        // Either way the details go to the Workers logs.
        const message =
          cursor === undefined
            ? "The notes could not be read just now. Try list_notes again in a moment."
            : "The notes could not be read with that cursor. The cursor may be out of date or invalid, " +
              "or the notes store may be briefly unavailable. Call list_notes without a cursor to start " +
              "again from the newest notes, and if that fails too, try again in a moment.";
        return storeFailure("list_notes", error, message);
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
