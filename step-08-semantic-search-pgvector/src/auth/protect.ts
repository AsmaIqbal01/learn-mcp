import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { auth } from "./auth.js";
import { resolveTenantContext, tenantContextExtra } from "../tenant/context.js";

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
// 3. The tenant context (src/tenant/context.ts): the user's current membership and role
//    in that company, read from the membership table now, not from the token. Someone
//    removed from a company is refused on their next request, even though their token
//    hasn't expired yet.
//
// The context is passed on in authInfo. The MCP handler's factory reads it with
// tenantContextFrom(authInfo) and builds that request's server for this one caller.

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

      let tenant;
      try {
        tenant = await resolveTenantContext(userId, orgId);
      } catch (error) {
        // The membership or the registry couldn't be read (a database unreachable). Not
        // the caller's fault, and nothing was decided: say so, and log only the kind.
        console.error(JSON.stringify({ event: "tenant_context_failure", name: (error as Error)?.name ?? "unknown" }));
        return refuse(503, "This server can't check your company just now. Try again in a moment.");
      }
      if (!tenant.ok) {
        switch (tenant.reason) {
          case "not_a_member":
            return refuse(403, "You are not a member of this company any more, so this server can't act for you in it.");
          case "not_registered":
            return refuse(
              403,
              "Your company isn't set up on this server yet, so it has no database. Ask the server's operator to register it.",
            );
          case "database_missing":
            // The server's own setup is wrong, not the caller's request.
            console.error(JSON.stringify({ event: "tenant_database_missing", orgId }));
            return refuse(503, "Your company's database isn't connected to this server right now. Ask the server's operator.");
        }
      }

      const authInfo: AuthInfo = {
        token: bearerToken(request),
        clientId,
        scopes: scope ? scope.split(" ") : [],
        ...(exp !== undefined && { expiresAt: exp }),
        resource: new URL(RESOURCE),
        extra: tenantContextExtra(tenant.ctx),
      };
      return forward(request, authInfo);
    },
    { issuer: ISSUER, resource: RESOURCE },
  );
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
function refuse(status: 401 | 403 | 503, message: string): Response {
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
