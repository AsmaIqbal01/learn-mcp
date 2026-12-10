import { env, exports } from "cloudflare:workers";
import type { Client } from "pg";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedCompany } from "../scripts/seed-company.js";
import { setTenantTier } from "../scripts/tenant-tier.js";
import { withDb } from "../src/db/client.js";
import { signUpTestUser, type TestUser } from "./auth.js";
import { callTool, mcpRequest, rpc, useToken } from "./mcp.js";
import { asAdmin, asDedicatedOwnerOf, asOwnerOf } from "./owner.js";
import { seedTestCompany } from "./sales.js";
import { TEST_DEDICATED_OWNER_URL, TEST_OWNER_URL } from "./test-database.js";

// The tenants registry and the tenant router (TENANCY.md): every company has a row that
// says which database holds its data, and every tool call goes to that database, without
// any tool knowing which one it is.

const worker = (request: Request) => exports.default.fetch(request);
const ENTERPRISE = "HYPERDRIVE_ENTERPRISE";

async function registryRow(orgId: string) {
  return asOwnerOf(orgId, async (db) => (await db.query("select tier, database_binding from tenants where org_id = $1", [orgId])).rows[0]);
}

// How many orders a company has in one database, counted as that database's owner.
async function ordersIn(where: "shared" | "dedicated", orgId: string): Promise<number> {
  const count = async (db: Client) =>
    (await db.query<{ n: number }>("select count(*)::int as n from orders where org_id = $1", [orgId])).rows[0]!.n;
  return where === "shared" ? asOwnerOf(orgId, count) : asDedicatedOwnerOf(orgId, count);
}

async function schemaCounts(user: TestUser): Promise<Record<string, number>> {
  useToken(user.token);
  const result = await callTool("describe_schema", {});
  const { tables } = result.structuredContent as { tables: { name: string; rowsInYourCompany: number }[] };
  return Object.fromEntries(tables.map((table) => [table.name, table.rowsInYourCompany]));
}

// As the Worker's connector role, in the shared database, for one company.
async function asConnectorFor<T>(orgId: string, work: (db: Client) => Promise<T>): Promise<T> {
  return withDb(env.HYPERDRIVE, async (db) => {
    await db.query("begin");
    try {
      await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      return await work(db);
    } finally {
      await db.query("rollback").catch(() => {});
    }
  });
}

async function errorCode(work: () => Promise<unknown>): Promise<string | null> {
  try {
    await work();
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? "unknown";
  }
}

describe("the tenants registry", () => {
  it("registers a new company on the shared tier when it is created at sign-up", async () => {
    const user = await signUpTestUser("Newly Registered");
    expect(await registryRow(user.orgId)).toEqual({ tier: "shared", database_binding: "HYPERDRIVE" });
  });

  it("refuses a company with no row, before any tool runs", async () => {
    const user = await signUpTestUser("Unregistered Uzma");
    // The superuser, because the registry gives nobody else a way to delete a row.
    await asAdmin((db) => db.query("delete from tenants where org_id = $1", [user.orgId]));

    const response = await worker(mcpRequest("tools/call", { name: "describe_schema", arguments: {} }, user.token));
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("isn't set up on this server");
  });

  it("refuses a company whose registry row names a database this Worker doesn't have", async () => {
    const user = await signUpTestUser("Misrouted Musa");
    await asAdmin((db) =>
      db.query("update tenants set tier = 'dedicated', database_binding = 'HYPERDRIVE_MISSING' where org_id = $1", [
        user.orgId,
      ]),
    );
    const response = await worker(mcpRequest("tools/list", {}, user.token));
    // Never quietly sent to the shared database instead.
    expect(response.status).toBe(503);
    expect(await response.text()).toContain("database isn't connected");
  });

  describe("as the Worker's connector role", () => {
    let a: TestUser;
    let b: TestUser;
    beforeAll(async () => {
      a = await signUpTestUser("Registry A");
      b = await signUpTestUser("Registry B");
    });

    it("reads only its own company's row", async () => {
      const rows = await asConnectorFor(a.orgId, async (db) => (await db.query("select org_id from tenants")).rows);
      expect(rows).toEqual([{ org_id: a.orgId }]);
      const other = await asConnectorFor(a.orgId, async (db) =>
        (await db.query("select count(*)::int as n from tenants where org_id = $1", [b.orgId])).rows[0],
      );
      expect(other).toEqual({ n: 0 });
    });

    it("can't move its own company to another database", async () => {
      const code = await errorCode(() =>
        asConnectorFor(a.orgId, (db) =>
          db.query("update tenants set tier = 'dedicated', database_binding = $2 where org_id = $1", [a.orgId, ENTERPRISE]),
        ),
      );
      expect(code).toBe("42501"); // no UPDATE grant
      expect(await registryRow(a.orgId)).toEqual({ tier: "shared", database_binding: "HYPERDRIVE" });
    });

    it("can't delete a row, or register a company on the dedicated tier, or register another company", async () => {
      expect(await errorCode(() => asConnectorFor(a.orgId, (db) => db.query("delete from tenants")))).toBe("42501");

      const fresh = "unregistered-company-0001";
      expect(
        await errorCode(() =>
          asConnectorFor(fresh, (db) =>
            db.query("insert into tenants (org_id, tier, database_binding) values ($1, 'dedicated', $2)", [fresh, ENTERPRISE]),
          ),
        ),
      ).toBe("42501"); // the registration policy allows the shared tier only
      expect(
        await errorCode(() =>
          asConnectorFor(a.orgId, (db) =>
            db.query("insert into tenants (org_id, tier, database_binding) values ($1, 'shared', 'HYPERDRIVE')", [fresh]),
          ),
        ),
      ).toBe("42501"); // not the company that is set
    });
  });
});

