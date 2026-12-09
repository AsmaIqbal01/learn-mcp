import { exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { addMemberTo, removeMembership, setRole, signUpTestUser, type TestUser } from "./auth.js";
import { callTool, mcpRequest, rpc, useToken } from "./mcp.js";

// The tenant context (src/tenant/context.ts), from the outside: the company comes only
// from the verified token, membership is checked on every request, and the role decides
// what a call may do. These tests use the real Worker and only the sign-in database
// (D1), so they don't depend on any sales data.

const worker = (request: Request) => exports.default.fetch(request);

describe("membership is checked on every request", () => {
  it("refuses a removed member's tool call, with the same unexpired token", async () => {
    const admin = await signUpTestUser("Admin Amna");
    const member = await addMemberTo(admin, "Member Bilal");
    const call = () =>
      worker(mcpRequest("tools/call", { name: "list_company_members", arguments: {} }, member.token));

    // Still a member: the request reaches the tool (which refuses a member, as a tool error).
    expect((await call()).status).toBe(200);

    await removeMembership(member);
    const response = await call();
    expect(response.status).toBe(403);
    const text = await response.text();
    expect(text).toContain("not a member of this company");
    // Refused before any tool ran: nothing from the company comes back.
    expect(text).not.toContain("Admin Amna");
  });
});

describe("the role decides what a call may do", () => {
  let admin: TestUser;

  beforeEach(async () => {
    admin = await signUpTestUser("Admin Danish");
    useToken(admin.token);
  });

  it("lets an admin use an admin tool", async () => {
    const result = await callTool("list_company_members", {});
    expect(result.isError).toBeFalsy();
  });

  it("refuses a demoted admin on the very next call, with the same token", async () => {
    await setRole(admin, "member");
    const result = await callTool("list_company_members", {});
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("Forbidden (403)");
    expect(result.content[0]!.text).toContain('"member"');
    expect(result.structuredContent).toBeUndefined();
  });

  it("gives the admin tool back when the role is restored", async () => {
    await setRole(admin, "member");
    await setRole(admin, "admin");
    expect((await callTool("list_company_members", {})).isError).toBeFalsy();
  });
});

describe("a tool argument can't name another company or person", () => {
  let alice: TestUser;
  let other: TestUser;

  beforeEach(async () => {
    alice = await signUpTestUser("Alice Admin");
    other = await signUpTestUser("Other Company Owner");
    useToken(alice.token);
  });

  it("refuses list_company_members with another company's ID, and shows none of its people", async () => {
    for (const args of [{ orgId: other.orgId }, { org_id: other.orgId }, { userId: other.userId }]) {
      const result = await callTool("list_company_members", args);
      // The strict input schema refuses the unknown argument; it is never used.
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain("Other Company Owner");
    }
  });

  it("still lists only the caller's own company when called properly", async () => {
    const result = await callTool("list_company_members", {});
    const text = JSON.stringify(result);
    expect(text).toContain("Alice Admin");
    expect(text).not.toContain("Other Company Owner");
  });

  it("has no tool whose input names a company, user or tenant, and every input schema is strict", async () => {
    const body = await rpc("tools/list");
    const tools = (body.result as { tools: { name: string; inputSchema: Record<string, unknown> }[] }).tools;
    expect(tools.length).toBeGreaterThan(0);

    for (const tool of tools) {
      const properties = Object.keys((tool.inputSchema.properties as Record<string, unknown> | undefined) ?? {});
      for (const property of properties) {
        // org, organization, company, tenant, or a user/member ID in any spelling.
        expect(property, `${tool.name}.${property}`).not.toMatch(/org|company|tenant|user_?id|member_?id/i);
      }
      // Strict: an extra argument (an orgId the model made up) is refused, not ignored.
      expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
    }
  });
});
