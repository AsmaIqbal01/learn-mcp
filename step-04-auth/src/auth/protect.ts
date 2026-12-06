import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { auth } from "./auth.js";
import { type Identity, identityExtra } from "./identity.js";
import { ROLES } from "./options.js";

// The gate in front of /mcp. Every request passes through here before the MCP server
// sees it, in three checks:
//
// 1. A valid token (requireMcpAuth, from Better Auth's MCP package). It checks the
//    token's signature against our own signing keys, the issuer, the expiry, and the
//    audience: the token must have been issued for this server's /mcp. With no token,
//    or a bad one, the client gets 401 with a WWW-Authenticate header naming our
//    protected-resource metadata, which is how Claude and ChatGPT find out where to
//    sign the user in (book lesson 18.3).
// 2. The claims we need, in the shape we expect (TokenClaims below).
// 3. The user's current role in that company, read from the membership table now, not
//    from the token. Someone removed from a company is refused on their next request,
//    even though their token hasn't expired yet.
//
// The result is an Identity, passed on in authInfo. The MCP handler's factory reads it
// with identityFrom(authInfo) and builds that request's server for this one caller.

// Issuer and audience are pinned explicitly rather than derived from the request, so a
// request can't steer which issuer or audience we accept.
const ISSUER = `${env.BETTER_AUTH_URL}/api/auth`;
const RESOURCE = `${env.BETTER_AUTH_URL}/mcp`;

// What a token must carry once its signature has been checked. org_id is added by
// customAccessTokenClaims in options.ts; azp is the client the token was issued to.
const TokenClaims = z.object({
  sub: z.string().min(1),
  org_id: z.string().min(1),
  azp: z.string().min(1),
  scope: z.string().optional(),
  exp: z.number().optional(),
});

type McpForward = (request: Request, authInfo: AuthInfo) => Promise<Response>;

export function protectMcp(forward: McpForward): (request: Request) => Promise<Response> {
  return requireMcpAuth(
    auth,
    async (request, verifiedClaims) => {
      const claims = TokenClaims.safeParse(verifiedClaims);
      if (!claims.success) {
        // Signed by us but missing what we need, for example a token issued before
        // org_id was added. Signing in again issues a complete one.
        return refuse(401, "This access token is missing your company. Reconnect the server to sign in again.");
      }
      const { sub: userId, org_id: orgId, azp: clientId, scope, exp } = claims.data;

      const role = await currentRole(userId, orgId);
      if (role === null) {
        return refuse(403, "You are not a member of this company any more, so this server can't act for you in it.");
      }

      const identity: Identity = { userId, orgId, role };
      const authInfo: AuthInfo = {
        token: bearerToken(request),
        clientId,
        scopes: scope ? scope.split(" ") : [],
        ...(exp !== undefined && { expiresAt: exp }),
        resource: new URL(RESOURCE),
        extra: identityExtra(identity),
      };
      return forward(request, authInfo);
    },
    { issuer: ISSUER, resource: RESOURCE },
  );
}

// Reads the role straight from D1 on every request. One indexed lookup, and it keeps
// the role out of the token, where it would go stale until the token expired.
async function currentRole(userId: string, orgId: string): Promise<Identity["role"] | null> {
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

function bearerToken(request: Request): string {
  const header = request.headers.get("authorization") ?? "";
  return header.replace(/^(Bearer|DPoP)\s+/i, "");
}

// A JSON-RPC error with the right HTTP status, so both the client app and the model get
// a clear reason. No id: the request was refused before it was read.
//
// A 401 also carries the same WWW-Authenticate challenge requireMcpAuth sends, with
// error="invalid_token": without it a client has no standard signal to sign the user in
// again, and the connector just stays broken.
function refuse(status: 401 | 403, message: string): Response {
  const headers = new Headers(MCP_CORS_HEADERS);
  if (status === 401) {
    headers.set(
      "www-authenticate",
      `Bearer error="invalid_token", resource_metadata="${env.BETTER_AUTH_URL}/.well-known/oauth-protected-resource/mcp"`,
    );
  }
  return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message } }, { status, headers });
}

// CORS for /mcp answers, including refusals, so an MCP client running in a browser (the
// MCP Inspector, for one) can read the 401 and start signing in. Allowing any origin is
// safe here because /mcp never uses cookies: a request only acts for someone if it
// carries their token, and another site can't read a token it doesn't have. The Better
// Auth endpoints get no CORS at all, because they do use cookies.
export const MCP_CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-expose-headers": "WWW-Authenticate, mcp-session-id",
};

// requireMcpAuth's own 401 and 403 answers carry no Access-Control-Allow-Origin, so add it.
export function withMcpCors(response: Response): Response {
  if (response.headers.has("access-control-allow-origin")) return response;
  const copy = new Response(response.body, response);
  for (const [name, value] of Object.entries(MCP_CORS_HEADERS)) copy.headers.set(name, value);
  return copy;
}
