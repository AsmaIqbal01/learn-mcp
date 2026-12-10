import { beforeAll, describe, expect, it } from "vitest";
import { rpc, useToken } from "../mcp.js";
import {
  attackCalls,
  cursorsAt,
  directions,
  expectNoSecrets,
  restoreSecretPolicy,
  send,
  setUpCompanies,
  snapshot,
  type Company,
} from "./fixtures.js";

// Every tool, as an admin and as a member of one company, aimed at the other company:
// its secret customer, product and email as inputs, and cursors built from its secret
// order's internal ID (a guessed order ID). Nothing of the target may come back, and
// nothing of it may change. Run in both directions, shared tier against dedicated tier.

let companies: { a: Company; b: Company };

beforeAll(async () => {
  companies = await setUpCompanies();
});

describe("cross-tenant: every tool", () => {
  it("covers every tool the server offers", async () => {
    const { a, b } = companies;
    useToken(a.admin.token);
    const offered = ((await rpc("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    expect(offered.sort()).toEqual(Object.keys(await attackCalls(b, [])).sort());
  });

  for (const [name, pair] of directions(() => companies)) {
    describe(name, () => {
      // Search by meaning (step 8). The attacker asks with the target's secret rule and
      // product description, word for word: the nearest a question can be to them. If the
      // target's rows were visible at all, they would come first. These run before the
      // attack below, in which add_policy_document replaces the attacker's own
      // secret-rebates document (it reuses the target's document_id, but the company always
      // comes from the token).
      it("never gets the other company's policy passage from search, even asked in its exact words", async () => {
        const { attacker, target } = pair();
        const { status, text } = await send(
          "tools/call",
          { name: "search_sales_policy", arguments: { question: target.secret.policyRule } },
          attacker.member.token,
        );
        expect(status).toBe(200);
        expect(text).not.toContain(target.secret.policyRule);
        expect(text).not.toContain(target.secret.policyTitle);
        // Its own secret rule is close in meaning, so it comes back instead: the search ran,
        // in the attacker's own database, and found something.
        expect(text).toContain(attacker.secret.policyRule);
      });

      it("never gets the other company's product from find_products, even described in its exact words", async () => {
        const { attacker, target } = pair();
        const { status, text } = await send(
          "tools/call",
          { name: "find_products", arguments: { description: target.secret.description, limit: 5 } },
          attacker.member.token,
        );
        expect(status).toBe(200);
        expect(text).not.toContain(target.secret.product);
        expect(text).not.toContain(target.secret.description);
        expect(text).toContain(attacker.secret.product);
      });

      for (const role of ["admin", "member"] as const) {
        it(`as the ${role}, gets nothing of the other company from any tool, and changes nothing of it`, async () => {
          const { attacker, target } = pair();
          const before = await snapshot(target);
          const calls = await attackCalls(target, await cursorsAt(target));

          for (const [tool, list] of Object.entries(calls)) {
            for (const args of list) {
              const { status, text } = await send("tools/call", { name: tool, arguments: args }, attacker[role].token);
              expect(status, `${tool} ${JSON.stringify(args)}`).toBe(200);
              expectNoSecrets(text, target, JSON.stringify(args), `${tool} ${JSON.stringify(args)}`);
            }
          }

          expect(await snapshot(target)).toEqual(before);
          // As the admin, add_policy_document replaced the attacker's own secret-rebates
          // document (never the target's). Put it back for the checks that follow.
          if (role === "admin") await restoreSecretPolicy(attacker);
          // One test, about forty tool calls in a row (every tool, every attack): longer than
          // the 30 seconds a single check gets (vitest.config.ts) when the other tenancy files
          // run beside it.
        }, 90_000);
      }

      it("can't reach the other company's secret order by a cursor built from its ID", async () => {
        const { attacker, target } = pair();
        for (const cursor of await cursorsAt(target)) {
          const { text } = await send("tools/call", { name: "list_orders", arguments: { cursor, limit: 50 } }, attacker.admin.token);
          expect(text).not.toContain(target.secret.orderNo);
          // The attacker's own orders come back instead (the cursor holds no company).
          expect(text).toContain("SO-0");
        }
      });

      it("can't order the other company's product or for its customer", async () => {
        const { attacker, target } = pair();
        const calls = await attackCalls(target, []);
        for (const args of calls.create_order!) {
          const { text } = await send("tools/call", { name: "create_order", arguments: args }, attacker.admin.token);
          expect(JSON.parse(text).result.isError, JSON.stringify(args)).toBe(true);
        }
      });

      it("can't remove or see the other company's people", async () => {
        const { attacker, target } = pair();
        for (const args of (await attackCalls(target, [])).remove_member!) {
          const { text } = await send("tools/call", { name: "remove_member", arguments: args }, attacker.admin.token);
          expect(text).toContain("isn't a member of this company");
        }
        const { text } = await send("tools/call", { name: "list_company_members", arguments: {} }, attacker.admin.token);
        expect(text).not.toContain(target.member.userId);
      });

      it("still gets its own secret back, so the checks above can't pass by returning nothing", async () => {
        const { attacker } = pair();
        const { text } = await send(
          "tools/call",
          { name: "list_orders", arguments: { customer: attacker.secret.customer } },
          attacker.member.token,
        );
        expect(text).toContain(attacker.secret.orderNo);
      });
    });
  }
});
