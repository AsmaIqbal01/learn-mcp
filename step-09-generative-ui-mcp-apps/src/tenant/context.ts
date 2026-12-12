import { env } from "cloudflare:workers";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ROLES } from "../auth/options.js";
import { DatabaseBinding, readTenant, TIERS } from "./registry.js";
import { databaseFor, TenantDatabaseMissing } from "./router.js";

// The tenant context: who is calling, for which company, with what rights, on which
// tier. It is worked out once per request, in src/auth/protect.ts, before any MCP code
// runs, and handed to every tool, resource and prompt handler through the server
// factory (src/server.ts). Nothing in it ever comes from a tool argument, because the
// model writes those.
//
// - orgId: the company the user picked when they connected, from the signed token. A
//   token speaks for that one company for its whole life; to work in another company,
//   the user reconnects. There is no tool that switches it.
// - userId: the token's subject, checked by its signature.
// - role: the user's role in that company, read from the membership table on this
//   request, so a removal or a demotion takes effect on the very next call.
//   Membership decides which company's data a call may touch; the role decides what
//   the call may do there.
// - tier and database: which kind of database holds the company's data, and the
//   Hyperdrive binding that reaches it, from the tenants registry (./registry.ts). Tools
//   never read them; only the tenant router does (./router.ts, TENANCY.md).
// - requestId: one ID per request, for log lines and, later, for background work that
//   the request starts (TenantEnvelope in ./names.ts).

// Better Auth's IDs are letters and digits. Allowing only those (plus - and _) means an
// ID can never contain the ":" that separates the parts of a key or an object name, so
// one company's prefix can't be made to look like another's.
export const Id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

export const TenantContext = z.object({
  orgId: Id,
  userId: Id,
  role: z.enum(ROLES),
  tier: z.enum(TIERS),
  database: DatabaseBinding,
  requestId: z.uuid(),
});
export type TenantContext = z.infer<typeof TenantContext>;

// Why a request can't have a tenant context.
// - not_a_member: the user isn't (or is no longer) a member of the token's company.
// - not_registered: the company has no row in the tenants registry, so no database is
//   known for it. Refused rather than guessed (TENANCY.md).
// - database_missing: the registry names a Hyperdrive binding this Worker doesn't have
//   (cloudflare.config.ts is missing it). Refused, never sent to the shared database instead.
export type TenantRefusal = "not_a_member" | "not_registered" | "database_missing";

// Builds the context for a verified token's user and company. Returns a refusal, not a
// context, when the user is no longer a member of that company (or has a role this
// server doesn't use), so the caller can answer 403 before any tool runs.
export async function resolveTenantContext(
  userId: string,
  orgId: string,
): Promise<{ ok: true; ctx: TenantContext } | { ok: false; reason: TenantRefusal }> {
  // Membership first: someone who isn't a member learns nothing about the company,
  // not even whether it is registered.
  const role = await currentRole(userId, orgId);
  if (role === null) return { ok: false, reason: "not_a_member" };

  const tenant = await readTenant(orgId);
  if (tenant === null) return { ok: false, reason: "not_registered" };
  // Checked once here, so a missing database is a clear refusal before any tool runs,
  // not a failure halfway through one.
  try {
    databaseFor({ database: tenant.database_binding });
  } catch (error) {
    if (error instanceof TenantDatabaseMissing) return { ok: false, reason: "database_missing" };
    throw error;
  }

  const parsed = TenantContext.safeParse({
    orgId,
    userId,
    role,
    tier: tenant.tier,
    database: tenant.database_binding,
    requestId: crypto.randomUUID(),
  });
  // An ID in an unexpected shape fails closed, like a missing membership.
  return parsed.success ? { ok: true, ctx: parsed.data } : { ok: false, reason: "not_a_member" };
}

// Reads the role straight from D1 on every request. One indexed lookup, and it keeps
// the role out of the token, where it would go stale until the token expired.
async function currentRole(userId: string, orgId: string): Promise<TenantContext["role"] | null> {
  const row = await env.AUTH_DB.prepare(
    `select role from member where "userId" = ?1 and "organizationId" = ?2 limit 1`,
  )
    .bind(userId, orgId)
    .first<{ role: string }>();
  // Only roles this server knows. Anything else (for example Better Auth's "owner",
  // which we don't use) is refused rather than guessed at.
  const role = z.enum(ROLES).safeParse(row?.role);
  return role.success ? role.data : null;
}

// The key the context travels under, inside the SDK's AuthInfo.extra.
const CONTEXT_KEY = "stockroomTenant";

export function tenantContextExtra(ctx: TenantContext): NonNullable<AuthInfo["extra"]> {
  return { [CONTEXT_KEY]: ctx };
}

// Reads the context back out of the request's AuthInfo. It throws if there is none,
// which only happens if a request somehow reached the MCP server without passing the
// token check: failing closed is the safe answer.
export function tenantContextFrom(authInfo: AuthInfo | undefined): TenantContext {
  const parsed = TenantContext.safeParse(authInfo?.extra?.[CONTEXT_KEY]);
  if (!parsed.success) {
    throw new Error("No tenant context on this request. Every /mcp request must pass the token check.");
  }
  return parsed.data;
}
