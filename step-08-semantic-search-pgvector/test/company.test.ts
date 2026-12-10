import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { seedCompany } from "../scripts/seed-company.js";
import { setTenantTier } from "../scripts/tenant-tier.js";
import { companyPicker } from "../src/auth/options.js";
import { addMemberTo, signUpTestUser, signUpWithEmail, tokenFor, type TestUser } from "./auth.js";
import { callTool, mcpRequest, useToken } from "./mcp.js";
import { asDedicatedOwnerOf, asOwnerOf } from "./owner.js";
import { seedTestCompany } from "./sales.js";
import { TEST_DEDICATED_OWNER_URL, TEST_OWNER_URL } from "./test-database.js";

// A company's own settings, its members and the companies a person belongs to (step 7,
// prompt 5). The company is always the caller's own, from the verified token.

const worker = (request: Request) => exports.default.fetch(request);

function as(user: TestUser): void {
  useToken(user.token);
}

async function emailOf(user: Pick<TestUser, "userId">): Promise<string> {
  return (await env.AUTH_DB.prepare(`select email from "user" where id = ?1`).bind(user.userId).first<{ email: string }>())!
    .email;
}

const uniqueEmail = (label: string) => `${label}-${crypto.randomUUID()}@example.test`;

describe("company settings", () => {
  let admin: TestUser;
  let member: TestUser;

  beforeEach(async () => {
    admin = await signUpTestUser("Settings Admin");
    member = await addMemberTo(admin, "Settings Member");
  });

  it("says when a new company has no settings yet, instead of guessing", async () => {
    as(member);
    const result = await callTool("get_company_settings", {});
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("no settings yet");
  });

  it("refuses a member who tries to change them, with a 403-style error", async () => {
    as(member);
    const result = await callTool("update_company_settings", { currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: 100 });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("Forbidden (403)");
    expect(result.content[0]!.text).toContain('"member"');
  });

  it("needs all three the first time, then lets an admin change one at a time", async () => {
    as(admin);
    const partial = await callTool("update_company_settings", { currency: "PKR" });
    expect(partial.isError).toBe(true);
    expect(partial.content[0]!.text).toContain("all three");

    const first = await callTool("update_company_settings", { currency: "pkr", fiscalYearStartMonth: 7, salesThreshold: 250000 });
    expect(first.isError).toBeFalsy();
    expect(first.structuredContent).toMatchObject({ settings: { currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: "250000.00" } });

    const second = await callTool("update_company_settings", { salesThreshold: 300000.5 });
    expect(second.structuredContent).toMatchObject({ settings: { currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: "300000.50" } });

    // And the member reads what the admin set.
    as(member);
    expect((await callTool("get_company_settings", {})).structuredContent).toMatchObject({ settings: { currency: "PKR" } });
  });

  it("refuses bad values before anything is saved", async () => {
    as(admin);
    for (const args of [{}, { currency: "RUPEE" }, { fiscalYearStartMonth: 13 }, { salesThreshold: -1 }, { salesThreshold: 1.234 }]) {
      expect((await callTool("update_company_settings", args)).isError, JSON.stringify(args)).toBe(true);
    }
  });
});

