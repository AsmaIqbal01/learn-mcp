import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource } from "../src/auth/cimd-fetch.js";
import { accessToken, signUpTestUser } from "./auth.js";
import { mcpRequest } from "./mcp.js";

// The security review's findings, each pinned by a test so it can't quietly come back.

const BASE = env.BETTER_AUTH_URL;
const worker = (input: string | Request, init?: RequestInit) =>
  exports.default.fetch(typeof input === "string" ? new Request(new URL(input, BASE), init) : input);

afterEach(() => vi.restoreAllMocks());

// A fresh address per test, so rate-limit counters from one test never touch another.
function newIp(): string {
  return `203.0.113.${Math.floor(Math.random() * 250) + 1}`;
}

function signIn(ip: string, extraHeaders: Record<string, string> = {}) {
  return worker("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": ip, ...extraHeaders },
    body: JSON.stringify({ email: "nobody@example.test", password: "wrong-password-0123" }),
  });
}

describe("token validation", () => {
  it("refuses the session JWT from /api/auth/token, which is not an access token for /mcp", async () => {
    const ip = newIp();
    const signUp = await worker("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": ip },
      body: JSON.stringify({ name: "Session", email: `${crypto.randomUUID()}@example.test`, password: "test-password-0123" }),
    });
    const cookie = signUp.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const { token } = (await (await worker("/api/auth/token", { headers: { cookie, "cf-connecting-ip": ip } })).json()) as {
      token: string;
    };
    expect(token.split(".")).toHaveLength(3);
    expect((await worker(mcpRequest("tools/list", {}, token))).status).toBe(401);
  });

  it("refuses a token whose audience is the app rather than this server (an ID token)", async () => {
    const user = await signUpTestUser();
    const idToken = await accessToken({ sub: user.userId, org_id: user.orgId, aud: "vitest-client" });
    expect((await worker(mcpRequest("tools/list", {}, idToken))).status).toBe(401);
  });

  it("refuses a token signed with a key that isn't ours", async () => {
    const user = await signUpTestUser();
    const good = await accessToken({ sub: user.userId, org_id: user.orgId });
    const [header, payload] = good.split(".");
    const forged = `${header}.${payload}.${"A".repeat(86)}`;
    expect((await worker(mcpRequest("tools/list", {}, forged))).status).toBe(401);
  });

  it("asks the client to sign in again when a valid token lacks the company", async () => {
    const user = await signUpTestUser();
    const token = await accessToken({ sub: user.userId, org_id: undefined });
    const response = await worker(mcpRequest("tools/list", {}, token));
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain('error="invalid_token"');
    expect(challenge).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
  });
});

describe("rate limiting on sign-in", () => {
  it("stops a fourth attempt within 10 seconds from the same address", async () => {
    const ip = newIp();
    for (let attempt = 0; attempt < 3; attempt++) expect((await signIn(ip)).status).toBe(401);
    expect((await signIn(ip)).status).toBe(429);
  });

  it("can't be dodged by sending a different X-Forwarded-For on each attempt", async () => {
    const ip = newIp();
    for (let attempt = 0; attempt < 3; attempt++) await signIn(ip, { "x-forwarded-for": `198.51.100.${attempt}` });
    expect((await signIn(ip, { "x-forwarded-for": "198.51.100.99" })).status).toBe(429);
  });
});

describe("CORS", () => {
  it("answers a browser's preflight for /mcp, which carries no token", async () => {
    const response = await worker("/mcp", {
      method: "OPTIONS",
      headers: { host: "localhost", origin: "http://localhost:6274", "access-control-request-method": "POST" },
    });
    expect(response.status).toBeLessThan(300);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("lets a browser client read the 401 and its sign-in challenge", async () => {
    const response = await worker(mcpRequest("tools/list", {}, undefined));
    expect(response.status).toBe(401);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-expose-headers")).toContain("WWW-Authenticate");
  });

  it("gives no CORS access to the cookie-based auth endpoints", async () => {
    const response = await worker("/api/auth/get-session", { headers: { origin: "https://evil.example" } });
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });
});

// Runs the start of an OAuth flow, as an AI app and a browser would, up to the consent page.
async function consentUrlFor(clientName: string, redirectUri: string): Promise<URL> {
  const ip = newIp();
  const registered = (await (
    await worker("/api/auth/oauth2/register", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": ip },
      body: JSON.stringify({ client_name: clientName, redirect_uris: [redirectUri], token_endpoint_auth_method: "none" }),
    })
  ).json()) as { client_id: string };

  const authorize = new URL("/api/auth/oauth2/authorize", BASE);
  for (const [key, value] of Object.entries({
    response_type: "code",
    client_id: registered.client_id,
    redirect_uri: redirectUri,
    scope: "openid offline_access",
    state: "s",
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
    resource: `${BASE}/mcp`,
  })) {
    authorize.searchParams.set(key, value);
  }
  const toSignIn = (await (
    await worker(authorize.toString(), { headers: { accept: "application/json", "cf-connecting-ip": ip } })
  ).json()) as { url: string };
  const signInParams = new URL(toSignIn.url, BASE).searchParams;
  const signedNames = new Set(signInParams.getAll("ba_param"));
  const oauthQuery = new URLSearchParams(
    [...signInParams].filter(([key]) => key === "sig" || key === "ba_param" || signedNames.has(key)),
  ).toString();

  const signedUp = (await (
    await worker("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", origin: BASE, "cf-connecting-ip": ip },
      body: JSON.stringify({
        name: "Consent",
        email: `${crypto.randomUUID()}@example.test`,
        password: "test-password-0123",
        oauth_query: oauthQuery,
      }),
    })
  ).json()) as { url: string };
  const consent = new URL(signedUp.url, BASE);
  expect(consent.pathname).toBe("/consent");
  return consent;
}

