import { env } from "cloudflare:workers";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { auth } from "./auth.js";

// The two pages a person sees while connecting this server from Claude or ChatGPT:
// sign in (or create an account), then approve the app. Each is one HTML page with a
// small script that calls Better Auth's own endpoints, so there's no frontend framework.
//
// How the OAuth request survives the trip: Better Auth sends the browser here with the
// original authorization request in the query string, signed with BETTER_AUTH_SECRET.
// The page sends that signed query back as oauth_query when the user signs in or
// approves, Better Auth checks the signature and carries on with the same request,
// and its answer says where to send the browser next (eventually the AI app's
// redirect URI, with the authorization code).

// Picks out exactly the signed parameters, the same way Better Auth's own browser
// client does (buildSignedOAuthQuery), and returns undefined outside an OAuth flow.
const SIGNED_QUERY_SCRIPT = `
function signedOAuthQuery() {
  const params = new URLSearchParams(location.search);
  if (!params.has("sig")) return undefined;
  const signed = new Set(params.getAll("ba_param"));
  const out = new URLSearchParams();
  for (const [key, value] of params) {
    if (key === "sig" || key === "ba_param" || signed.has(key)) out.append(key, value);
  }
  return out.toString();
}
async function post(path, body) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ ...body, oauth_query: signedOAuthQuery() }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.error_description || "Something went wrong. Try again.");
  return data;
}
function showError(error) {
  document.getElementById("error").textContent = error.message;
}
`;

const SIGN_IN_SCRIPT = `
const form = document.getElementById("form");
const nameRow = document.getElementById("name-row");
const toggle = document.getElementById("toggle");
let creating = false;
toggle.addEventListener("click", () => {
  creating = !creating;
  nameRow.hidden = !creating;
  document.getElementById("submit").textContent = creating ? "Create account" : "Sign in";
  toggle.textContent = creating ? "I already have an account" : "Create an account";
});
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(form);
  try {
    const result = creating
      ? await post("/api/auth/sign-up/email", { name: data.get("name"), email: data.get("email"), password: data.get("password") })
      : await post("/api/auth/sign-in/email", { email: data.get("email"), password: data.get("password") });
    afterSignIn(result);
  } catch (error) { showError(error); }
});
`;

// What the sign-in page does next: inside an OAuth flow Better Auth says where to go
// (the company picker or the consent page); outside one there's nowhere to go.
const AFTER_SIGN_IN_OAUTH = `
function afterSignIn(result) {
  if (result.url) location.href = result.url;
  else document.getElementById("error").textContent = "You're signed in. Go back to your AI app to finish connecting.";
}
`;

// The consent page's text is built on the server (consentPage below), so the script only
// sends the decision.
const CONSENT_SCRIPT = `
async function decide(accept) {
  try {
    const result = await post("/api/auth/oauth2/consent", { accept });
    if (result.url) location.href = result.url;
  } catch (error) { showError(error); }
}
document.getElementById("allow").addEventListener("click", () => decide(true));
document.getElementById("deny").addEventListener("click", () => decide(false));
`;

const STYLE = `
body { font-family: system-ui, sans-serif; max-width: 26rem; margin: 4rem auto; padding: 0 1rem; color: #1f2328; }
@media (prefers-color-scheme: dark) { body { background: #0d1117; color: #e6edf3; } }
h1 { font-size: 1.4rem; } label { display: block; margin: .8rem 0 .2rem; }
input { width: 100%; padding: .5rem; box-sizing: border-box; font: inherit; }
button { margin-top: 1rem; padding: .55rem 1rem; font: inherit; cursor: pointer; }
.link { background: none; border: none; color: inherit; text-decoration: underline; padding: 0; }
#error { color: #cf222e; min-height: 1.2em; } code { word-break: break-all; }
`;

function page(title: string, body: string, script: string, status = 200, data: Record<string, string> = {}): Response {
  // A fresh nonce per response: the Content-Security-Policy below lets only scripts
  // carrying it run, so injected script can't, and frame-ancestors 'none' stops another
  // site from framing the page to trick someone into clicking Allow.
  const nonce = crypto.randomUUID();
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Stockroom</title>
<style>${STYLE}</style>
</head>
<body${Object.entries(data).map(([key, value]) => ` data-${key}="${escapeHtml(value)}"`).join("")}>
${body}
<p id="error" role="alert"></p>
<script nonce="${nonce}">${SIGNED_QUERY_SCRIPT}${script}</script>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": [
        "default-src 'none'",
        `script-src 'nonce-${nonce}'`,
        "style-src 'unsafe-inline'",
        "connect-src 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        "base-uri 'none'",
      ].join("; "),
      "referrer-policy": "no-referrer",
    },
  });
}

