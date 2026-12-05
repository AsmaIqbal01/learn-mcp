import { McpServer } from "@modelcontextprotocol/server";
import { registerSummarizeNotes } from "./prompts/summarize-notes.js";
import { registerNoteResources } from "./resources/notes.js";
import { registerCreateNote } from "./tools/create-note.js";
import { registerDeleteNote } from "./tools/delete-note.js";
import { registerGetNote } from "./tools/get-note.js";
import { registerListNotes } from "./tools/list-notes.js";

// Called after a note is created or deleted, so the handler can tell listening clients
// that the list of note resources has changed. A plain callback keeps the tools free of
// handler details, and lets the tests pass a spy.
export type OnNotesChanged = () => void;

// The factory the handler calls on every request. It builds a brand-new McpServer,
// registers the tools, resources and prompt and returns it. The server answers that one request
// and is then thrown away, so nothing about one request can leak into another. The notes
// themselves live in Workers KV, which every copy of the Worker can read.
export function createServer(onNotesChanged: OnNotesChanged): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-03",
    version: "0.3.0",
  });

  // Tools: the model decides when to call them. One tool per action, with reads and
  // writes kept apart, so each has its own schema and annotations.
  registerListNotes(server);
  registerGetNote(server);
  registerCreateNote(server, onNotesChanged);
  registerDeleteNote(server, onNotesChanged);

  // Resources: the host app or the user decides when to attach them.
  registerNoteResources(server);

  // Prompts: the user picks them, often from a slash menu.
  registerSummarizeNotes(server);

  return server;
}
