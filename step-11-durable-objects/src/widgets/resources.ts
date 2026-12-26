import type { McpServer } from "@modelcontextprotocol/server";
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import { WIDGETS } from "./catalog.js";

// Serves each widget as a ui:// resource with the MCP Apps MIME type
// (text/html;profile=mcp-app), which tells Claude and ChatGPT to show it as an interactive
// frame rather than as text. Both read the same standard fields, so nothing here is
// specific to one client.
//
// No _meta.ui.csp: the widgets load nothing from other sites, so the host's default
// (block everything external) is exactly right.
export function registerWidgetResources(server: McpServer): void {
  for (const widget of Object.values(WIDGETS)) {
    registerAppResource(server, widget.name, widget.uri, { description: widget.description }, async () => ({
      contents: [{ uri: widget.uri, mimeType: RESOURCE_MIME_TYPE, text: widget.html }],
    }));
  }
}
