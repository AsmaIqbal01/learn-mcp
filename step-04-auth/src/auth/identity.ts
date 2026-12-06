import type { AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ROLES } from "./options.js";

// Who is calling. The server works this out once per request in src/auth/protect.ts,
// before any MCP code runs:
// - userId: the token's subject, checked by its signature;
// - orgId: the company chosen when the user connected, also from the signed token;
// - role: the user's role in that company, read from the membership table on this
//   request, so a removal or demotion takes effect on the very next call.
// Nothing here ever comes from a tool argument, because the model writes those.

// Better Auth's IDs are letters and digits. Allowing only those (plus - and _) means an
// ID can never contain the ":" that separates the parts of a KV key, so one user's
// prefix can't be made to look like another's.
const Id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

export const Identity = z.object({
  userId: Id,
  orgId: Id,
  role: z.enum(ROLES),
});
export type Identity = z.infer<typeof Identity>;

// The key the identity travels under, inside the SDK's AuthInfo.extra.
const IDENTITY_KEY = "stockroomIdentity";

export function identityExtra(identity: Identity): NonNullable<AuthInfo["extra"]> {
  return { [IDENTITY_KEY]: identity };
}

// Reads the identity back out of the request's AuthInfo. The MCP handler hands AuthInfo
// to the server factory (src/index.ts), which builds that request's server for this one
// caller. It throws if there is no identity, which only happens if a request somehow
// reached the MCP server without passing the token check: failing closed is the safe answer.
export function identityFrom(authInfo: AuthInfo | undefined): Identity {
  const parsed = Identity.safeParse(authInfo?.extra?.[IDENTITY_KEY]);
  if (!parsed.success) {
    throw new Error("No verified identity on this request. Every /mcp request must pass the token check.");
  }
  return parsed.data;
}
