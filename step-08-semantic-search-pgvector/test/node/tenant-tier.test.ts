import { describe, expect, it } from "vitest";
import { assertCompanyExists, parseCompanyCount, type RunWrangler } from "../../scripts/tenant-tier.js";

// The company check in scripts/tenant-tier.ts, with a fake Wrangler standing in for D1, so
// it runs without a sign-in database. The fake answers like `wrangler d1 execute --json`.

const REAL = "madeUpCompanyId_0001";

function fakeD1(companies: string[]) {
  const calls: string[][] = [];
  const run: RunWrangler = (args) => {
    calls.push(args);
    const sql = args[args.indexOf("--command") + 1] ?? "";
    const id = /where id = '([^']*)'/.exec(sql)?.[1];
    const n = id !== undefined && companies.includes(id) ? 1 : 0;
    // Wrangler may print a banner before the JSON.
    return `⛅️ wrangler\n[{"results":[{"n":${n}}],"success":true,"meta":{}}]`;
  };
  return { run, calls };
}

describe("tenant-tier company check", () => {
  it("accepts a company that has an organization row", () => {
    const d1 = fakeD1([REAL]);
    expect(() => assertCompanyExists(REAL, "remote", d1.run)).not.toThrow();
  });

  it("refuses a placeholder such as B_ORG_ID, and says nothing was changed", () => {
    const d1 = fakeD1([REAL]);
    expect(() => assertCompanyExists("B_ORG_ID", "remote", d1.run)).toThrow(
      /No company "B_ORG_ID" in the remote sign-in database \(D1\).*nothing was changed/,
    );
  });

  it("asks the D1 it was told to: local for dev, remote for the step", () => {
    const d1 = fakeD1([REAL]);
    assertCompanyExists(REAL, "local", d1.run);
    assertCompanyExists(REAL, "remote", d1.run);
    expect(d1.calls.map((args) => args.slice(0, 5))).toEqual([
      ["d1", "execute", "AUTH_DB", "--local", "--json"],
      ["d1", "execute", "AUTH_DB", "--remote", "--json"],
    ]);
  });

  it("rejects a badly shaped ID before asking D1, so it never reaches the SQL", () => {
    const d1 = fakeD1([REAL]);
    expect(() => assertCompanyExists("x' or '1'='1", "remote", d1.run)).toThrow(/isn't a company ID/);
    expect(d1.calls).toHaveLength(0);
  });

  it("fails clearly when Wrangler's answer isn't what it expects", () => {
    expect(() => parseCompanyCount("Not logged in")).toThrow(/wasn't JSON/);
    expect(() => parseCompanyCount('[{"results":[],"success":true}]')).toThrow(/no count/);
    // A D1 whose auth migrations were never applied.
    expect(() => parseCompanyCount('{"error":{"text":"no such table: organization: SQLITE_ERROR"}}')).toThrow(
      /answered: no such table: organization.*Nothing was changed/,
    );
    expect(parseCompanyCount('[{"results":[{"n":1}],"success":true}]')).toBe(1);
  });
});
