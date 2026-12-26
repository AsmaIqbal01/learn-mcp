import { env } from "cloudflare:workers";
import { auth } from "../src/auth/auth.js";

// Test users and their access tokens.
//
// A test user signs up through Better Auth itself, so the same session hook as in
// production gives them a personal company with the admin role. Their token is signed by
// Better Auth's own JWT plugin with the server's own keys, so /mcp checks it exactly as it
// checks a token issued to Claude or ChatGPT; only the browser part of the flow is skipped.

export const ISSUER = `${env.BETTER_AUTH_URL}/api/auth`;
export const RESOURCE = `${env.BETTER_AUTH_URL}/mcp`;

export interface TestUser {
  userId: string;
  orgId: string;
  token: string;
}

export async function signUpTestUser(name = "Test User"): Promise<TestUser> {
  const email = `${crypto.randomUUID()}@example.test`;
  const { user } = await auth.api.signUpEmail({
    body: { name, email, password: "test-password-0123" },
  });
  const membership = await env.AUTH_DB.prepare(`select "organizationId" from member where "userId" = ?1`)
    .bind(user.id)
    .first<{ organizationId: string }>();
  if (!membership) throw new Error("Sign-up didn't create a personal company.");
  const orgId = membership.organizationId;
  return { userId: user.id, orgId, token: await accessToken({ sub: user.id, org_id: orgId }) };
}

// A second person in an existing company, with the member role, and a token for that
// company (as if they had chosen it when connecting). There is no invite flow yet, so
// the test writes the membership row directly.
export async function addMemberTo(company: TestUser, name = "Member"): Promise<TestUser> {
  const user = await signUpTestUser(name);
  await env.AUTH_DB.prepare(
    `insert into member (id, "organizationId", "userId", role, "createdAt") values (?1, ?2, ?3, 'member', ?4)`,
  )
    .bind(crypto.randomUUID(), company.orgId, user.userId, new Date().toISOString())
    .run();
  return {
    userId: user.userId,
    orgId: company.orgId,
    token: await accessToken({ sub: user.userId, org_id: company.orgId }),
  };
}

// A signed access token like the ones the OAuth flow issues. Override any claim to test
// a bad one (another audience, an expired token, someone else's company).
export async function accessToken(claims: Record<string, unknown>): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const { token } = await auth.api.signJWT({
    body: {
      payload: {
        iss: ISSUER,
        aud: RESOURCE,
        azp: "vitest-client",
        scope: "openid offline_access",
        iat: now,
        exp: now + 600,
        ...claims,
      },
    },
  });
  return token;
}

export async function setRole(user: TestUser, role: string): Promise<void> {
  await env.AUTH_DB.prepare(`update member set role = ?1 where "userId" = ?2 and "organizationId" = ?3`)
    .bind(role, user.userId, user.orgId)
    .run();
}

export async function removeMembership(user: TestUser): Promise<void> {
  await env.AUTH_DB.prepare(`delete from member where "userId" = ?1 and "organizationId" = ?2`)
    .bind(user.userId, user.orgId)
    .run();
}

// A user with a chosen email address, and the cookie of their browser session, for the
// pages and the organization plugin's own endpoints, which use the session, not a token.
export async function signUpWithEmail(name: string, email: string): Promise<TestUser & { cookie: string }> {
  const { headers } = await auth.api.signUpEmail({
    body: { name, email, password: "test-password-0123" },
    returnHeaders: true,
  });
  const cookie = headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
  const user = await env.AUTH_DB.prepare(`select id from "user" where email = ?1`).bind(email.toLowerCase()).first<{ id: string }>();
  const membership = await env.AUTH_DB.prepare(`select "organizationId" from member where "userId" = ?1`)
    .bind(user!.id)
    .first<{ organizationId: string }>();
  const orgId = membership!.organizationId;
  return { userId: user!.id, orgId, cookie, token: await accessToken({ sub: user!.id, org_id: orgId }) };
}

// A token for the same person in another company they belong to, as if they had chosen
// it on the company picker when connecting.
export async function tokenFor(user: Pick<TestUser, "userId">, orgId: string): Promise<TestUser> {
  return { userId: user.userId, orgId, token: await accessToken({ sub: user.userId, org_id: orgId }) };
}