describe("the tenant router", () => {
  let enterprise: TestUser; // dedicated tier: its data lives only in the dedicated database
  let shop: TestUser; // shared tier

  beforeEach(async () => {
    enterprise = await signUpTestUser("Enterprise Erum");
    shop = await signUpTestUser("Shared Shop Saad");
    await seedTestCompany(shop.orgId);
    // As in the real move: load the company's data into its own database first, then
    // point the registry at it (scripts/tenant-tier.ts).
    await seedCompany(TEST_DEDICATED_OWNER_URL, enterprise.orgId);
    await setTenantTier(TEST_OWNER_URL, enterprise.orgId, { tier: "dedicated", binding: ENTERPRISE });
  });

  it("records the move in the registry", async () => {
    expect(await registryRow(enterprise.orgId)).toEqual({ tier: "dedicated", database_binding: ENTERPRISE });
  });

  it("reads a dedicated company's data from its own database, which the shared one doesn't hold", async () => {
    expect(await ordersIn("shared", enterprise.orgId)).toBe(0);
    expect(await ordersIn("dedicated", enterprise.orgId)).toBe(124);
    // The tool still finds all 124: it read the dedicated database.
    expect((await schemaCounts(enterprise)).orders).toBe(124);
  });

  it("writes a dedicated company's new order to its own database only", async () => {
    useToken(enterprise.token);
    const result = await callTool("create_order", {
      customerEmail: "stock@bluebellpharmacy.example",
      items: [{ product: "Dish Soap 1L", quantity: 2 }],
    });
    expect(result.isError).toBeFalsy();
    expect(await ordersIn("dedicated", enterprise.orgId)).toBe(125);
    expect(await ordersIn("shared", enterprise.orgId)).toBe(0);
  });

  it("keeps a shared company on the shared database, with nothing of it in the dedicated one", async () => {
    expect((await schemaCounts(shop)).orders).toBe(124);
    expect(await ordersIn("shared", shop.orgId)).toBe(124);
    expect(await ordersIn("dedicated", shop.orgId)).toBe(0);
  });

  it("follows the registry on the very next request when a company moves back", async () => {
    await setTenantTier(TEST_OWNER_URL, enterprise.orgId, { tier: "shared" });
    // Its data was only ever loaded into the dedicated database, so on the shared one it has
    // none: the next call reads the shared database, with no restart and a token unchanged.
    expect((await schemaCounts(enterprise)).orders).toBe(0);
  });

  it("gives tools no way to tell the tiers apart: the same tools and schemas for both", async () => {
    useToken(enterprise.token);
    const forEnterprise = await rpc("tools/list");
    useToken(shop.token);
    const forShop = await rpc("tools/list");
    expect(forEnterprise.result).toEqual(forShop.result);
    expect(JSON.stringify(forEnterprise.result)).not.toMatch(/HYPERDRIVE|dedicated|tier/i);
  });
});
