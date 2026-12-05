https://learn-mcp-step-02.asma-mcp.workers.dev/mcp

# Step 02 notes: Designing good tools

The step 1 server, rebuilt as an account notes toolset for Stockroom's sales reps. The notes are stored in Workers KV, and the server is still stateless and has no auth yet, so use made-up notes only.

## The tools

| Tool | What it does | Annotations |
| --- | --- | --- |
| `list_notes` | Note summaries, newest first, 10 at a time (up to 50), with a cursor for the next page | read-only |
| `get_note` | One note in full, by its ID | read-only |
| `create_note` | Saves a new note (title, body, optional customer, kind) and returns its ID | write |
| `delete_note` | Permanently deletes one note by its ID | destructive |

`TOOL-DESIGN-COMPARISON.md` compares `create_note` with a deliberately bad version, `src/tools/bad-example/save.ts`, which is not registered on the server.

## How it is built

- `src/index.ts` creates the handler once, at module level, and `src/server.ts` builds a new `McpServer` with the four tools for every request.
- `src/notes/schema.ts` holds the Zod schemas the tools share. Inputs are strict, so unknown fields are rejected.
- `src/notes/store.ts` is the only file that reads and writes KV. Note IDs start with a countdown timestamp, so KV lists the newest notes first.
- Tools return a short text summary plus structured content, and errors are returned as `isError` results with a next step. Store failures are logged to Workers logs, not shown to the model.

## Run it locally

```bash
npm install
npm run dev          # serves http://localhost:8787/mcp, with a local copy of KV
```

Inspect it in a second terminal with `npx @modelcontextprotocol/inspector@2.17.0`: choose **Streamable HTTP**, enter `http://localhost:8787/mcp`, then **Connect** and **Tools → List Tools**.

## Test it

```bash
npm run typecheck    # wrangler types, then tsc on the code and the tests
npm test             # 11 tests in the Workers runtime, using a local KV namespace
```

## Deploy it

The notes live in the KV namespace `learn-mcp-step-02-notes`, bound as `NOTES` in `wrangler.jsonc`. It was created once with:

```bash
npx wrangler kv namespace create learn-mcp-step-02-notes
```

Then deploy:

```bash
npm run deploy       # Worker learn-mcp-step-02, with env.NOTES bound to that namespace
```

The live URL is on the first line of this file. Add it, ending in `/mcp`, as a custom connector in Claude and as a custom MCP server in ChatGPT.

## Practice questions

Practice:

## Reflection

Learned: How to design tools so Claude and ChatGPT pick the right one, and that the model only sees a tool's name, description and schema, never my code.
Hard: In Claude my note looked saved, but the tool never ran: Claude's own memory was on, so "remember" went into its memory instead of my create_note tool. I only found out by checking the server.
Next on my own: Never trust "saved" from the model; always check the real data myself.
