import { describe, expect, it } from "vitest";
import { assertCompanyExists, authDbIdFrom, parseCompanyCount, type RunCf } from "../../scripts/tenant-tier.js";

// The company check in scripts/tenant-tier.ts, with a fake cf standing in for D1, so it
// runs without a sign-in database. The fake answers like `cf d1 raw`.

const REAL = "madeUpCompanyId_0001";
const DB_ID = "00000000-0000-0000-0000-000000000000";

function fakeD1(companies: string[]) {
  const calls: string[][] = [];
  const run: RunCf = (args) => {
    calls.push(args);
    const id = args[args.indexOf("--params") + 1] ?? "";
    const n = companies.includes(id) ? 1 : 0;
    return `[{"success":true,"results":{"columns":["n"],"rows":[[${n}]]},"meta":{}}]`;
  };
  return { run, calls };
}

describe("tenant-tier company check", () => {
  it("accepts a company that has an organization row", () => {
    const d1 = fakeD1([REAL]);
    expect(() => assertCompanyExists(REAL, "remote", DB_ID, d1.run)).not.toThrow();
  });

  it("refuses a placeholder such as B_ORG_ID, and says nothing was changed", () => {
    const d1 = fakeD1([REAL]);
    expect(() => assertCompanyExists("B_ORG_ID", "remote", DB_ID, d1.run)).toThrow(
      /No company "B_ORG_ID" in the remote sign-in database \(D1\).*nothing was changed/,
    );
  });

  it("asks the D1 it was told to: local for dev, remote for the step", () => {
    const d1 = fakeD1([REAL]);
    assertCompanyExists(REAL, "local", DB_ID, d1.run);
    assertCompanyExists(REAL, "remote", DB_ID, d1.run);
    expect(d1.calls.map((args) => args.slice(0, 4))).toEqual([
      ["d1", "raw", DB_ID, "--local"],
      ["d1", "raw", DB_ID, "--sql"],
    ]);
  });

  it("passes the company ID as a parameter, never inside the SQL", () => {
    const d1 = fakeD1([REAL]);
    assertCompanyExists(REAL, "remote", DB_ID, d1.run);
    const args = d1.calls[0] ?? [];
    expect(args[args.indexOf("--sql") + 1]).not.toContain(REAL);
    expect(args[args.indexOf("--params") + 1]).toBe(REAL);
  });

  it("rejects a badly shaped ID before asking D1", () => {
    const d1 = fakeD1([REAL]);
    expect(() => assertCompanyExists("x' or '1'='1", "remote", DB_ID, d1.run)).toThrow(/isn't a company ID/);
    expect(d1.calls).toHaveLength(0);
  });

  it("fails clearly when cf's answer isn't what it expects", () => {
    expect(() => parseCompanyCount("Not logged in")).toThrow(/wasn't JSON/);
    expect(() => parseCompanyCount('[{"success":true,"results":{"columns":["n"],"rows":[]}}]')).toThrow(/no count/);
    expect(parseCompanyCount('[{"success":true,"results":{"columns":["n"],"rows":[[1]]}}]')).toBe(1);
  });

  it("reads the AUTH_DB ID from cloudflare.config.ts, and refuses a placeholder", () => {
    const config = (id: string) => `AUTH_DB: bindings.d1({ name: "learn-mcp-step-09-auth", id: "${id}" }),`;
    expect(authDbIdFrom(config(DB_ID))).toBe(DB_ID);
    expect(() => authDbIdFrom(config("REPLACE-in-batch-3-step-09-auth-d1"))).toThrow(/placeholder AUTH_DB ID/);
    expect(() => authDbIdFrom("no binding here")).toThrow(/Couldn't find the AUTH_DB/);
  });
});
