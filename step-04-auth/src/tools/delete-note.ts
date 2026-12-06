import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { NoteId, NoteTitle } from "../notes/schema.js";
import { deleteNote, type Owner } from "../notes/store.js";
import type { OnNotesChanged } from "../server.js";
import { storeFailure, toolError } from "./tool-error.js";

const inputSchema = z.strictObject({ id: NoteId });

const outputSchema = z.object({
  deletedId: NoteId.describe("The ID of the note that was deleted."),
  title: NoteTitle.describe("The title of the note that was deleted."),
});

// owner is the caller, from the verified token: they can only delete their own notes.
export function registerDeleteNote(server: McpServer, owner: Owner, onNotesChanged: OnNotesChanged): void {
  server.registerTool(
    "delete_note",
    {
      title: "Delete an account note",
      description:
        "Permanently delete one of your saved account notes by its ID. This cannot be undone. " +
        "Use this only when the user asks to delete or remove a specific note. " +
        "If you don't have the note's ID, use list_notes first to find it.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true, // lets the host ask the user before it runs
        idempotentHint: true, // deleting the same note again changes nothing more
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      let deleted;
      try {
        deleted = await deleteNote(owner, id);
      } catch (error) {
        // The failure may have come before or after the delete, so don't claim either way.
        return storeFailure(
          "delete_note",
          error,
          `Note ${id} may not have been deleted, because the notes store could not be reached. ` +
            "Use get_note to check whether it still exists, then try delete_note again if it does.",
        );
      }
      if (deleted === null) {
        return toolError(`No note has the ID ${id}, so nothing was deleted. Use list_notes to find the right ID.`);
      }

      // Only when a note was really removed. If the store failed mid-delete we can't
      // tell, and the next resources/list shows the truth either way.
      onNotesChanged();
      return {
        content: [{ type: "text", text: `Deleted note ${deleted.id}: "${deleted.title}".` }],
        structuredContent: { deletedId: deleted.id, title: deleted.title },
      };
    },
  );
}
