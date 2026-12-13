Project defence video: https://drive.google.com/file/d/1tEMvS1DOYzKoUc7yl0CfzodPve5KGxGy/view?usp=drive_link

Live `/mcp` URL: https://learn-mcp-step-04.asma-mcp.workers.dev/mcp

# Step 04 notes

## What this step added

The notes server from step 3 now sits behind sign-in. Every request to `/mcp` needs an access token, every user belongs to a company with a role (`member` or `admin`), and each user sees and changes only their own notes. A new admin-only tool, `list_company_members`, shows a role check at work.

- **Auth server:** Better Auth, inside the same Worker, with its data in a D1 database used only for auth (`learn-mcp-step-04-auth`).
- **Plugins:** `mcp()` (the OAuth server for MCP), `cimd()` (Client ID Metadata Documents), `jwt()` (signed access tokens) and `organization()` (companies and roles).
- **Sign-in:** email and password, on a small sign-in page and consent page served by the Worker (`src/auth/pages.ts`).
- **Notes store:** a new KV namespace for this step, with every key `org:<orgId>:user:<userId>:note:<noteId>`.

## How connecting works

1. The client calls `/mcp` without a token and gets **401** with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`.
2. It reads that metadata, which names `/mcp` as the resource and `/api/auth` as its authorization server, and then the authorization server's metadata.
3. It identifies itself. **Both Claude and ChatGPT used Client ID Metadata Documents (CIMD)**, as D1's `oauthClient` table showed after they connected:
   - Claude: `https://claude.ai/oauth/mcp-oauth-client-metadata`
   - ChatGPT: `https://chatgpt.com/oauth/client.json`

   Dynamic Client Registration is still switched on, as the fallback the 2026-07-28 spec allows, but neither client needed it.
4. The browser opens the sign-in page, then the consent page, and the client gets an access token for `/mcp` (one hour) and a refresh token.
5. On every `/mcp` request the Worker checks the token (signature, issuer, audience `/mcp`, expiry), takes the user from `sub` and the company from `org_id`, and reads the user's **current role** from D1's `member` table. A user removed from the company is refused (403) on their next request, with the same unexpired token.

## Who the tools see

The server built for each request is built for one caller: `createServer(caller, …)`, with the caller taken from the verified token in the MCP handler's factory (`src/index.ts`). Every tool, the `note://` resources, ID completion and the prompt's customer suggestions get the caller from there, never from an argument. Completion callbacks don't receive the request context, so building the server per caller was the only way to scope them too.

| Path | Step 3 | Step 4 |
| --- | --- | --- |
| `list_notes` | Every note | Only the caller's notes |
| `get_note` | Any note by ID | The caller's note, or "not found" |
| `create_note` | Shared store | Saved under the caller's prefix |
| `delete_note` | Any note by ID | The caller's note, or "not found" |
| `resources/list` and `resources/read` (`note://`) | Every note | Only the caller's notes |
| Completion of note IDs and customer names | Every note | Only the caller's notes |
| `list_company_members` | (new) | Admins only. Members get "Forbidden (403)" |

Someone else's note gives the same "not found" as a note that doesn't exist, so a guessed ID reveals nothing.

## Testing in the clients

- **claude.ai** (`claude.png`): connected as "Stockroom step 04", signed in, and listed my notes. It showed the note "50 cartons by Friday" for Karachi Foods (ID `n_zd2o1v33rzjvp`).
- **ChatGPT** (`chatgpt.png`): connected and signed in as the same user. The first list was empty (step 4 has its own, new notes store), then it saved "50 cartons by Friday" for Karachi Foods. It's the same note ID that Claude listed, so both clients reached the same user's notes.
- **Isolation** (`isolation.png`): signed in as a second account in ChatGPT. "List my notes" returned no notes, so the second user can't see the first user's note. Two things got in the way first: ChatGPT answered from the old step 3 plugin, and the second sign-in silently reused the first user's session cookie on the sign-in page. Deleting the cookie and using only the step 4 plugin gave a real second user.

## Tests

`npm test` runs 74 tests in the Workers runtime, against a local copy of the D1 database with the migrations applied (`test/setup.ts`). Test users sign up through Better Auth, so they get a personal company exactly as in production, and their tokens are signed with the server's own keys (`test/auth.ts`).

- `test/auth.test.ts`: the token check (no token, a bad token, another server's token, an expired token, no company, someone else's company, removal and demotion on the next request).
- `test/isolation.test.ts`: a user in another company **and** another user in the same company can't read, list, attach or delete Alice's note. A member can't call `list_company_members`, and an admin never sees another company's people.
- `test/security.test.ts`: the security review's findings (below).

To check that the isolation tests really catch a leak, I removed the user from the key prefix for one run: five tests failed (the same-company leak), and I restored the code.

## Security review

