import { exports } from "cloudflare:workers";
import { expect } from "vitest";

const PROTOCOL_VERSION = "2026-07-28";

export interface ToolResult {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
}

// Sends one JSON-RPC request to the Worker's /mcp endpoint, the way a client would.
// Since 2026-07-28 there is no handshake: every request carries its own protocol
// version and client details in _meta.
export async function rpc(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const response = await exports.default.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        // Real clients always send Host; the handler refuses requests without one.
        host: "localhost",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": PROTOCOL_VERSION,
        "mcp-method": method,
        ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
            "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "0.0.0" },
          },
        },
      }),
    }),
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("application/json");
  return (await response.json()) as Record<string, unknown>;
}

export async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const body = await rpc("tools/call", { name, arguments: args });
  return body.result as ToolResult;
}