describe("the consent page", () => {
  it("shows the app's self-chosen name as text, says it isn't checked, and names where the code goes", async () => {
    const consent = await consentUrlFor("<img src=x onerror=alert(1)>Claude", "https://attacker.example/callback");
    const html = await (await worker(consent.toString())).text();
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&#60;img src=x onerror=alert(1)&#62;Claude");
    expect(html).toContain("hasn't been checked");
    expect(html).toContain("<strong>attacker.example</strong>");
  });

  it("refuses a consent link whose signed values were edited", async () => {
    const consent = await consentUrlFor("Honest app", "https://honest.example/callback");
    consent.searchParams.set("redirect_uri", "https://attacker.example/callback");
    expect((await worker(consent.toString())).status).toBe(400);
  });

  it("refuses a consent link with no signature", async () => {
    expect((await worker("/consent?client_id=anything")).status).toBe(400);
  });
});

describe("fetching Client ID Metadata Documents", () => {
  const CLIENT_ID = "https://app.cimd-test.net/client.json";
  const document = {
    client_id: CLIENT_ID,
    client_name: "CIMD test app",
    redirect_uris: ["https://app.cimd-test.net/callback"],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code"],
    response_types: ["code"],
  };

  function authorizeAs(clientId: string) {
    const url = new URL("/api/auth/oauth2/authorize", BASE);
    for (const [key, value] of Object.entries({
      response_type: "code",
      client_id: clientId,
      redirect_uri: document.redirect_uris[0]!,
      scope: "openid",
      state: "s",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
      resource: `${BASE}/mcp`,
    })) {
      url.searchParams.set(key, value);
    }
    return worker(url.toString(), { headers: { accept: "application/json", "cf-connecting-ip": newIp() } });
  }

  for (const status of [301, 302, 303, 307, 308]) {
    it(`returns a ${status} to the plugin instead of following it`, async () => {
      const upstream = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(new Response(null, { status, headers: { location: "https://elsewhere.example/" } }));
      const response = await fetchClientMetadataResource(CLIENT_ID);
      expect(response.status).toBe(status);
      expect(upstream).toHaveBeenCalledWith(CLIENT_ID, expect.objectContaining({ redirect: "manual" }));
    });
  }

  it("passes a 304 Not Modified through for the plugin's revalidation", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 304 }));
    expect((await fetchClientMetadataResource(CLIENT_ID, { headers: { "if-none-match": '"v1"' } })).status).toBe(304);
  });

  it("refuses a client whose metadata URL redirects somewhere else", async () => {
    const upstream = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        async () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/client.json" } }),
      );
    const response = await authorizeAs("https://redirecting.cimd-test.net/client.json");
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "invalid_client",
      error_description: "Metadata document fetch returned HTTP 302",
    });
    // Asked once, and the redirect's target was never fetched.
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("accepts a valid document, then keeps the client when a revalidation answers 304", async () => {
    // Each Response is built when the stub is called, inside the request that reads it:
    // the Workers runtime won't let one request read a body another request created.
    const upstream = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(async () =>
        Response.json(document, { headers: { etag: '"v1"', "cache-control": "max-age=0" } }),
      );
    expect((await authorizeAs(CLIENT_ID)).status).toBe(200);

    upstream.mockImplementationOnce(async () => new Response(null, { status: 304, headers: { etag: '"v1"' } }));
    expect((await authorizeAs(CLIENT_ID)).status).toBe(200);
    // The second fetch was a revalidation: it sent the ETag back.
    expect(new Headers(upstream.mock.calls[1]?.[1]?.headers).get("if-none-match")).toBe('"v1"');
  });
});