describe("the settings cache in Workers KV", () => {
  let a: TestUser;
  let b: TestUser;

  beforeEach(async () => {
    a = await signUpTestUser("Cache A");
    b = await signUpTestUser("Cache B");
    await seedTestCompany(a.orgId); // copies the demo company's settings: USD, January, 5000.00
    await seedTestCompany(b.orgId);
  });

  it("caches a company's settings under its own key, org:<orgId>:settings", async () => {
    as(a);
    await callTool("get_company_settings", {});
    const cached = await env.CACHE.get(`org:${a.orgId}:settings`, "json");
    expect(cached).toMatchObject({ currency: "USD", fiscalYearStartMonth: 1, salesThreshold: "5000.00" });
    expect(await env.CACHE.get(`org:${b.orgId}:settings`)).toBeNull();
  });

  it("clears the cached copy on update, so the next read shows the change", async () => {
    as(a);
    await callTool("get_company_settings", {});
    await callTool("update_company_settings", { salesThreshold: 7777 });
    expect(await env.CACHE.get(`org:${a.orgId}:settings`)).toBeNull();
    expect((await callTool("get_company_settings", {})).structuredContent).toMatchObject({
      settings: { salesThreshold: "7777.00" },
    });
  });

  it("never serves another company's cached settings", async () => {
    // B's copy holds something only B has. A's read must not see it.
    await env.CACHE.put(
      `org:${b.orgId}:settings`,
      JSON.stringify({ currency: "XAU", fiscalYearStartMonth: 4, salesThreshold: "987654.32", updatedAt: new Date().toISOString() }),
    );
    as(a);
    const text = JSON.stringify(await callTool("get_company_settings", {}));
    expect(text).not.toContain("XAU");
    expect(text).not.toContain("987654.32");
  });

  it("changes only the caller's company", async () => {
    as(a);
    await callTool("update_company_settings", { currency: "EUR" });
    as(b);
    expect((await callTool("get_company_settings", {})).structuredContent).toMatchObject({ settings: { currency: "USD" } });
  });

  it("ignores a cached value in the wrong shape and reads Neon instead", async () => {
    await env.CACHE.put(`org:${a.orgId}:settings`, JSON.stringify({ currency: "not a code" }));
    as(a);
    expect((await callTool("get_company_settings", {})).structuredContent).toMatchObject({ settings: { currency: "USD" } });
  });

  it("keeps a dedicated company's settings in its own database", async () => {
    const enterprise = await signUpTestUser("Settings Enterprise");
    await seedCompany(TEST_DEDICATED_OWNER_URL, enterprise.orgId);
    await setTenantTier(TEST_OWNER_URL, enterprise.orgId, { tier: "dedicated", binding: "HYPERDRIVE_ENTERPRISE" });
    as(enterprise);
    await callTool("update_company_settings", { currency: "GBP" });

    const read = (sql: string) => async (db: { query: (s: string, p: unknown[]) => Promise<{ rows: unknown[] }> }) =>
      (await db.query(sql, [enterprise.orgId])).rows;
    const sql = "select currency from company_settings where org_id = $1";
    expect(await asDedicatedOwnerOf(enterprise.orgId, read(sql))).toEqual([{ currency: "GBP" }]);
    expect(await asOwnerOf(enterprise.orgId, read(sql))).toEqual([]);
  });
});

describe("list_my_companies", () => {
  it("lists every company the user belongs to, marks this connection's, and says how to switch", async () => {
    const owner = await signUpTestUser("Company Owner");
    const person = await addMemberTo(owner, "Two Company Person"); // also has a personal company
    await signUpTestUser("Stranger Co Owner"); // a company the person is not in

    as(person);
    const result = await callTool("list_my_companies", {});
    const { companies, howToSwitch } = result.structuredContent as {
      companies: { name: string; role: string; current: boolean }[];
      howToSwitch: string;
    };
    expect(companies).toHaveLength(2);
    expect(companies.filter((c) => c.current)).toEqual([{ name: "Company Owner's company", role: "member", current: true }]);
    expect(companies.find((c) => !c.current)).toMatchObject({ role: "admin" });
    expect(howToSwitch).toContain("connect it again");
    expect(JSON.stringify(result)).not.toContain("Stranger");

    // The same person, connected to their other company, sees it marked instead.
    const personal = (await env.AUTH_DB.prepare(`select "organizationId" as id from member where "userId" = ?1 and role = 'admin'`)
      .bind(person.userId)
      .first<{ id: string }>())!.id;
    as(await tokenFor(person, personal));
    const again = (await callTool("list_my_companies", {})).structuredContent as { companies: { role: string; current: boolean }[] };
    expect(again.companies.find((c) => c.current)).toMatchObject({ role: "admin" });
  });
});

