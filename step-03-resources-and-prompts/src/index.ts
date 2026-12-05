import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server.js";

const MCP_PATH = "/mcp";

// Created once, when the Worker starts. This is safe because the handler holds no
// request data: it only remembers the factory, which it calls fresh for each request.
//
// When a tool creates or deletes a note, the server calls handler.notify, which sends
// notifications/resources/list_changed to every subscriptions/listen stream open on this
// handler. The handler keeps those streams in this copy of the Worker's memory, so a
// client listening on another copy isn't told; it still sees the change the next time it
// lists resources. Referring to handler inside the factory is fine: the factory only
// runs per request, long after this line has finished.
const handler = createMcpHandler(() => createServer(() => handler.notify.resourcesChanged()), {
  route: MCP_PATH,
});

// Export an object with fetch, not the handler itself: Wrangler treats a function
// default export as a WorkerEntrypoint class.
export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);

    // The handler only answers its own route; checking it here makes the routing
    // visible and lets every other path return a helpful hint instead.
    if (pathname === MCP_PATH) {
      return handler(request, env, ctx);
    }

    return new Response(`This is an MCP server. Connect your MCP client to ${MCP_PATH}.\n`, {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  },
} satisfies ExportedHandler<Env>;
