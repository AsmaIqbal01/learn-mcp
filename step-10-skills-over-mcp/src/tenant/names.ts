import { z } from "zod";
import { Id, type TenantContext } from "./context.js";

// Names built from the tenant context, never from tool input. Every KV key, Durable
// Object name and background message the server makes starts with the company, so
// nothing stored or sent for one company can be found or read as another's
// (book lesson 18.12). Later steps use them: KV from this step's settings cache,
// Durable Objects from step 11, queues, Workflows, tasks and events from step 12 on.

// One part of a key: letters, digits, and - _ . only. No ":", so a part can't forge a
// separator and make "org:A:x" read as another company's key, and nothing empty.
const KeyPart = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/);

// A Workers KV key scoped to the caller's company: org:<orgId>:<part>:<part>...
// tenantKey(ctx, "settings") gives "org:abc:settings".
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (parts.length === 0) throw new Error("tenantKey needs at least one part after the company.");
  for (const part of parts) {
    if (!KeyPart.safeParse(part).success) {
      throw new Error(`"${part}" can't be part of a key: use letters, digits, - _ and . only.`);
    }
  }
  return ["org", Id.parse(ctx.orgId), ...parts].join(":");
}

// The name of the caller's own Durable Object: org:<orgId>:user:<userId>. One object
// per person per company, so the same person in two companies gets two objects.
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">): string {
  return `org:${Id.parse(ctx.orgId)}:user:${Id.parse(ctx.userId)}`;
}

// What every queue message, Workflow run, task and event carries, so the code that
// handles it later knows whose work it is. The handler re-checks the user's membership
// and role before it touches data, because they may have changed since the request.
export const TenantEnvelope = z.object({
  orgId: Id,
  userId: Id,
  requestId: z.uuid(),
});
export type TenantEnvelope = z.infer<typeof TenantEnvelope>;

// The envelope for work this request starts. The role and tier are left out on purpose:
// they must be read fresh when the work runs, not trusted from when it was queued.
export function tenantEnvelope(ctx: Pick<TenantContext, "orgId" | "userId" | "requestId">): TenantEnvelope {
  return TenantEnvelope.parse({ orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId });
}
