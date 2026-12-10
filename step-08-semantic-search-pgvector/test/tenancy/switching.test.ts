import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { accessToken, signUpWithEmail, type TestUser } from "../auth.js";
import { attackCalls, directions, expectNoSecrets, send, setUpCompanies, type Company } from "./fixtures.js";

// Switching to a company the user doesn't belong to. A token speaks for one company for
// its whole life, and no tool changes it (TENANCY.md). So the ways to try are:
// - a signed token that names the other company (as if the picker had been tricked);
// - a company named in a tool argument, in every spelling;
// - the organization plugin's own "set active company" endpoint, which the sign-in flow
//   uses to tie the next token to a company;
// - asking list_my_companies, which must list only the caller's own.

let companies: { a: Company; b: Company };

beforeAll(async () => {
  companies = await setUpCompanies();
});

const worker = (request: Request) => exports.default.fetch(request);

// A browser session for a new person who is a member of one company, for the endpoints
// that use a session cookie rather than a token.
async function sessionMemberOf(company: Company): Promise<TestUser & { cookie: string }> {
  const person = await signUpWithEmail("Switching Sam", `switch-${crypto.randomUUID()}@example.test`);
  await env.AUTH_DB.prepare(
    `insert into member (id, "organizationId", "userId", role, "createdAt") values (?1, ?2, ?3, 'member', ?4)`,
  )
    .bind(crypto.randomUUID(), company.admin.orgId, person.userId, new Date().toISOString())
    .run();
  return person;
}

function setActive(cookie: string, organizationId: string): Promise<Response> {
  return worker(
    new Request("http://localhost/api/auth/organization/set-active", {
      method: "POST",
      headers: { cookie, origin: "http://localhost", "content-type": "application/json" },
      body: JSON.stringify({ organizationId }),
    }),
  );
}

async function activeCompanyOf(userId: string): Promise<string | null> {
  const row = await env.AUTH_DB.prepare(
    `select "activeOrganizationId" as id from session where "userId" = ?1 order by "createdAt" desc limit 1`,
  )
    .bind(userId)
    .first<{ id: string | null }>();
  return row?.id ?? null;
}

describe("cross-tenant: switching to a company the user doesn't belong to", () => {
  for (const [name, pair] of directions(() => companies)) {
    describe(name, () => {
      it("refuses a signed token naming the other company, on every tool and on tools/list, with 403", async () => {
        const { attacker, target } = pair();
        for (const role of ["admin", "member"] as const) {
          const forged = await accessToken({ sub: attacker[role].userId, org_id: target.admin.orgId });
          const list = await send("tools/list", {}, forged);
          expect(list.status).toBe(403);
          expect(list.text).toContain("not a member of this company");

          for (const [tool, calls] of Object.entries(await attackCalls(target, []))) {
            for (const args of calls) {
              const { status, text } = await send("tools/call", { name: tool, arguments: args }, forged);
              expect(status, `${role} ${tool}`).toBe(403);
              expectNoSecrets(text, target, JSON.stringify(args), `${role} ${tool}`);
            }
          }
        }
      });

      it("refuses the other company named in a tool argument, in any spelling, on every tool", async () => {
        const { attacker, target } = pair();
        const org = target.admin.orgId;
        const spellings = [{ orgId: org }, { org_id: org }, { organizationId: org }, { companyId: org }, { tenantId: org }, { tenant: org }];
        for (const tool of Object.keys(await attackCalls(target, []))) {
          for (const extra of spellings) {
            const { status, text } = await send("tools/call", { name: tool, arguments: extra }, attacker.admin.token);
            expect(status).toBe(200);
            // The strict input schema refuses the unknown argument; it is never used.
            expect(JSON.parse(text).result.isError, `${tool} ${JSON.stringify(extra)}`).toBe(true);
            expectNoSecrets(text, target, JSON.stringify(extra), `${tool} ${JSON.stringify(extra)}`);
          }
        }
        // Every tool, six times over: longer than the default 30 seconds on a slow machine.
      }, 120_000);

      it("lists only the caller's own companies in list_my_companies", async () => {
        const { attacker, target } = pair();
        const { text } = await send("tools/call", { name: "list_my_companies", arguments: {} }, attacker.member.token);
        // The tool shows names and roles, never IDs. Exactly the member's two companies: the
        // one this connection speaks for, and their personal company from sign-up. An extra
        // company of any kind fails this.
        expect(JSON.parse(text).result.structuredContent.companies).toEqual([
          { name: `Tenancy ${attacker.label} Admin's company`, role: "member", current: true },
          { name: `Tenancy ${attacker.label} Member's company`, role: "admin", current: false },
        ]);
        for (const name of [`Tenancy ${target.label} Admin's company`, `Tenancy ${target.label} Member's company`]) {
          expect(text).not.toContain(name);
        }
        expectNoSecrets(text, target, "", "list_my_companies");
      });

      it("won't make the other company the session's active company, so no token can be issued for it", async () => {
        const { attacker, target } = pair();
        const person = await sessionMemberOf(attacker);

        // Their own company works, so the refusal below is about membership.
        expect((await setActive(person.cookie, attacker.admin.orgId)).status).toBe(200);
        expect(await activeCompanyOf(person.userId)).toBe(attacker.admin.orgId);

        const refused = await setActive(person.cookie, target.admin.orgId);
        expect(refused.status).toBe(403);
        const body = await refused.text();
        expect(JSON.parse(body).code).toBe("USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION");
        expectNoSecrets(body, target, target.admin.orgId, "set-active");
        // Never the other company. Better Auth also clears the active company on a refused
        // switch (it doesn't keep the old one), so the session has none: the picker shows
        // again and consent refuses "no company" (test/company.test.ts), so no token can be
        // issued until the person picks a company they belong to. Pinned to exactly null, so
        // any other change here fails the test.
        const active = await activeCompanyOf(person.userId);
        expect(active).not.toBe(target.admin.orgId);
        expect(active).toBeNull();
      });
    });
  }
});
