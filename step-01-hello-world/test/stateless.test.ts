import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// localhost is one of the hostnames the handler accepts by default.
const MCP_URL = "http://localhost/mcp";
const PROTOCOL_VERSION = "2026-07-28";

// Since 2026-07-28 there is no handshake: every request carries its own protocol
// version and client details in _meta, so each one can be answered on its own.
function toolCall(id: number, toolName: string, args: Record<string, unknown>): Request {
  return new Request(MCP_URL, {
    method: "POST",
    headers: {
      // Real clients always send Host. The handler checks it against its allowed
      // hostnames (a guard against DNS rebinding) and refuses requests without one.
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": "tools/call",
      "mcp-name": toolName,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: toolName,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "0.0.0" },
        },
      },
    }),
  });
}

interface GreetResponse {
  id: number;
  result: {
    content: { type: string; text: string }[];
    structuredContent: { greeting: string; name: string };
  };
}

// The handler may answer with plain JSON or with a short event stream, so read either.
async function readJsonRpc(response: Response): Promise<GreetResponse> {
  const body = await response.text();
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    const dataLine = body.split("\n").find((line) => line.startsWith("data: "));
    if (!dataLine) throw new Error(`No data line in event stream: ${body}`);
    return JSON.parse(dataLine.slice("data: ".length)) as GreetResponse;
  }
  return JSON.parse(body) as GreetResponse;
}

describe("stateless server", () => {
  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Customer ${i + 1}`);

    // Send all 20 at once, so any state shared between requests would show up here.
    const responses = await Promise.all(
      names.map((name, i) => exports.default.fetch(toolCall(i + 1, "greet", { name }))),
    );

    const bodies = await Promise.all(responses.map(readJsonRpc));

    bodies.forEach((body, i) => {
      const name = names[i];
      expect(responses[i]?.status).toBe(200);
      expect(body.id).toBe(i + 1); // the reply belongs to the request we sent
      expect(body.result.structuredContent.name).toBe(name);
      expect(body.result.structuredContent.greeting).toBe(`Hello, ${name}! Welcome to Stockroom.`);
      expect(body.result.content[0]?.text).toBe(`Hello, ${name}! Welcome to Stockroom.`);
    });

    // Every greeting is different: no reply carries another request's name.
    const greetings = new Set(bodies.map((body) => body.result.structuredContent.greeting));
    expect(greetings.size).toBe(names.length);
  });
});
