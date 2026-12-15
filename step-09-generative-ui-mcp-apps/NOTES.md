**Live server:** https://learn-mcp-step-09.asma-mcp.workers.dev/mcp

**Deployed version:** `95de0dd5` (first deploy of `learn-mcp-step-09`). `curl` on `/mcp` without
signing in returns `401`, with this server's own URL in the `WWW-Authenticate` header.

## Widget choice test prompts (round 6)

Try each prompt in a **new chat**, so an earlier answer doesn't steer the model. Mark each
client cell with ✅ (right tool and widget), ❌ (wrong tool or no widget) or ⚠️ (right
tool, but something looked off), and write what happened under **Findings**.

Prompts 9 and 10 are controls: no widget fits, so the model should answer in text. For
prompt 8, the model must open the form with `start_order` and **not** call
`create_order` itself.

| # | Prompt | Expected tool | Expected widget | Claude web | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Show me our orders from last week. | `list_orders` | Orders table | | | |
| 2 | Find the orders from Bluebell Pharmacy. | `list_orders` (customer filter) | Orders table | | | |
| 3 | Which orders included Dish Soap 1L? | `list_orders` (product filter) | Orders table | | | |
| 4 | How have our sales gone month by month? | `get_sales_summary`, by month | Chart, vertical bars | | | |
| 5 | Which products sell best? | `get_sales_summary`, by product | Chart, horizontal bars | | | |
| 6 | Who are our five biggest customers? | `get_sales_summary`, by customer, limit 5 | Chart, horizontal bars | | | |
| 7 | I want to place an order. | `start_order` (empty draft) | Order form | | | |
| 8 | Put in an order for Bluebell Pharmacy: 3 Dish Soap 1L and 2 Green Tea 100g. | `start_order`, prefilled (not `create_order`) | Order form, filled in | | | |
| 9 | What's our average order value? | `answer_business_question` | None (text) | | | |
| 10 | Which customers haven't ordered lately? | `answer_business_question` (lapsed customers) | None (text) | | | |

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
| The table appears for prompts 1 to 3 (not just text) | [ ] | [ ] | [ ] |
| The chart appears for prompts 4 to 6: vertical bars for months, horizontal for products and customers | [ ] | [ ] | [ ] |
| The form appears for prompts 7 and 8, filled in for prompt 8 | [ ] | [ ] | [ ] |
| Prompts 9 and 10 answer in text, with no widget | [ ] | [ ] | [ ] |
| **Theming** | | | |
| In light and dark mode, text stays readable and the background transparent (no white box in dark mode) | [ ] | [ ] | [ ] |
| **Tool callbacks** (the widget calling the server itself) | | | |
| Table: Next page loads page 2; Back returns to page 1 without loading again | [ ] | [ ] | [ ] |
| Table: after paging, "what's the second order on this page?" refers to the page shown | [ ] | [ ] | [ ] |
| Form: Create order shows a receipt with the new order number | [ ] | [ ] | [ ] |
| Form: afterwards, "did that order go through?" knows about it and doesn't create it again | [ ] | [ ] | [ ] |
| Form: double-clicking Create order makes only one order (check "show me today's orders") | [ ] | [ ] | [ ] |
| **Error states** | | | |
| "Show orders from 2027 to 2026": the tool's error message shows, not a blank widget | [ ] | [ ] | [ ] |
| "Show orders from Nobody Ltd": the table says "No orders match" | [ ] | [ ] | [ ] |
| Form, an email that isn't a customer: shows "No customer with the email …", nothing saved | [ ] | [ ] | [ ] |
| Form, Create order with no customer chosen: lists what's missing | [ ] | [ ] | [ ] |
| **Tenant isolation** | | | |
| Signed in as company B (dedicated tier): the form lists only B's customers and products, and the table and chart show only B's orders | [ ] | [ ] | [ ] |

Screenshots go in this folder: `claude.png` and `chatgpt.png`, each showing a React widget
(table, chart or form) rendering in the chat, plus any others you want to keep. Crop out
emails and other chats.

### Findings

- (Write what differed between clients, any prompt the model got wrong, and what you
  changed in a description because of it.)
