import { runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { userState, type UserState, WRITE_LIMIT } from "../src/state/user-state.js";
import { addMemberTo, signUpTestUser, type TestUser } from "./auth.js";
import { callTool, rpc, useToken } from "./mcp.js";
import { seedTestCompany } from "./sales.js";

// The write limit through /mcp, as a client meets it. test/user-state.test.ts covers the counting.

let admin: TestUser;

// Valid arguments for every write tool: bad ones are refused by the schema before the tool runs.
const WRITES: Record<string, Record<string, unknown>> = {
  create_order: { customerEmail: "stock@bluebellpharmacy.example", items: [{ product: "Dish Soap 1L", quantity: 1 }] },
  add_policy_document: { document_id: "limit-check", text: "# Limit check\n\n1. A rule." },
  invite_member: { email: "limit@example.test" },
  remove_member: { email: "limit@example.test" },
  update_company_playbook: { salesTargets: ["Limit check"] },
  update_company_settings: { salesThreshold: 1 },
  add_to_draft: { items: [{ product: "Dish Soap 1L", quantity: 1 }] },
  clear_draft: {},
  submit_draft: {},
};

beforeAll(async () => {
  admin = await signUpTestUser("Limited Lena");
  await seedTestCompany(admin.orgId);
});

const setCalls = (user: TestUser, n: number) =>
  runInDurableObject(userState(user), (_object: UserState, { storage }) => {
    storage.sql.exec("delete from write_calls");
    for (let i = 0; i < n; i++) storage.sql.exec("insert into write_calls (called_at) values (?)", Date.now());
  });

describe("the write limit through /mcp", () => {
  it("lets exactly 20 of 30 simultaneous adds through, and only those change the draft", async () => {
    useToken(admin.token);
    await setCalls(admin, 0);
    const results = await Promise.all(Array.from({ length: 30 }, () => callTool("add_to_draft", WRITES.add_to_draft!)));
    expect(results.filter((r) => !r.isError)).toHaveLength(WRITE_LIMIT);
    expect((await userState(admin).getDraft())!.items).toEqual([{ product: "Dish Soap 1L", quantity: WRITE_LIMIT }]);
  });

  it("stops every write tool, says when to retry, and leaves the read tools working", async () => {
    useToken(admin.token);
    const tools = ((await rpc("tools/list")).result as { tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] }).tools;
    expect(tools.filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name).sort()).toEqual(Object.keys(WRITES).sort());

    await setCalls(admin, WRITE_LIMIT);
    for (const [tool, args] of Object.entries(WRITES)) {
      const result = await callTool(tool, args);
      expect(result.isError, tool).toBe(true);
      expect(result.content[0]!.text, tool).toMatch(/^Rate limit reached: .* Wait \d+ seconds, then call /);
      expect(result.content[0]!.text, tool).toContain(`call ${tool} again`);
    }
    expect((await callTool("view_draft", {})).isError).toBeFalsy();
    expect((await callTool("list_orders", { limit: 1 })).isError).toBeFalsy();
  });

  it("doesn't hold back a colleague in the same company", async () => {
    await setCalls(admin, WRITE_LIMIT);
    useToken((await addMemberTo(admin, "Unlimited Umar")).token);
    expect((await callTool("clear_draft", {})).isError).toBeFalsy();
  });
});
