import { exports } from "cloudflare:workers";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { protectMcp } from "../src/auth/protect.js";
import { tenantContextFrom } from "../src/tenant/context.js";
import { accessToken, RESOURCE, removeMembership, setRole, signUpTestUser, type TestUser } from "./auth.js";
import { mcpRequest } from "./mcp.js";

const worker = (request: Request) => exports.default.fetch(request);

describe("the token check on /mcp", () => {
  it("answers a request without a token with 401 and points the client to the discovery metadata", async () => {
    const response = await worker(mcpRequest("tools/list", {}, undefined));
    expect(response.status).toBe(401);

    // The header tells the client where to start signing in (RFC 9728).
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
    expect(metadataUrl).toBeDefined();

    // Following it gives the resource and its authorization server.
    const metadata = (await (await worker(new Request(metadataUrl!))).json()) as Record<string, unknown>;
    expect(metadata.resource).toBe(RESOURCE);
    expect(metadata.authorization_servers).toEqual([`${new URL(RESOURCE).origin}/api/auth`]);
  });

  it("refuses a token that isn't a valid signed token", async () => {
    const response = await worker(mcpRequest("tools/list", {}, "not-a-real-token"));
    expect(response.status).toBe(401);
  });

  it("refuses a valid token issued for a different server (the audience check)", async () => {
    const user = await signUpTestUser();
    const token = await accessToken({ sub: user.userId, org_id: user.orgId, aud: "https://other-server.example/mcp" });
    const response = await worker(mcpRequest("tools/list", {}, token));
    expect(response.status).toBe(401);
  });

  it("refuses an expired token", async () => {
    const user = await signUpTestUser();
    const past = Math.floor(Date.now() / 1000) - 3600;
    const token = await accessToken({ sub: user.userId, org_id: user.orgId, iat: past - 600, exp: past });
    const response = await worker(mcpRequest("tools/list", {}, token));
    expect(response.status).toBe(401);
  });

  it("refuses a signed token that carries no company", async () => {
    const user = await signUpTestUser();
    const token = await accessToken({ sub: user.userId, org_id: undefined });
    const response = await worker(mcpRequest("tools/list", {}, token));
    expect(response.status).toBe(401);
  });

  it("lets a signed-in member of the company through", async () => {
    const user = await signUpTestUser();
    const response = await worker(mcpRequest("tools/list", {}, user.token));
    expect(response.status).toBe(200);
  });

  it("refuses with 403 when the token names a company the user doesn't belong to", async () => {
    const alice = await signUpTestUser("Alice");
    const bob = await signUpTestUser("Bob");
    const token = await accessToken({ sub: alice.userId, org_id: bob.orgId });
    const response = await worker(mcpRequest("tools/list", {}, token));
    expect(response.status).toBe(403);
  });

  it("refuses with 403 on the next request after the user is removed from the company", async () => {
    const user = await signUpTestUser();
    expect((await worker(mcpRequest("tools/list", {}, user.token))).status).toBe(200);
    await removeMembership(user);
    // Same token, still unexpired: the membership table decides.
    expect((await worker(mcpRequest("tools/list", {}, user.token))).status).toBe(403);
  });
});

// A server with one tool that reports who is calling, wired exactly like src/index.ts:
// behind the real token check, with the factory reading the caller from authInfo.
function whoamiWorker(): (request: Request) => Promise<Response> {
  const handler = createMcpHandler(({ authInfo }) => {
    const caller = tenantContextFrom(authInfo);
    const server = new McpServer({ name: "whoami-test", version: "0.0.0" });
    server.registerTool("whoami", { description: "Who is calling", inputSchema: z.object({}) }, async () => ({
      content: [{ type: "text", text: JSON.stringify(caller) }],
    }));
    return server;
  });
  return protectMcp((request, authInfo) => handler.fetch(request, { authInfo }));
}

async function whoami(user: TestUser): Promise<Record<string, unknown>> {
  const response = await whoamiWorker()(mcpRequest("tools/call", { name: "whoami", arguments: {} }, user.token));
  expect(response.status).toBe(200);
  const body = (await response.json()) as { result: { content: { text: string }[] } };
  return JSON.parse(body.result.content[0]!.text) as Record<string, unknown>;
}

describe("the caller's identity in the tools", () => {
  let user: TestUser;
  beforeEach(async () => {
    user = await signUpTestUser();
  });

  it("is the user and company from the verified token, with their role from the membership table", async () => {
    expect(await whoami(user)).toEqual({
      userId: user.userId,
      orgId: user.orgId,
      role: "admin",
      // A new company is registered on the shared tier at sign-up (src/tenant/registry.ts).
      tier: "shared",
      database: "HYPERDRIVE",
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
  });

  it("gets a new request ID on every request, even with the same token", async () => {
    const first = await whoami(user);
    const second = await whoami(user);
    expect(first.requestId).not.toBe(second.requestId);
  });

  it("shows a role change on the very next request, with the same token", async () => {
    await setRole(user, "member");
    expect((await whoami(user)).role).toBe("member");
  });

  it("refuses a role this server doesn't use, rather than guessing what it allows", async () => {
    await setRole(user, "owner");
    const response = await whoamiWorker()(mcpRequest("tools/call", { name: "whoami", arguments: {} }, user.token));
    expect(response.status).toBe(403);
  });

  it("can't be changed by a tool argument", async () => {
    const other = await signUpTestUser("Mallory's target");
    const response = await whoamiWorker()(
      mcpRequest("tools/call", { name: "whoami", arguments: { orgId: other.orgId, userId: other.userId } }, user.token),
    );
    const body = (await response.json()) as { result?: { content: { text: string }[]; isError?: boolean } };
    // Either the extra arguments are rejected, or they are ignored: never used.
    const text = body.result?.content[0]?.text ?? "";
    expect(text).not.toContain(other.orgId);
    expect(text).not.toContain(other.userId);
  });
});
