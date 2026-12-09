Live MCP URL: https://learn-mcp-step-06.asma-mcp.workers.dev/mcp

## Which check catches which bug
- **Data matrix:** acting as company A, it tries to read, find, write, change and delete company B's rows, and every attempt must fail. It caught bug 1 (a policy with WITH CHECK (true) let A write a row for B) and bug 2 (a query that never set the company, so A saw none of its own data).
- **Query check:** it runs every read tool twice, with row-level security on and off, and the answers must match. It caught bug 3: a tool query without its org_id filter. With RLS on the mistake was hidden; with RLS off, B's customer "Zebra Lapsed Lane" showed up in A's answer.
- We need both: the matrix tests the policies, the query check tests our own queries.

## Why Hyperdrive caching is off
Our tools read data right after writing it. With caching on, list_orders could return the old list after create_order, and the user would think the order was never made. Caching fits data that rarely changes, like a product catalogue, not orders.

## A role that skips row-level security
neondb_owner on Neon has BYPASSRLS, so the policies don't bind it. It is used only for migrations and seeding, and never reaches the Worker. The Worker connects through Hyperdrive as stockroom_app, which has no BYPASSRLS, cannot create tables or TRUNCATE, and sees only the company set for its transaction.

## Screenshots
- claude.png, chatgpt.png: paging through orders with list_orders
- claude-next-page.png, chatgpt-next-page.png: the next page of orders, using nextCursor
- claude-create-order.png, chatgpt-create-order.png: creating an order with create_order

## Reflection
**What I learned:** A WHERE clause protects one query, but row-level security protects every query, and a test only proves something if I have seen it fail.
**What was hard, and how I got past it:** I pasted a database password into a chat by mistake; I reset it in Neon straight away and set secrets by piping them from files instead of pasting.
**What I will learn next, on my own:** How Postgres policies work for roles inside one company, such as admin and viewer.