| Area | Finding | Fix |
| --- | --- | --- |
| Sign-in | **Rate limiting was off on the live server.** Better Auth only enables it when `NODE_ENV=production`, which Workers doesn't set. Five wrong passwords in a row all got 401. | Turned on explicitly, with the counters in D1 (migration `0002_rate_limit.sql`), because a Worker's memory isn't shared. Sign-in allows 3 tries per 10 seconds per address. |
| Sign-in | Better Auth identified the caller's address from `X-Forwarded-For`, which any client can set, so changing it would dodge the limit. | It uses `cf-connecting-ip`, the address Cloudflare saw. |
| Redirect URIs | **Consent phishing:** anyone can register a client with DCR, name it "Claude" and set their own redirect URI. The consent page only showed a random client ID. | The consent page is built on the server after Better Auth's signature on the request checks out (an edited link gets 400). It shows the app's name as escaped text, the domain that vouches for it (for CIMD) or that it registered itself and isn't checked, and the site the browser is sent back to. |
| Token validation | A token that was signed but missing `org_id` got a 401 without `WWW-Authenticate`, so the client couldn't sign in again. | That 401 now sends `Bearer error="invalid_token", resource_metadata=…`. |
| CORS | A browser's CORS check on `/mcp` got 401, and refusals and discovery documents had no CORS header, so browser-based clients (such as the MCP Inspector) couldn't sign in. | `OPTIONS` goes to the MCP handler. `/mcp` replies and the discovery documents allow any origin, which is safe because `/mcp` uses bearer tokens, never cookies. The cookie-based `/api/auth/*` endpoints get no CORS. |

Checked and found sound, now with tests:

- The issuer and audience are fixed in the code. A forged signature, Better Auth's own session JWT (`/api/auth/token`) and an ID token are all refused at `/mcp`.
- Redirect URIs must match exactly, and web clients must use https.
- The CIMD fetcher (`src/auth/cimd-fetch.ts`, written for Workers because Better Auth's version needs Node's networking) returns 301, 302, 303, 307 and 308 to the plugin without following them, and the plugin refuses them. It lets 304 through, and a cached client revalidates with `If-None-Match`.
- The production `BETTER_AUTH_SECRET` is a Wrangler secret, different from the local one in `.dev.vars` (git-ignored). The tests use a fake one. Nothing logs a token or the secret.

**Checked live after the redeploy:** over a single connection, five wrong passwords gave `401 401 401 429 429`. My first check looked like a failure (five 401s) because my internet connection sent each request from a different IP address, so no single address reached the limit. That shows the limit's weakness: it works per address. Locking an account after repeated failures would be stronger, and fits the security-hardening step (step 16).

## Decisions and deviations

- **Two roles, not three.** Better Auth makes a company's creator its `owner`. I set `creatorRole: "admin"` so the server knows only `member` and `admin`, and a role it doesn't know (such as `owner`) is refused rather than guessed at.
- **The personal company is created in the session hook,** not when the user is created. Better Auth runs `user.create.after` hooks only after sign-up has finished, so the first session had no company and the OAuth flow stopped (I hit this while testing).
- **The role isn't in the token.** It's read from D1 on every request, so a demotion or removal takes effect at once instead of when the token expires.
- **Email addresses aren't verified.** There's no email service yet. As a result, sign-up reveals whether an email already has an account.
- **No invite flow.** Every user gets one personal company. The tests add a second member by writing the membership row directly.
- **Better Auth's CLI reads `auth.cli.ts`,** which uses the same options as the Worker, with an in-memory SQLite database holding the existing migrations, so `npm run auth:generate -- --output migrations/000N_name.sql` writes only the difference.

## Tenant isolation at this step

- The company comes only from the verified token. No tool, resource or prompt takes a company or user ID as input, and the strict input schemas reject one if the model sends it (tested).
- Membership and role are re-read on every request.
- KV keys start with the company and the user, so a lookup can only reach the caller's own notes.
- Still to come: companies with more than one person (invites), shared tables with row-level security (step 6) and the tenant module (step 7).

## Ideas for later

1. **Account lockout after repeated failed sign-ins.** Rate limiting counts per IP address, so someone with many addresses can spread their guesses across them. Locking an account (or slowing it down) after several failures counts per account instead, wherever the guesses come from.
2. **A "Not you? Sign out" link on the consent page.** Once someone has signed in from a browser, the server reuses that session, so staff sharing a computer can't switch accounts without clearing cookies.

## Optional: single sign-on

Not done yet (instruction 9 is optional).

## Practice questions

Practice: _(your answers, for example `1 B, 2 D, 3 A, …`, then your score)_

## Reflection

- **Learned:** `sub` says who the user is and `aud` says which server the token is for; 401 means "we don't know you, sign in", 403 means "we know you, but you're not allowed". Another company's data can never come back, because org_id comes from the user's own token, and the role is read from D1 on every request, not stored in the token.
- **Hard:** ChatGPT answered from the old Step 03 plugin, and the second account auto-signed in because of the first user's cookie; deleting the cookie and using only the Step 04 plugin proved isolation.
- **Next on my own:** account lockout after repeated failed sign-ins
