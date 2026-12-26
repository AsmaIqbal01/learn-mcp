import { McpServer } from "@modelcontextprotocol/server";
import type { TenantContext } from "./tenant/context.js";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question.js";
import { registerCompareDesigns } from "./tools/compare-designs.js";
import { registerCreateOrder } from "./tools/create-order.js";
import { registerDescribeSchema } from "./tools/describe-schema.js";
import { registerGetCompanySettings } from "./tools/get-company-settings.js";
import { registerGetSalesSummary } from "./tools/get-sales-summary.js";
import { registerInviteMember } from "./tools/invite-member.js";
import { registerListCompanyMembers } from "./tools/list-company-members.js";
import { registerListMyCompanies } from "./tools/list-my-companies.js";
import { registerListOrders } from "./tools/list-orders.js";
import { registerRemoveMember } from "./tools/remove-member.js";
import { registerUpdateCompanySettings } from "./tools/update-company-settings.js";
import { registerUpdateCompanyPlaybook } from "./tools/update-company-playbook.js";
import { registerAddPolicyDocument } from "./tools/add-policy-document.js";
import { registerFindProducts } from "./tools/find-products.js";
import { registerSearchSalesPolicy } from "./tools/search-sales-policy.js";
import { registerStartOrder } from "./tools/start-order.js";
import { registerAddToDraft } from "./tools/add-to-draft.js";
import { registerViewDraft } from "./tools/view-draft.js";
import { registerClearDraft } from "./tools/clear-draft.js";
import { registerSubmitDraft } from "./tools/submit-draft.js";
import { registerWidgetResources } from "./widgets/resources.js";
import { attachSkills } from "./skills/source.js";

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
    name: "learn-mcp-step-11",
    version: "0.6.0",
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
  // The order form (step 9): opens a widget that calls create_order when the user presses
  // Create order. It reads only; the user's press is the confirmation.
  registerStartOrder(server, caller);
  // The draft order (step 11): built up over several messages in the user's own Durable
  // Object (src/state/user-state.ts), then saved in Neon by submit_draft.
  registerAddToDraft(server, caller);
  registerViewDraft(server, caller);
  registerClearDraft(server, caller);
  registerSubmitDraft(server, caller);

  // The caller's companies (step 7). Lists them and says how to switch (reconnect); no
  // tool changes the company a token speaks for.
  registerListMyCompanies(server, caller);

  // Company settings (step 7): any member reads them, only an admin changes them.
  registerGetCompanySettings(server, caller);
  registerUpdateCompanySettings(server, caller);
  // The company playbook (step 10): only an admin changes it, and it reaches the company's
  // users as the company-playbook skill.
  registerUpdateCompanyPlaybook(server, caller);

  // Company administration: list (step 4), invite and remove (step 7), admins only.
  registerListCompanyMembers(server, caller);
  registerInviteMember(server, caller);
  registerRemoveMember(server, caller);

  // Search by meaning (step 8): the company's own sales policies, cited by document and
  // line or abstaining, and its products by what they are for. Both read-only, and both
  // run inside the caller's company only (src/retrieval/search.ts).
  registerSearchSalesPolicy(server, caller);
  registerFindProducts(server, caller);
  // Admins add or replace a policy document; its rules are split, embedded and stored in
  // one transaction.
  registerAddPolicyDocument(server, caller);

  // Widgets (step 9): React apps served as ui:// resources, which Claude and ChatGPT show
  // inside the chat. The same files for every company; their data comes from tool calls.
  registerWidgetResources(server);

  // Skills (step 10): know-how served beside the tools through the Skills over MCP
  // extension, listed and served per caller (src/skills/source.ts).
  attachSkills(server, caller);

  return server;
}