const SIGN_IN_FORM = `<form id="form">
  <div id="name-row" hidden><label for="name">Your name</label><input id="name" name="name" autocomplete="name"></div>
  <label for="email">Email</label><input id="email" name="email" type="email" required autocomplete="email">
  <label for="password">Password (at least 12 characters)</label>
  <input id="password" name="password" type="password" required minlength="12" autocomplete="current-password">
  <button id="submit" type="submit">Sign in</button>
</form>
<p><button id="toggle" class="link" type="button">Create an account</button></p>`;

export function signInPage(): Response {
  return page("Sign in", `<h1>Sign in to Stockroom</h1>\n${SIGN_IN_FORM}`, AFTER_SIGN_IN_OAUTH + SIGN_IN_SCRIPT);
}

// --- Choosing a company (step 7) ---
//
// Shown after sign-in to someone who belongs to more than one company (postLogin in
// options.ts). Each button makes that company the session's active one with the
// organization plugin's own endpoint, which checks the membership, then resumes the
// OAuth flow; Better Auth checks the choice again (shouldRedirect) before consent.
const CHOOSE_SCRIPT = `
async function postJson(path, body) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || "Something went wrong. Try again.");
  return data;
}
for (const button of document.querySelectorAll("button[data-org]")) {
  button.addEventListener("click", async () => {
    try {
      await postJson("/api/auth/organization/set-active", { organizationId: button.dataset.org });
      const result = await post("/api/auth/oauth2/continue", { postLogin: true });
      if (result.url) location.href = result.url;
    } catch (error) { showError(error); }
  });
}
`;

export async function chooseCompanyPage(request: Request): Promise<Response> {
  const signed = signedOAuthQuery(new URL(request.url).searchParams);
  const { secret } = await auth.$context;
  if (signed === undefined || !(await verifyOAuthQueryParams(signed, secret))) {
    return page("Link not valid", "<h1>This sign-in link isn't valid any more</h1><p>Go back to your AI app and connect again.</p>", "", 400);
  }
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return page("Sign in first", "<h1>Your sign-in has ended</h1><p>Go back to your AI app and connect again.</p>", "", 401);
  }
  const { results } = await env.AUTH_DB.prepare(
    `select o.id, o.name, m.role from member m join organization o on o.id = m."organizationId"
      where m."userId" = ?1 order by o.name, o.id`,
  )
    .bind(session.user.id)
    .all<{ id: string; name: string; role: string }>();
  const buttons = results
    .map((c) => `<p><button type="button" data-org="${escapeHtml(c.id)}">${escapeHtml(c.name)}</button> <small>${escapeHtml(c.role)}</small></p>`)
    .join("\n");
  return page(
    "Choose a company",
    `<h1>Which company is this connection for?</h1>
<p>You belong to more than one company. Your AI app will work in the one you choose, and only that one.
To work in another later, disconnect and connect again.</p>
${buttons}`,
    CHOOSE_SCRIPT,
  );
}

// --- Accepting an invitation (step 7) ---
//
// The link invite_member hands to an admin: /accept-invitation?id=<invitation ID>. The
// person signs in (or creates an account) with the invited email, then accepts with the
// organization plugin's own endpoint, which checks that the invitation is still open and
// that the signed-in email matches it. The server sends no email, so emails are not
// verified: the unguessable link plus the matching email is the check (TENANCY.md).
const ACCEPT_SCRIPT = `
document.getElementById("accept")?.addEventListener("click", async () => {
  try {
    await post("/api/auth/organization/accept-invitation", { invitationId: document.body.dataset.invitation });
    document.getElementById("accept").hidden = true;
    document.getElementById("done").hidden = false;
  } catch (error) { showError(error); }
});
document.getElementById("sign-out")?.addEventListener("click", async () => {
  await fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  location.reload();
});
`;
const AFTER_SIGN_IN_RELOAD = `function afterSignIn() { location.reload(); }`;

