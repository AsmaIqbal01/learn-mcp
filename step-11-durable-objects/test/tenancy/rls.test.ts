import { Client } from "pg";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tenantTables } from "../owner.js";
import { asConnector, attackCalls, cursorsAt, directions, expectNoSecrets, secretValues, send, setUpCompanies, type Company } from "./fixtures.js";

// A query with its WHERE clause removed: row-level security must still block it.
//
// Every tool query filters by the company itself ("org_id = $1") and row-level security
// is the second guard (src/sales/db.ts). Here the first guard is taken away on purpose:
// every statement the Worker sends has each "org_id = $1" condition replaced by one that is
// always true, so the query asks for every company's rows. The policies (migration 0008)
// must still hand back only the caller's own, on both tiers.
//
// Two halves:
// - raw SQL as the Worker's role, with no WHERE at all, in both databases;
// - every tool through /mcp, with the filters stripped from its real queries.

let companies: { a: Company; b: Company };

beforeAll(async () => {
  companies = await setUpCompanies();
});

// "o.org_id = $1", "org_id = $1::text" and so on become "($1::text is not null)", which is
// always true but still uses $1, so Postgres can still type the parameter.
const COMPANY_FILTER = /\b(?:[a-z_]+\.)?org_id\s*=\s*\$1(?:::text)?/gi;
let stripped = 0;

function stripCompanyFilters(): void {
  stripped = 0;
  const original = Client.prototype.query;
  vi.spyOn(Client.prototype, "query").mockImplementation(function (this: Client, ...args: unknown[]) {
    if (typeof args[0] === "string" && COMPANY_FILTER.test(args[0])) {
      COMPANY_FILTER.lastIndex = 0;
      args[0] = args[0].replace(COMPANY_FILTER, "($1::text is not null)");
      stripped += 1;
    }
    COMPANY_FILTER.lastIndex = 0;
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof Client.prototype.query);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("cross-tenant: a query with its WHERE clause removed", () => {
  it("with no company set, the Worker's role sees no rows at all in either database, even with no WHERE", async () => {
    // No filter and no company: only the policies stand in the way, and they fail closed.
    for (const where of ["shared", "dedicated"] as const) {
      for (const { name } of await tenantTables()) {
        const n = await asConnector(where, null, async (db) => (await db.query<{ n: number }>(`select count(*)::int as n from ${name}`)).rows[0]!.n);
        expect(n, `${where} ${name}`).toBe(0);
      }
    }
  });

  for (const [name, pair] of directions(() => companies)) {
    describe(name, () => {
      it("raw SQL with no WHERE, in both databases, returns only the caller's rows", async () => {
        const { attacker, target } = pair();
        for (const where of ["shared", "dedicated"] as const) {
          for (const { name: table } of await tenantTables()) {
            const rows = await asConnector(where, attacker.admin.orgId, async (db) => (await db.query(`select * from ${table}`)).rows);
            for (const row of rows as { org_id: string }[]) expect(row.org_id, `${where} ${table}`).toBe(attacker.admin.orgId);
            expectNoSecrets(JSON.stringify(rows), target, "", `${where} ${table}`);
          }
        }
        // And the attacker really does have rows in its own database, so "nothing" above isn't trivial.
        const own = attacker.tier === "shared" ? "shared" : "dedicated";
        const orders = await asConnector(own, attacker.admin.orgId, async (db) => (await db.query("select order_no from orders")).rows);
        expect(JSON.stringify(orders)).toContain(attacker.secret.orderNo);
      });

      it("every tool, with every company filter stripped from its queries, still gives only the caller's data", async () => {
        const { attacker, target } = pair();
        const calls = await attackCalls(target, await cursorsAt(target));
        // The same calls without the filters stripped, to compare against.
        const reads = ["describe_schema", "answer_business_question", "compare_designs", "list_orders", "get_sales_summary", "get_company_settings"];

        const normal: Record<string, string> = {};
        for (const tool of reads) {
          for (const args of calls[tool]!) {
            normal[`${tool} ${JSON.stringify(args)}`] = (await send("tools/call", { name: tool, arguments: args }, attacker.member.token)).text;
          }
        }

        stripCompanyFilters();
        // The read tools first, before any write below changes the attacker's own data:
        // exactly the same answer as with their filters in place.
        for (const tool of reads) {
          for (const args of calls[tool]!) {
            const label = `${tool} ${JSON.stringify(args)}`;
            const { text } = await send("tools/call", { name: tool, arguments: args }, attacker.member.token);
            expect(JSON.parse(text).result, `stripped: ${label}`).toEqual(JSON.parse(normal[label]!).result);
          }
        }
        // Then every tool, writes included, as the admin.
        for (const [tool, list] of Object.entries(calls)) {
          for (const args of list) {
            const label = `${tool} ${JSON.stringify(args)}`;
            const { text } = await send("tools/call", { name: tool, arguments: args }, attacker.admin.token);
            expectNoSecrets(text, target, JSON.stringify(args), `stripped: ${label}`);
          }
        }
        expect(stripped, "the spy must actually have rewritten queries").toBeGreaterThan(0);
        // Every tool, three times over: longer than the default 30 seconds on a slow machine.
      }, 120_000);

      it("still shows the attacker its own secret with the filters stripped (the check isn't empty)", async () => {
        const { attacker } = pair();
        stripCompanyFilters();
        const { text } = await send("tools/call", { name: "list_orders", arguments: { customer: attacker.secret.customer } }, attacker.member.token);
        expect(stripped).toBeGreaterThan(0);
        expect(text).toContain(attacker.secret.orderNo);
        for (const value of secretValues(pair().target.secret)) expect(text).not.toContain(value);
      });
    });
  }
});