describe("invite_member and accepting an invitation", () => {
  let admin: TestUser;

  beforeEach(async () => {
    admin = await signUpTestUser("Inviting Admin");
  });

  it("refuses a member", async () => {
    as(await addMemberTo(admin, "Plain Member"));
    const result = await callTool("invite_member", { email: uniqueEmail("x") });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("Forbidden (403)");
  });

  it("creates an invitation to the admin's own company and returns the link, once", async () => {
    as(admin);
    const email = uniqueEmail("invitee");
    const first = await callTool("invite_member", { email, role: "admin" });
    const { acceptUrl, reused } = first.structuredContent as { acceptUrl: string; reused: boolean };
    expect(reused).toBe(false);
    expect(acceptUrl).toMatch(/^http:\/\/localhost\/accept-invitation\?id=[A-Za-z0-9_-]+$/);

    const id = new URL(acceptUrl).searchParams.get("id")!;
    const row = await env.AUTH_DB.prepare(`select "organizationId", email, role, status, "inviterId" from invitation where id = ?1`)
      .bind(id)
      .first();
    expect(row).toEqual({ organizationId: admin.orgId, email, role: "admin", status: "pending", inviterId: admin.userId });

    const second = await callTool("invite_member", { email, role: "admin" });
    expect(second.structuredContent).toMatchObject({ acceptUrl, reused: true });
  });

  it("says when the person is already a member", async () => {
    const member = await addMemberTo(admin, "Existing Member");
    as(admin);
    const result = await callTool("invite_member", { email: await emailOf(member) });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("already a member");
  });

  describe("the invitee", () => {
    let email: string;
    let invitationId: string;

    beforeEach(async () => {
      email = uniqueEmail("joiner");
      as(admin);
      const { acceptUrl } = (await callTool("invite_member", { email })).structuredContent as { acceptUrl: string };
      invitationId = new URL(acceptUrl).searchParams.get("id")!;
    });

    const page = (cookie?: string) =>
      worker(new Request(`http://localhost/accept-invitation?id=${invitationId}`, { headers: cookie ? { cookie } : {} }));
    const accept = (cookie: string) =>
      worker(
        new Request("http://localhost/api/auth/organization/accept-invitation", {
          method: "POST",
          headers: { cookie, origin: "http://localhost", "content-type": "application/json" },
          body: JSON.stringify({ invitationId }),
        }),
      );

    it("sees nothing about the company before signing in", async () => {
      const response = await page();
      expect(response.status).toBe(200);
      expect(await response.text()).not.toContain("Inviting Admin");
    });

    it("can't accept while signed in with another email address", async () => {
      const other = await signUpWithEmail("Wrong Person", uniqueEmail("wrong"));
      expect(await (await page(other.cookie)).text()).toContain("different email address");
      expect((await accept(other.cookie)).status).toBe(403);
    });

    it("joins with the invited role after accepting, and can then work in that company", async () => {
      const joiner = await signUpWithEmail("Joiner", email);
      expect(await (await page(joiner.cookie)).text()).toContain("Inviting Admin");
      expect((await accept(joiner.cookie)).status).toBe(200);

      const role = await env.AUTH_DB.prepare(`select role from member where "userId" = ?1 and "organizationId" = ?2`)
        .bind(joiner.userId, admin.orgId)
        .first<{ role: string }>();
      expect(role).toEqual({ role: "member" });

      as(await tokenFor(joiner, admin.orgId));
      expect((await callTool("list_my_companies", {})).structuredContent).toMatchObject({
        companies: expect.arrayContaining([{ name: "Inviting Admin's company", role: "member", current: true }]),
      });
      // The link is used up.
      expect((await page(joiner.cookie)).status).toBe(404);
    });
  });

  it("refuses a link with an unknown invitation", async () => {
    expect((await worker(new Request("http://localhost/accept-invitation?id=nope"))).status).toBe(404);
  });
});

