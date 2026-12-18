**Live server:** https://learn-mcp-step-09.asma-mcp.workers.dev/mcp

**Deployed version:** `f1171cce` (redeploy with the chart amount labels and the customer name
match in `start_order`; the first deploy was `95de0dd5`). `curl` on `/mcp` without signing in
returns `401`, with this server's own URL in the `WWW-Authenticate` header.

## Testing

Tested on the live server as company A (shared tier), each prompt in a new chat. The
screenshots are in this folder.

| Prompt | Client | What rendered | Screenshot |
| --- | --- | --- | --- |
| Show me our orders from November 2026. | Claude | `list_orders`: orders table, page 1, 11 orders, 552.77 in total | `claude.png` |
| Show me today's orders. | Claude | `list_orders`: orders table with SO-0125, made earlier with the order form | `claude-companyA-order.png` |
| How have our sales gone month by month? | Claude | `get_sales_summary`: vertical bars, exact amount above each month, 125 orders, 7250.82 in total | `claude-chart-monthly.png` |
| Put in an order for Bluebell Pharmacy: 3 Dish Soap 1L and 2 Green Tea 100g. | Claude | `start_order`: order form filled in with stock@bluebellpharmacy.example ("Bluebell Pharmacy, Harrogate" under it), 3 Dish Soap 1L and 2 Green Tea 100g | `claude-form.png` |
| Show me my recent orders. | ChatGPT | `list_orders`: orders table, page 1, 10 orders, with Next page | `chatgpt.png` |
| How have our sales gone month by month? | ChatGPT | `get_sales_summary`: the same vertical bars with amounts, 125 orders, 7250.82 in total | `chatgpt-chart.png` |
| Put in an order for Bluebell Pharmacy: 3 Dish Soap 1L and 2 Green Tea 100g. | ChatGPT | `start_order`: the same filled-in form as in Claude | `chatgpt-form.png` |

Before the fix in version `f1171cce`, the order prompt left the customer empty
(`claude-form1.png`), and the month bars had no amounts.

## Widget choice test prompts (round 6)

Try each prompt in a **new chat**, so an earlier answer doesn't steer the model. Mark each
client cell with ✅ (right tool and widget), ❌ (wrong tool or no widget) or ⚠️ (right
tool, but something looked off), and write what happened under **Findings**.

Prompts 9 and 10 are controls: no widget fits, so the model should answer in text. For
prompt 8, the model must open the form with `start_order` and **not** call
`create_order` itself.

| # | Prompt | Expected tool | Expected widget | Claude web | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Show me our orders from last week. | `list_orders` | Orders table | Not tested | Not tested | Not tested |
| 2 | Find the orders from Bluebell Pharmacy. | `list_orders` (customer filter) | Orders table | Not tested | Not tested | Not tested |
| 3 | Which orders included Dish Soap 1L? | `list_orders` (product filter) | Orders table | Not tested | Not tested | Not tested |
| 4 | How have our sales gone month by month? | `get_sales_summary`, by month | Chart, vertical bars | ✅ `get_sales_summary`, vertical bars with amounts (`claude-chart-monthly.png`) | Not tested | ✅ vertical bars with amounts (`chatgpt-chart.png`) |
| 5 | Which products sell best? | `get_sales_summary`, by product | Chart, horizontal bars | Not tested | Not tested | Not tested |
| 6 | Who are our five biggest customers? | `get_sales_summary`, by customer, limit 5 | Chart, horizontal bars | Not tested | Not tested | Not tested |
| 7 | I want to place an order. | `start_order` (empty draft) | Order form | ✅ `start_order`, empty form, on `95de0dd5` (`claude-form-empty.png`) | Not tested | Not tested |
| 8 | Put in an order for Bluebell Pharmacy: 3 Dish Soap 1L and 2 Green Tea 100g. | `start_order`, prefilled (not `create_order`) | Order form, filled in | ✅ `start_order`, filled in with Bluebell's email, on `f1171cce` (`claude-form.png`). ⚠️ on `95de0dd5`: customer empty (`claude-form1.png`) | Not tested | ✅ form filled in with Bluebell's email (`chatgpt-form.png`) |
| 9 | What's our average order value? | `answer_business_question` | None (text) | Not tested | Not tested | Not tested |
| 10 | Which customers haven't ordered lately? | `answer_business_question` (lapsed customers) | None (text) | Not tested | Not tested | Not tested |

## Cross-client test checklist (round 7)

Run each check in Claude web, Claude Desktop and ChatGPT, and tick the box for each client.

**Connect**

- Claude web: Customize → Connectors → + Add → Add custom connector → the live URL at the
  top of this file → Continue → Add, then Connect and sign in. The Free plan allows one
  custom connector, so remove the previous step's first.
- Claude Desktop: the connector added on the web appears here too.
- ChatGPT (web): Plugins (formerly developer mode) → + → Add custom MCP server → the same
  URL, with OAuth → Create as a plugin. Install it, sign in, then pick it with `@` in a chat.
  After a redeploy, refresh the app from its details page.
- Claude Desktop caches widgets: after any redeploy, fully quit it (File → Exit, or
  Alt+F4) before testing again.

