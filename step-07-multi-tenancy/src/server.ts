import { McpServer } from "@modelcontextprotocol/server";
import type { TenantContext } from "./tenant/context.js";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question.js";
import { registerCompareDesigns } from "./tools/compare-designs.js";
import { registerCreateOrder } from "./tools/create-order.js";
import { registerDescribeSchema } from "./tools/describe-schema.js";
import { registerGetSalesSummary } from "./tools/get-sales-summary.js";
import { registerListCompanyMembers } from "./tools/list-company-members.js";
import { registerListOrders } from "./tools/list-orders.js";

// The factory the handler calls on every request. It builds a brand-new McpServer for
// one caller, registers the tools and returns it. The server answers that one request and
// is then thrown away, so nothing about one request (or one caller) can leak into another.
// The sales data lives in Neon Postgres; sign-in data stays in D1.
//
// caller is the tenant context from the token check (src/tenant/context.ts). Every tool
// gets it from here, never from its own arguments, so each one can only reach the
// caller's own company's data.
export function createServer(caller: TenantContext): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-07",
    version: "0.5.0",
  });

  // Read-only sales tools (step 5). None accepts SQL or a company: each runs fixed,
  // parameterized queries for the caller's company.
  registerDescribeSchema(server, caller);
  registerAnswerBusinessQuestion(server, caller);
  registerCompareDesigns(server, caller);

  // Production read tools (step 6): orders one page at a time, and grouped totals, both
  // small enough for the model's context.
  registerListOrders(server, caller);
  registerGetSalesSummary(server, caller);

  // The first tool that writes (step 6): one order and its items, in one transaction.
  registerCreateOrder(server, caller);

  // Company administration (step 4).
  registerListCompanyMembers(server, caller);

  return server;
}
