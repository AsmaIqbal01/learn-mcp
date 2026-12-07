import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";

const PROTOCOL_VERSION = "2026-07-28";

export interface ToolResult {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
}

// The tests share one local KV namespace, so each test file empties it before every
// test: each test then starts from no notes and can't depend on another.
export async function resetNotes(): Promise<void> {
  const { keys } = await env.NOTES.list();
  await Promise.all(keys.map((key) => env.NOTES.delete(key.name)));
}

// The access token rpc() and callTool() send, like a connected client. Each test file
// signs a user in (test/auth.ts) and calls useToken() before its tests run.
let currentToken: string | undefined;

export function useToken(token: string | undefined): void {
  currentToken = token;
}

// Builds one JSON-RPC request to /mcp, the way a client would. Since 2026-07-28 there is
// no handshake: every request carries its own protocol version and client details in _meta.
export function mcpRequest(
  method: string,
  params: Record<string, unknown>,
  token: string | undefined = currentToken,
): Request {
  return new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      // Real clients always send Host; the handler refuses requests without one.
      host: "localhost",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": method,
      // Mcp-Name mirrors what the request acts on: the tool or prompt name, or the
      // resource URI for resources/read. The server rejects a request where they differ.
      ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
      ...(typeof params.uri === "string" ? { "mcp-name": params.uri } : {}),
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
  });
}

// Sends one request to the Worker itself and returns the JSON-RPC response.
export async function rpc(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return rpcVia((request) => exports.default.fetch(request), method, params);
}

// The same, sent to any fetch-shaped handler, for tests that build their own handler
// (for example with a spy in place of the real notifier).
export async function rpcVia(
  fetcher: (request: Request) => Promise<Response>,
  method: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const response = await fetcher(mcpRequest(method, params));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("application/json");
  return (await response.json()) as Record<string, unknown>;
}

export async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const body = await rpc("tools/call", { name, arguments: args });
  return body.result as ToolResult;
}
