import { McpServer } from "@modelcontextprotocol/server";
import { registerGetTime } from "./tools/get-time.js";
import { registerGreet } from "./tools/greet.js";

// The factory the handler calls on every request. It builds a brand-new McpServer,
// registers the tools and returns it. The server answers that one request and is
// then thrown away, so nothing about one request can leak into another.
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  registerGreet(server);
  registerGetTime(server);

  return server;
}
