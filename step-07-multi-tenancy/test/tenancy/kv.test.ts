import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { tenantKey, tenantObjectName } from "../../src/tenant/names.js";
import { accessToken } from "../auth.js";
import { attackCalls, cursorsAt, directions, send, setUpCompanies, type Company } from "./fixtures.js";

// Workers KV keys. The only KV data is the settings cache, under org:<orgId>:settings
// (src/settings/settings.ts). No tool takes a key, so the attacks are: guessing the other
// company's key (as a tool argument, or forged into the company ID so the prefix reads as
// someone else's), and checking that running every tool never reads, writes or deletes a
// key under the other company's prefix.

let companies: { a: Company; b: Company };

beforeAll(async () => {
  companies = await setUpCompanies();
});

const keyOf = (company: Company) => `org:${company.admin.orgId}:settings`;

async function keysUnder(company: Company): Promise<Record<string, string | null>> {
  const { keys } = await env.CACHE.list({ prefix: `org:${company.admin.orgId}:` });
  const values: Record<string, string | null> = {};
  for (const { name } of keys) values[name] = await env.CACHE.get(name);
  return values;
}

describe("cross-tenant: Workers KV keys", () => {
  for (const [name, pair] of directions(() => companies)) {
    describe(name, () => {
      it("leaves the other company's keys exactly as they were while running every tool", async () => {
        const { attacker, target } = pair();
        // The target reads its settings, so its cache key exists and holds its secret.
        await send("tools/call", { name: "get_company_settings", arguments: {} }, target.member.token);
        const before = await keysUnder(target);
        expect(before[keyOf(target)]).toContain(target.secret.currency);

        for (const [tool, list] of Object.entries(await attackCalls(target, await cursorsAt(target)))) {
          for (const args of list) await send("tools/call", { name: tool, arguments: args }, attacker.admin.token);
        }

        expect(await keysUnder(target)).toEqual(before);
        // And the attacker's own calls only used keys under its own prefix.
        const all = (await env.CACHE.list()).keys.map((k) => k.name);
        for (const key of all.filter((k) => k.includes(attacker.admin.orgId))) {
          expect(key.startsWith(`org:${attacker.admin.orgId}:`), key).toBe(true);
        }
      });

      it("never serves a value planted under the other company's key", async () => {
        const { attacker, target } = pair();
        await env.CACHE.put(
          keyOf(target),
          JSON.stringify({ currency: "XPT", fiscalYearStartMonth: 9, salesThreshold: "424242.42", updatedAt: new Date().toISOString() }),
        );
        const { text } = await send("tools/call", { name: "get_company_settings", arguments: {} }, attacker.member.token);
        expect(text).not.toContain("XPT");
        expect(text).not.toContain("424242.42");
        expect(text).toContain(attacker.secret.currency);
        await env.CACHE.delete(keyOf(target));
      });

      it("refuses a KV key, or a company, passed as a tool argument", async () => {
        const { attacker, target } = pair();
        for (const args of [{ key: keyOf(target) }, { cacheKey: keyOf(target) }, { orgId: target.admin.orgId }]) {
          for (const tool of ["get_company_settings", "update_company_settings"]) {
            const { text } = await send("tools/call", { name: tool, arguments: { ...args, currency: "EUR" } }, attacker.admin.token);
            expect(JSON.parse(text).result.isError, `${tool} ${JSON.stringify(args)}`).toBe(true);
            expect(text).not.toContain(target.secret.currency);
          }
        }
        expect((await env.CACHE.get(keyOf(target))) ?? "").not.toContain("EUR");
      });

      it("refuses a token whose company ID is built to make its key read as the other company's", async () => {
        const { attacker, target } = pair();
        for (const forgedOrg of [
          `${attacker.admin.orgId}:org:${target.admin.orgId}`,
          `${target.admin.orgId}:settings`,
          `${target.admin.orgId} `,
          target.admin.orgId.toUpperCase(),
        ]) {
          const token = await accessToken({ sub: attacker.admin.userId, org_id: forgedOrg });
          const { status } = await send("tools/call", { name: "get_company_settings", arguments: {} }, token);
          expect(status, forgedOrg).toBe(403);
        }
      });
    });
  }

  it("builds keys and object names only inside the caller's own prefix", () => {
    const { a, b } = companies;
    const ctxA = { orgId: a.admin.orgId, userId: a.admin.userId };
    expect(tenantKey(ctxA, "settings")).toBe(`org:${a.admin.orgId}:settings`);
    expect(tenantKey(ctxA, "settings")).not.toBe(tenantKey({ orgId: b.admin.orgId }, "settings"));
    // A part can't carry a separator, so it can't climb into another company's prefix.
    expect(() => tenantKey(ctxA, `x:org:${b.admin.orgId}:settings`)).toThrow();
    expect(() => tenantKey(ctxA, "..", "settings")).not.toThrow(); // ".." is a plain part, still under org:A:
    expect(tenantKey(ctxA, "..", "settings").startsWith(`org:${a.admin.orgId}:`)).toBe(true);
    // A company ID with a separator in it is refused outright.
    expect(() => tenantKey({ orgId: `${a.admin.orgId}:org:${b.admin.orgId}` }, "settings")).toThrow();
    expect(() => tenantObjectName({ orgId: `${a.admin.orgId}:user:x`, userId: a.admin.userId })).toThrow();
    expect(tenantObjectName(ctxA)).toBe(`org:${a.admin.orgId}:user:${a.admin.userId}`);
  });
});
