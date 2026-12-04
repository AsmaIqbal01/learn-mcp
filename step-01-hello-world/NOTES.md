https://learn-mcp-step-01.asma-mcp.workers.dev/mcp

# Step 01 notes: Hello World MCP server

A minimal remote MCP server on Cloudflare Workers with two tools, `greet` and `get_time`, served over Streamable HTTP at `/mcp` with Cloudflare's stateless `createMcpHandler` and MCP SDK v2. No auth yet.

## How it is built

- `src/index.ts` creates the handler **once**, at module level. It holds no request data, only the factory.
- `src/server.ts` is the factory. It builds a **new** `McpServer` and registers the tools for every request, so nothing about one request is kept for the next.
- `src/tools/` has one file per tool, each with a Zod input and output schema, annotations and a short text summary plus structured content.

## Run it locally

```bash
npm install
npm run dev          # serves http://localhost:8787/mcp
```

Inspect it with the MCP Inspector in a second terminal:

```bash
npx @modelcontextprotocol/inspector@2.17.0
```

Choose **Streamable HTTP**, enter `http://localhost:8787/mcp`, click **Connect**, then **Tools → List Tools** and run each tool.

## Test it

```bash
npm run typecheck    # wrangler types, then tsc on the code and the tests
npm test             # Vitest in the Workers runtime: 20 concurrent greet calls, each gets its own name
```

## Deploy it

```bash
npx wrangler login   # once, with the bootcamp-only Cloudflare account
npm run deploy       # wrangler deploy, Worker learn-mcp-step-01
```

The live URL is on the first line of this file. Add it, ending in `/mcp`, as a custom connector in Claude and as a custom MCP server in ChatGPT.

## Reflection

Learned: I learned how to use Cloudflare Workers to put my MCP server on the internet.
Hard: Not much, but connecting the server to Claude and ChatGPT took some figuring out.
Next on my own: This step deployed one simple server; next I will build and deploy a server with multiple tools on my own.