| Check | Claude web | Claude Desktop | ChatGPT |
| --- | --- | --- | --- |
| **Rendering** | | | |
| The table appears for prompts 1 to 3 (not just text) | Not tested | Not tested | Not tested |
| The chart appears for prompts 4 to 6: vertical bars for months, horizontal for products and customers | Prompt 4 ✅ vertical bars; prompts 5 and 6 not tested | Not tested | Prompt 4 ✅ vertical bars; prompts 5 and 6 not tested |
| The form appears for prompts 7 and 8, filled in for prompt 8 | ✅ prompt 7 (empty form) and prompt 8 (filled in) | Not tested | Prompt 8 ✅ filled in; prompt 7 not tested |
| Prompts 9 and 10 answer in text, with no widget | Not tested | Not tested | Not tested |
| **Theming** | | | |
| In light and dark mode, text stays readable and the background transparent (no white box in dark mode) | Light mode ✅ readable; dark mode not tested | Not tested | Light mode ✅ readable; dark mode not tested |
| **Tool callbacks** (the widget calling the server itself) | | | |
| Table: Next page loads page 2; Back returns to page 1 without loading again | Not tested | Not tested | Not tested |
| Table: after paging, "what's the second order on this page?" refers to the page shown | Not tested | Not tested | Not tested |
| Form: Create order shows a receipt with the new order number | Not tested | Not tested | Not tested |
| Form: afterwards, "did that order go through?" knows about it and doesn't create it again | Not tested | Not tested | Not tested |
| Form: double-clicking Create order makes only one order (check "show me today's orders") | Not tested | Not tested | Not tested |
| **Error states** | | | |
| "Show orders from 2027 to 2026": the tool's error message shows, not a blank widget | Not tested | Not tested | Not tested |
| "Show orders from Nobody Ltd": the table says "No orders match" | Not tested | Not tested | Not tested |
| Form, an email that isn't a customer: shows "No customer with the email …", nothing saved | Not tested | Not tested | Not tested |
| Form, Create order with no customer chosen: lists what's missing | Not tested | Not tested | Not tested |
| **Tenant isolation** | | | |
| Signed in as company B (dedicated tier): the form lists only B's customers and products, and the table and chart show only B's orders | Not tested | Not tested | Not tested |

**Automated checks (not a client test):** CI run 49623851652, on commit `f4f1d64`: typecheck
passed; Worker tests 27 of 27 files, 337 of 337 tests, including both cross-tenant suites;
Node script tests 11 of 11 files, 72 of 72 tests; retrieval question set PASS (found 8,
abstained 2).

Screenshots go in this folder: `claude.png` and `chatgpt.png`, each showing a React widget
(table, chart or form) rendering in the chat, plus any others you want to keep. Crop out
emails and other chats.

### Findings

**Finding 1: customer name lookup**

Users talk about customers by name, not by email. On 95de0dd5, start_order did not search customers at all, so the Customer field stayed empty with no error. In f1171cce, it also searches by name, but only within the signed-in company's own customers.

**Finding 2: chart amounts**

The monthly chart showed bars without exact values, so users could not read the amounts. I added the amount above each bar, so the chart is readable without a follow-up question.

**Finding 3: same widgets in two clients**

The same React widgets (table, chart, form) show the same way in Claude and ChatGPT. This is because I used only the standard MCP Apps API, not anything specific to one client.

## How to run

Run every command from this folder.

**Local commands** (your own machine; the tests need Docker):

1. `npm install`: installs the pinned dependencies from `package.json`.
2. `npm run db:test:up`: starts the test Postgres (`pgvector/pgvector:pg18`) in Docker as `learn-mcp-step-09-pg`, on port 54329.
3. `npm test`: builds the widgets, then runs the Worker tests (`vitest run`) and the Node script tests (`vitest.node.config.ts`).
4. `npm run typecheck`: builds the widgets, generates the Worker types (`cf workers types`), then type-checks the server, the tests and the widgets.
5. `npm run eval:retrieval`: runs the retrieval question set with the test embedder: how well `search_sales_policy` finds the rule that answers a question, and abstains when no rule does.
6. `npm run db:migrate:local`: applies the sign-in database (D1) migrations in `migrations/` to the local copy.
7. `npm run dev`: builds the widgets, then starts the Worker locally with `cf dev`, using `.env.dev`. It reaches the `step-09-dev` Neon branch and Workers AI, so a tool that saves (such as `create_order`) writes to that branch.
8. `npm run db:test:down`: removes the test Postgres container.

**Live commands (only run with approval)**

- `npm run neon:migrate:dev`: applies the numbered SQL files in `db/migrations/` to the `step-09-dev` branch (`.env.dev`), in order, and records which ones ran.
  ⚠️ Changes the schema of a Neon branch in the cloud (the dev branch, not the live one).
- `npm run db:migrate:remote`: applies the D1 migrations in `migrations/` to the deployed sign-in database.
  ⚠️ Changes the live sign-in database that every user signs in through.
- `npm run neon:migrate:all:step`: applies the same numbered migrations to every tenant database in `.env.step-09`: the shared one, then each dedicated one.
  ⚠️ Changes the schema of the live shared and dedicated Neon databases.
- `npm run neon:seed:step -- <orgId>`: copies the demo company's sales data into one real company. Add `HYPERDRIVE_ENTERPRISE` to seed a dedicated company there.
  ⚠️ Writes rows to the live database, and it doesn't check that the company exists, so check the ID first.
- `npm run neon:tenant:step -- <orgId> dedicated HYPERDRIVE_ENTERPRISE`: registers a company in the tenants registry, or moves it to another tier, after checking it exists in the deployed sign-in database.
  ⚠️ Changes which database the live server uses for that company. Seed it there first.
- `npm run deploy`: builds the widgets, then deploys `learn-mcp-step-09` with `cf deploy`.
  ⚠️ Replaces the live server, with a public URL.

## Reflection

I built React widgets (table, chart and order form) that appear inside Claude and ChatGPT. I learned to test with the words real users type, such as customer names, and not only with emails, because the tool failed silently and did not crash. Not everything is tested yet: dark mode, error states and Company B need a live check, and my laptop's memory limit meant I relied on CI for the automated tests.

Next, I want to learn how to write automated tests for widgets, so I can check them without taking screenshots by hand.
