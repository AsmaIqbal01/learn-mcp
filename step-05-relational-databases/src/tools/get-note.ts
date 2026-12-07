import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { Note, NoteId } from "../notes/schema.js";
import { getNote, type Owner } from "../notes/store.js";
import { storeFailure, toolError } from "./tool-error.js";

const inputSchema = z.strictObject({ id: NoteId });

// owner is the caller, from the verified token. Another user's note ID finds nothing,
// because the lookup only ever reads under the caller's own key prefix.
export function registerGetNote(server: McpServer, owner: Owner): void {
  server.registerTool(
    "get_note",
    {
      title: "Read an account note",
      description:
        "Read one of your saved account notes in full, including its text, by its ID. " +
        "Use this when the user wants the details of a note. If you don't have the note's ID, use list_notes first.",
      inputSchema,
      outputSchema: Note,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      let note;
      try {
        note = await getNote(owner, id);
      } catch (error) {
        return storeFailure("get_note", error, `Note ${id} could not be read just now. Try get_note again in a moment.`);
      }
      if (note === null) {
        return toolError(`No note has the ID ${id}. Use list_notes to find the right ID.`);
      }

      const about = note.customer ? ` about ${note.customer}` : "";
      return {
        content: [
          {
            type: "text",
            text: `Note ${note.id}, "${note.title}" (${note.kind}${about}, ${note.createdAt}):\n\n${note.body}`,
          },
        ],
        structuredContent: note,
      };
    },
  );
}
