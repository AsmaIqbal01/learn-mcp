import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import { auth } from "./auth/auth.js";
import { identityFrom } from "./auth/identity.js";
import { consentPage, signInPage } from "./auth/pages.js";
import { protectMcp, withMcpCors } from "./auth/protect.js";
import { createServer } from "./server.js";

const MCP_PATH = "/mcp";
const AUTH_PATH = "/api/auth/";

// Created once, when the Worker starts. This is safe because the handler holds no
// request data: it only remembers the factory, which it calls fresh for each request.
//
// When a tool creates or deletes a note, the server calls handler.notify, which sends
// notifications/resources/list_changed to every subscriptions/listen stream open on this
// handler. The handler keeps those streams in this copy of the Worker's memory, so a
// client listening on another copy isn't told; it still sees the change the next time it
// lists resources. Referring to handler inside the factory is fine: the factory only
// runs per request, long after this line has finished.
//
// The factory gets the request's authInfo, which the token check filled in, and builds
// that request's server for exactly that caller.
const handler = createMcpHandler(
  ({ authInfo }) => createServer(identityFrom(authInfo), () => handler.notify.resourcesChanged()),
  { route: MCP_PATH },
);

// /mcp behind the token check (src/auth/protect.ts). A request reaches the MCP handler
// only with a valid token and a current membership, and carries the caller's identity
// in authInfo. handler.fetch keeps the handler's own Host and Origin checks.
const protectedMcp = protectMcp((request, authInfo) => handler.fetch(request, { authInfo }));

// The discovery documents an AI app reads before it signs anyone in. Clients look for
// them at the root of the site, so they are served here rather than under /api/auth.
const authServerMetadata = oauthProviderAuthServerMetadata(auth);
const openIdConfig = oauthProviderOpenIdConfigMetadata(auth);

// Export an object with fetch, not the handler itself: Wrangler treats a function
// default export as a WorkerEntrypoint class.
export default {
  async fetch(request): Promise<Response> {
    const { pathname } = new URL(request.url);

    // The handler only answers its own route; checking it here makes the routing
    // visible and lets every other path return a helpful hint instead.
    if (pathname === MCP_PATH) {
      // A browser asks permission (a CORS preflight) before it sends the real request,
      // and that question never carries a token, so the handler answers it directly.
      if (request.method === "OPTIONS") return handler.fetch(request);
      return withMcpCors(await protectedMcp(request));
    }

    // Better Auth's own endpoints: sign-up, sign-in, authorize, token, consent,
    // client registration, the signing keys (jwks) and the rest.
    if (pathname.startsWith(AUTH_PATH)) {
      return auth.handler(request);
    }

    // RFC 9728 protected-resource metadata: "this resource is /mcp, and this is the
    // authorization server that issues tokens for it". The mcp() plugin builds it, and
    // the 401 from /mcp points clients here.
    //
    // These documents are public, so any site may read them (withPublicCors), which a
    // browser-based MCP client needs to discover where to sign in.
    if (pathname.startsWith("/.well-known/oauth-protected-resource")) {
      return withPublicCors(await auth.handler(request));
    }

    // RFC 8414 authorization-server metadata (and its OpenID Connect twin): where to
    // authorize, where to get tokens, which scopes exist, and that this server accepts
    // Client ID Metadata Documents and Dynamic Client Registration.
    if (pathname.startsWith("/.well-known/oauth-authorization-server")) {
      return withPublicCors(await authServerMetadata(request));
    }
    if (pathname.startsWith("/.well-known/openid-configuration")) {
      return withPublicCors(await openIdConfig(request));
    }

    // The pages the browser visits during sign-in (src/auth/pages.ts).
    if (pathname === "/sign-in" && request.method === "GET") return signInPage();
    if (pathname === "/consent" && request.method === "GET") return consentPage(request);

    return new Response(`This is an MCP server. Connect your MCP client to ${MCP_PATH}.\n`, {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  },
} satisfies ExportedHandler<Env>;

// Lets any site read a public document. Only for the discovery metadata: it holds
// nothing private, and the server reads no cookies to answer it.
function withPublicCors(response: Response): Response {
  const copy = new Response(response.body, response);
  copy.headers.set("access-control-allow-origin", "*");
  return copy;
}
