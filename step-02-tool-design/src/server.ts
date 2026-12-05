import { McpServer } from "@modelcontextprotocol/server";
import { registerCreateNote } from "./tools/create-note.js";
import { registerDeleteNote } from "./tools/delete-note.js";
import { registerGetNote } from "./tools/get-note.js";
import { registerListNotes } from "./tools/list-notes.js";

// The factory the handler calls on every request. It builds a brand-new McpServer,
// registers the tools and returns it. The server answers that one request and is
// then thrown away, so nothing about one request can leak into another. The notes
// themselves live in Workers KV, which every copy of the Worker can read.
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-02",
    version: "0.2.0",
  });

  // One tool per action, with reads and writes kept apart, so each has its own
  // schema and annotations.
  registerListNotes(server);
  registerGetNote(server);
  registerCreateNote(server);
  registerDeleteNote(server);

  return server;
}
