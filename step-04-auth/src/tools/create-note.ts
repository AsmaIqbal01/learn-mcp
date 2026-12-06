import type { McpServer } from "@modelcontextprotocol/server";
import { Note, NewNote } from "../notes/schema.js";
import { createNote, type Owner } from "../notes/store.js";
import type { OnNotesChanged } from "../server.js";
import { storeFailure } from "./tool-error.js";

// owner is the caller, from the verified token: the note is saved under their own key prefix.
export function registerCreateNote(server: McpServer, owner: Owner, onNotesChanged: OnNotesChanged): void {
  server.registerTool(
    "create_note",
    {
      title: "Save an account note",
      description:
        "Save a new account note, such as a call summary or a follow-up to remember " +
        '(for example "Called Ali at Karachi Foods, wants a price list on Friday"). ' +
        "Use this when the user asks to save, write down or remember something. " +
        "It always creates a new note and never changes an existing one. Returns the new note's ID.",
      inputSchema: NewNote,
      outputSchema: Note,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false, // adds a note, never overwrites one
        idempotentHint: false, // calling it twice saves two notes
        openWorldHint: false,
      },
    },
    async (input) => {
      let note;
      try {
        note = await createNote(owner, input);
      } catch (error) {
        return storeFailure(
          "create_note",
          error,
          "The note could not be saved just now, so nothing was saved. Try create_note again in a moment.",
        );
      }
      // Only after the note is saved: a failed save changed nothing worth announcing.
      onNotesChanged();
      return {
        // Return the new ID, so the model can refer to the note in its next call.
        content: [{ type: "text", text: `Saved note ${note.id}: "${note.title}".` }],
        structuredContent: note,
      };
    },
  );
}
