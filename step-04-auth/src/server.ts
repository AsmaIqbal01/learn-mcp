import { McpServer } from "@modelcontextprotocol/server";
import type { Identity } from "./auth/identity.js";
import { registerSummarizeNotes } from "./prompts/summarize-notes.js";
import { registerNoteResources } from "./resources/notes.js";
import { registerCreateNote } from "./tools/create-note.js";
import { registerDeleteNote } from "./tools/delete-note.js";
import { registerGetNote } from "./tools/get-note.js";
import { registerListCompanyMembers } from "./tools/list-company-members.js";
import { registerListNotes } from "./tools/list-notes.js";

// Called after a note is created or deleted, so the handler can tell listening clients
// that the list of note resources has changed. A plain callback keeps the tools free of
// handler details, and lets the tests pass a spy.
export type OnNotesChanged = () => void;

// The factory the handler calls on every request. It builds a brand-new McpServer for
// one caller, registers the tools, resources and prompt and returns it. The server
// answers that one request and is then thrown away, so nothing about one request (or one
// caller) can leak into another. The notes themselves live in Workers KV.
//
// caller is the verified identity from the token check (src/auth/protect.ts). Every tool,
// resource and prompt below gets it from here, never from its own arguments, so each one
// can only reach the caller's own notes in the caller's own company.
export function createServer(caller: Identity, onNotesChanged: OnNotesChanged): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "0.4.0",
  });

  // Tools: the model decides when to call them. One tool per action, with reads and
  // writes kept apart, so each has its own schema and annotations.
  registerListNotes(server, caller);
  registerGetNote(server, caller);
  registerCreateNote(server, caller, onNotesChanged);
  registerDeleteNote(server, caller, onNotesChanged);
  registerListCompanyMembers(server, caller);

  // Resources: the host app or the user decides when to attach them.
  registerNoteResources(server, caller);

  // Prompts: the user picks them, often from a slash menu.
  registerSummarizeNotes(server, caller);

  return server;
}