describe("remove_member", () => {
  let admin: TestUser;
  let member: TestUser;

  beforeEach(async () => {
    admin = await signUpTestUser("Removing Admin");
    member = await addMemberTo(admin, "Leaving Member");
  });

  it("refuses a member", async () => {
    as(member);
    const result = await callTool("remove_member", { email: await emailOf(admin) });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("Forbidden (403)");
  });

  it("removes the member, who is refused on their very next request", async () => {
    const call = () => worker(mcpRequest("tools/call", { name: "list_my_companies", arguments: {} }, member.token));
    expect((await call()).status).toBe(200);

    as(admin);
    const result = await callTool("remove_member", { email: await emailOf(member) });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ email: await emailOf(member), role: "member" });

    expect((await call()).status).toBe(403);
  });

  it("deletes their consents and refresh tokens for this company only", async () => {
    const other = await signUpTestUser("Their Other Company");
    await env.AUTH_DB.prepare(`insert into "oauthClient" (id, "clientId", "redirectUris", "createdAt") values (?1, ?1, '["https://app.example.test/callback"]', ?2)`)
      .bind(`client-${member.userId}`, new Date().toISOString())
      .run();
    for (const referenceId of [admin.orgId, other.orgId]) {
      await env.AUTH_DB.prepare(
        `insert into "oauthConsent" (id, "clientId", "userId", "referenceId", scopes, "createdAt", "updatedAt") values (?1, ?2, ?3, ?4, 'openid', ?5, ?5)`,
      )
        .bind(crypto.randomUUID(), `client-${member.userId}`, member.userId, referenceId, new Date().toISOString())
        .run();
    }

    as(admin);
    await callTool("remove_member", { email: await emailOf(member) });

    const { results } = await env.AUTH_DB.prepare(`select "referenceId" from "oauthConsent" where "userId" = ?1`)
      .bind(member.userId)
      .all<{ referenceId: string }>();
    expect(results).toEqual([{ referenceId: other.orgId }]);
  });

  it("gives the same answer for an unknown email and for someone in another company, and touches neither", async () => {
    const outsider = await signUpTestUser("Outsider");
    as(admin);
    const unknown = await callTool("remove_member", { email: uniqueEmail("nobody") });
    const foreign = await callTool("remove_member", { email: await emailOf(outsider) });
    for (const result of [unknown, foreign]) {
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain("isn't a member of this company");
    }
    expect((await worker(mcpRequest("tools/list", {}, outsider.token))).status).toBe(200);
  });

  it("won't let an admin remove themselves", async () => {
    as(admin);
    const result = await callTool("remove_member", { email: await emailOf(admin) });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("can't remove yourself");
  });
});

describe("the company picker after sign-in", () => {
  const picker = companyPicker(async (userId) => (userId === "two" ? ["orgA", "orgB"] : ["orgA"]));
  const ask = (userId: string, activeOrganizationId: unknown, isContinuation: boolean) =>
    picker.shouldRedirect({ user: { id: userId }, session: { activeOrganizationId }, isContinuation });

  it("skips the picker for someone in one company", async () => {
    expect(await ask("one", "orgA", false)).toBe(false);
  });

  it("always asks someone in several companies on a fresh connection, so reconnecting switches", async () => {
    expect(await ask("two", "orgA", false)).toBe(true);
  });

  it("carries on after the picker only with a company the user really belongs to", async () => {
    expect(await ask("two", "orgB", true)).toBe(false);
    expect(await ask("two", "orgC", true)).toBe(true);
    expect(await ask("two", undefined, true)).toBe(true);
  });

  it("ties the consent only to a company the user still belongs to", async () => {
    const consent = (userId: string, activeOrganizationId: unknown) =>
      picker.consentReferenceId({ user: { id: userId }, session: { activeOrganizationId } });
    expect(await consent("two", "orgB")).toBe("orgB");
    await expect(consent("one", "orgB")).rejects.toThrow(/aren't a member/);
    await expect(consent("one", undefined)).rejects.toThrow(/no company/);
  });

  it("refuses the picker page without a valid signed sign-in link", async () => {
    expect((await worker(new Request("http://localhost/choose-company?client_id=x"))).status).toBe(400);
  });
});
