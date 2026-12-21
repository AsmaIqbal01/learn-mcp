import { env } from "cloudflare:workers";
import { z } from "zod";
import type { TenantContext } from "../tenant/context.js";
import { auth } from "./auth.js";
import { ROLES, type Role } from "./options.js";

// A company's life (book lesson 18.14): which companies a person belongs to, inviting
// someone, removing someone. The company is always the caller's own, from the tenant
// context, and the people are named by email, never by an ID the model could guess.
//
// Writes go through Better Auth's own database adapter, the same layer its organization
// plugin uses. Its HTTP endpoints (organization/invite-member and the rest) expect a
// signed-in browser session, not the connector's OAuth token, so the tools can't call
// them; they check the caller's role themselves instead. The invitee accepts with the
// plugin's own endpoint, on a signed-in page of this server (/accept-invitation).

// How long an invitation stays open: the organization plugin's own default, 48 hours.
const INVITATION_HOURS = 48;

export const MyCompany = z.object({
  name: z.string(),
  role: z.enum(ROLES),
  current: z.boolean().describe("True for the company this connection is working in."),
});
export type MyCompany = z.infer<typeof MyCompany>;

// Every company the caller belongs to. Names and roles only: the caller sees nothing
// about the other companies beyond the fact that they are a member.
export async function listMyCompanies(ctx: Pick<TenantContext, "orgId" | "userId">): Promise<MyCompany[]> {
  const { results } = await env.AUTH_DB.prepare(
    `select o.id, o.name, m.role from member m join organization o on o.id = m."organizationId"
      where m."userId" = ?1 order by o.name, o.id`,
  )
    .bind(ctx.userId)
    .all<{ id: string; name: string; role: string }>();
  return results.flatMap((row) => {
    const parsed = MyCompany.safeParse({ name: row.name, role: row.role, current: row.id === ctx.orgId });
    return parsed.success ? [parsed.data] : [];
  });
}

export type InviteResult =
  | { ok: true; invitationId: string; email: string; role: Role; expiresAt: string; reused: boolean }
  | { ok: false; reason: "already_member" };

// Creates an invitation to the caller's company, or hands back the one still open for
// the same email, so asking twice doesn't leave two links in circulation.
export async function inviteMember(
  ctx: Pick<TenantContext, "orgId" | "userId">,
  email: string,
  role: Role,
): Promise<InviteResult> {
  const { adapter } = await auth.$context;

  const user = await adapter.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: email }] });
  if (user) {
    const member = await adapter.findOne({
      model: "member",
      where: [
        { field: "organizationId", value: ctx.orgId },
        { field: "userId", value: user.id },
      ],
    });
    if (member) return { ok: false, reason: "already_member" };
  }

  const open = await adapter.findMany<{ id: string; role: string; expiresAt: Date }>({
    model: "invitation",
    where: [
      { field: "organizationId", value: ctx.orgId },
      { field: "email", value: email },
      { field: "status", value: "pending" },
    ],
  });
  const stillOpen = open.find((invitation) => new Date(invitation.expiresAt) > new Date() && invitation.role === role);
  if (stillOpen) {
    return {
      ok: true,
      invitationId: stillOpen.id,
      email,
      role,
      expiresAt: new Date(stillOpen.expiresAt).toISOString(),
      reused: true,
    };
  }

  const expiresAt = new Date(Date.now() + INVITATION_HOURS * 3600 * 1000);
  const invitation = await adapter.create<{ id: string }>({
    model: "invitation",
    data: {
      organizationId: ctx.orgId,
      email,
      role,
      status: "pending",
      expiresAt,
      createdAt: new Date(),
      inviterId: ctx.userId,
    },
  });
  return { ok: true, invitationId: invitation.id, email, role, expiresAt: expiresAt.toISOString(), reused: false };
}

export type RemoveResult =
  | { ok: true; email: string; role: Role }
  | { ok: false; reason: "not_a_member" | "self" };

// Removes someone from the caller's company. Their next /mcp call is refused, because
// the token check reads the membership table on every request (src/tenant/context.ts).
// Their consents and refresh tokens for this company go too, so their AI app can't get a
// new token for it (book field guide F9); their other companies are untouched.
export async function removeMember(ctx: Pick<TenantContext, "orgId" | "userId">, email: string): Promise<RemoveResult> {
  const { adapter } = await auth.$context;

  const user = await adapter.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: email }] });
  const member = user
    ? await adapter.findOne<{ id: string; role: string }>({
        model: "member",
        where: [
          { field: "organizationId", value: ctx.orgId },
          { field: "userId", value: user.id },
        ],
      })
    : null;
  // The same answer whether the email has no account at all or isn't in this company, so
  // the tool can't be used to find out who has an account on the server.
  if (!user || !member) return { ok: false, reason: "not_a_member" };
  // Removing yourself would also end your own admin rights mid-conversation; another
  // admin does it instead.
  if (user.id === ctx.userId) return { ok: false, reason: "self" };

  // No "last admin" check is needed: the caller is an admin and can't remove themselves,
  // so at least one admin always remains.
  const role = z.enum(ROLES).safeParse(member.role);

  await adapter.delete({ model: "member", where: [{ field: "id", value: member.id }] });
  for (const model of ["oauthConsent", "oauthRefreshToken", "oauthAccessToken"]) {
    await adapter.deleteMany({
      model,
      where: [
        { field: "userId", value: user.id },
        { field: "referenceId", value: ctx.orgId },
      ],
    });
  }
  return { ok: true, email, role: role.success ? role.data : "member" };
}
