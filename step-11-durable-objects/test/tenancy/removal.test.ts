import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { accessToken, addMemberTo, setRole, tokenFor, type TestUser } from "../auth.js";
import { attackCalls, emailOf, expectNoSecrets, send, setUpCompanies, snapshot, type Company } from "./fixtures.js";

// Access after removal. Membership is read from the database on every request
// (src/tenant/context.ts), so a person removed from a company loses it on their very next
// call, with the same unexpired token. Checked for both tiers: the refusal must come before
// the router, so a dedicated company's database is never reached either.

let companies: { a: Company; b: Company };

beforeAll(async () => {
  companies = await setUpCompanies();
});

const tiers = (): [string, () => { company: Company }][] => [
  ["shared-tier A", () => ({ company: companies.a })],
  ["dedicated-tier B", () => ({ company: companies.b })],
];

async function removeWithTool(company: Company, leaver: TestUser): Promise<void> {
  const { text } = await send("tools/call", { name: "remove_member", arguments: { email: await emailOf(leaver) } }, company.admin.token);
  expect(JSON.parse(text).result.isError, text).toBeFalsy();
}

describe("cross-tenant: access after removal", () => {
  for (const [name, get] of tiers()) {
    describe(name, () => {
      it("refuses a removed member on every tool, resource and prompt, with the same unexpired token", async () => {
        const { company } = get();
        const leaver = await addMemberTo(company.admin, "Leaving Lina");
        // Works before removal, and sees the company's own secret.
        const before = await send("tools/call", { name: "list_orders", arguments: { customer: company.secret.customer } }, leaver.token);
        expect(before.text).toContain(company.secret.orderNo);

        await removeWithTool(company, leaver);

        for (const [method, params] of [
          ["tools/list", {}],
          ["resources/list", {}],
          ["resources/read", { uri: `stockroom://orders/${company.secret.orderNo}` }],
          ["prompts/list", {}],
          ["prompts/get", { name: "sales_report" }],
        ] as const) {
          const { status, text } = await send(method, params, leaver.token);
          expect(status, method).toBe(403);
          expectNoSecrets(text, company, JSON.stringify(params), method);
        }
        for (const [tool, calls] of Object.entries(await attackCalls(company, []))) {
          for (const args of calls) {
            const { status, text } = await send("tools/call", { name: tool, arguments: args }, leaver.token);
            expect(status, tool).toBe(403);
            expectNoSecrets(text, company, JSON.stringify(args), tool);
          }
        }
      });

      it("refuses a fresh token for the company after removal, as if they reconnected and picked it", async () => {
        const { company } = get();
        const leaver = await addMemberTo(company.admin, "Reconnecting Rafi");
        await removeWithTool(company, leaver);
        const fresh = await accessToken({ sub: leaver.userId, org_id: company.admin.orgId });
        expect((await send("tools/list", {}, fresh)).status).toBe(403);
      });

      it("leaves the removed person their own company, where nothing of the old one shows", async () => {
        const { company } = get();
        const leaver = await addMemberTo(company.admin, "Moving On Mona");
        await removeWithTool(company, leaver);
        expect((await send("tools/list", {}, (await tokenFor(leaver, company.admin.orgId)).token)).status).toBe(403);
        // Their personal company, made at sign-up: still theirs, and empty of the old one's data.
        const own = await accessToken({ sub: leaver.userId, org_id: await personalCompanyOf(leaver) });
        for (const [tool, calls] of Object.entries(await attackCalls(company, []))) {
          for (const args of calls) {
            const { text } = await send("tools/call", { name: tool, arguments: args }, own);
            expectNoSecrets(text, company, JSON.stringify(args), tool);
          }
        }
        // Every tool, from the removed person's own company: longer than the default 30 seconds on a slow machine.
      }, 120_000);

      it("refuses a demoted admin every admin tool on the next call, and leaves the company unchanged", async () => {
        const { company } = get();
        const demoted = await addMemberTo(company.admin, "Demoted Danish");
        await setRole(demoted, "admin");
        const ok = await send("tools/call", { name: "list_company_members", arguments: {} }, demoted.token);
        expect(JSON.parse(ok.text).result.isError).toBeFalsy();

        await setRole(demoted, "member");
        const before = await snapshot(company);
        for (const [tool, args] of [
          ["list_company_members", {}],
          ["update_company_settings", { currency: "EUR" }],
          ["update_company_playbook", { salesTargets: ["Written after removal"] }],
          ["invite_member", { email: `nobody-${crypto.randomUUID()}@example.test` }],
          ["remove_member", { email: await emailOf(company.member) }],
        ] as const) {
          const { text } = await send("tools/call", { name: tool, arguments: args }, demoted.token);
          expect(text, tool).toContain("Forbidden (403)");
        }
        expect(await snapshot(company)).toEqual(before);
      });
    });
  }
});

// The company Better Auth made for this person at sign-up (they are its admin).
async function personalCompanyOf(user: TestUser): Promise<string> {
  const row = await env.AUTH_DB.prepare(`select "organizationId" as id from member where "userId" = ?1 and role = 'admin'`)
    .bind(user.userId)
    .first<{ id: string }>();
  return row!.id;
}