export async function acceptInvitationPage(request: Request): Promise<Response> {
  const id = new URL(request.url).searchParams.get("id") ?? "";
  const invitation = /^[A-Za-z0-9_-]{1,128}$/.test(id)
    ? await env.AUTH_DB.prepare(
        `select i.id, i.email, i.role, i.status, i."expiresAt", o.name as company
           from invitation i join organization o on o.id = i."organizationId" where i.id = ?1 limit 1`,
      )
        .bind(id)
        .first<{ id: string; email: string; role: string; status: string; expiresAt: string | number; company: string }>()
    : null;
  if (!invitation || invitation.status !== "pending" || new Date(invitation.expiresAt) < new Date()) {
    return page(
      "Invitation not valid",
      "<h1>This invitation isn't valid any more</h1><p>It may have been accepted already or have expired. Ask the person who invited you for a new link.</p>",
      "",
      404,
    );
  }

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    // Nothing about the company until the person signs in with the right address.
    return page(
      "Accept invitation",
      `<h1>You've been invited to a company on Stockroom</h1>
<p>Sign in, or create an account, with the email address the invitation was sent to.</p>
${SIGN_IN_FORM}`,
      AFTER_SIGN_IN_RELOAD + SIGN_IN_SCRIPT,
    );
  }
  if (session.user.email.toLowerCase() !== invitation.email.toLowerCase()) {
    return page(
      "Wrong account",
      `<h1>This invitation is for a different email address</h1>
<p>You're signed in as <strong>${escapeHtml(session.user.email)}</strong>. Sign out, then sign in with the address the invitation was sent to.</p>
<button id="sign-out" type="button">Sign out</button>`,
      ACCEPT_SCRIPT,
    );
  }
  return page(
    "Accept invitation",
    `<h1>Join ${escapeHtml(invitation.company)}?</h1>
<p>You've been invited as <strong>${escapeHtml(invitation.role ?? "member")}</strong>.</p>
<button id="accept" type="button">Accept and join</button>
<p id="done" hidden>You've joined <strong>${escapeHtml(invitation.company)}</strong>. In your AI app, disconnect the Stockroom server,
connect it again, and choose ${escapeHtml(invitation.company)} when asked.</p>`,
    ACCEPT_SCRIPT,
    200,
    { invitation: invitation.id },
  );
}

// The consent page, built on the server from values it has checked, never from the raw
// query string. Anyone can register a client with Dynamic Client Registration and call
// it "Claude", then send someone a sign-in link that would deliver the code to their own
// site. So the page says what we actually know: the name the app gave itself, the
// domain that vouches for it (for a CIMD client, the domain its client_id document is
// published on), and the site the browser will be sent back to after Allow.
export async function consentPage(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const signed = signedOAuthQuery(params);
  const { secret } = await auth.$context;
  // The query carries Better Auth's signature. Checking it here means a link someone
  // edited (a different app, a different redirect) is refused before anything is shown.
  if (signed === undefined || !(await verifyOAuthQueryParams(signed, secret))) {
    return page(
      "Link not valid",
      "<h1>This sign-in link isn't valid any more</h1><p>Go back to your AI app and connect again.</p>",
      "",
      400,
    );
  }

  const signedParams = new URLSearchParams(signed);
  const clientId = signedParams.get("client_id") ?? "";
  const redirectUri = signedParams.get("redirect_uri") ?? "";
  const scopes = (signedParams.get("scope") ?? "").split(" ").filter(Boolean);
  const client = await env.AUTH_DB.prepare(
    `select name, "clientDiscoveryId" from "oauthClient" where "clientId" = ?1 limit 1`,
  )
    .bind(clientId)
    .first<{ name: string | null; clientDiscoveryId: string | null }>();

  const name = client?.name || "An app with no name";
  const vouchedBy =
    client?.clientDiscoveryId === "cimd" && URL.canParse(clientId)
      ? `Its details are published by <strong>${escapeHtml(new URL(clientId).hostname)}</strong>.`
      : "It registered itself, so its name hasn't been checked.";
  const returnTo = URL.canParse(redirectUri) ? new URL(redirectUri).hostname : "an unknown site";

  return page(
    "Allow access",
    `<h1>Allow access to your Stockroom sales data?</h1>
<p><strong>${escapeHtml(name)}</strong> wants to use this server for you. ${vouchedBy}</p>
<p>After you allow, you'll be sent back to <strong>${escapeHtml(returnTo)}</strong>.
If that isn't the AI app you were connecting, click Deny.</p>
<p>It asked for: <code>${escapeHtml(scopes.join(", ") || "(none)")}</code></p>
<p>It will act as you, within your company. You can sign out to stop it.</p>
<button id="allow" type="button">Allow</button>
<button id="deny" type="button">Deny</button>`,
    CONSENT_SCRIPT,
  );
}

// The same selection as Better Auth's own browser client (and the page script above):
// the signature, the list of signed names, and the parameters it names.
function signedOAuthQuery(params: URLSearchParams): string | undefined {
  if (!params.has("sig")) return undefined;
  const names = new Set(params.getAll("ba_param"));
  const out = new URLSearchParams();
  for (const [key, value] of params) {
    if (key === "sig" || key === "ba_param" || names.has(key)) out.append(key, value);
  }
  return out.toString();
}

// Everything shown on the page that came from outside (the app's own name above all)
// is escaped, so it is shown as text and can never become HTML or script.
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
