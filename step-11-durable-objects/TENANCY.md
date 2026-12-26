# Tenancy decision record: Stockroom sales server (step 7)

**Status:** decided, 2026-12-09. **Applies to:** `learn-mcp-step-07` and the steps after it.
**Test results:** the cross-tenant suite in `test/tenancy/` passes, 53 tests (section 4).

Stockroom sells one sales assistant to many small distributors and retailers. Each customer company is a **tenant**: its people sign in through Better Auth's organization plugin, and its sales rows live in Neon. This record compares three ways to keep tenants' data apart, records the choice, and lists every place the server touches company data, with how each one gets the company.

Sources:
- Neon, [Multitenancy guide](https://neon.com/docs/guides/multitenancy) (page dated 2026-10-09).
- The book, lessons [18.9](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-a-tenant-is/), [18.10](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/where-the-tenant-comes-from/), [18.12](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-else-carries-the-company/) and [18.14](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/a-companys-life/).
- The book, lessons [19.7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/), [19.9](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/one-company-per-transaction/), [19.10](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/where-the-guarantee-stops/), [19.11](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/each-companys-own-rules-and-data/) and [19.12](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/proving-the-data-stays-apart/).
- The book's field-guide checklists F7 and F9.

## 1. The three models compared

| | Shared schema with row-level security | Schema per tenant | Database (or Neon project) per tenant |
|---|---|---|---|
| **How data is kept apart** | One set of tables. Every row carries `org_id`, and a forced RLS policy compares it with `app.tenant_id`, set once per transaction. | One schema per company in one database. The connection's `search_path` picks the company's tables. | Each company has its own database. The connection itself picks the company. |
| **Isolation** | Logical only. A forgotten filter is still blocked by RLS, but a role with `BYPASSRLS`, a `SECURITY DEFINER` function or a key shared across companies can leak (19.10). It is only as strong as the one place that sets the company. | Better than shared tables, but every company still shares one database, its roles and its catalog. A wrong `search_path` points straight at another company's tables. | Strongest. There is nothing shared to leak through. Neon calls a project per tenant "complete data isolation". |
| **Cost** | Cheapest: a few rows per company (19.7) and one Hyperdrive config. | One database, but thousands of schemas strain the Postgres catalog (19.7). | A bill and connection limits per database (19.7). Neon's scale-to-zero means "empty projects are virtually free", and plans cap projects (100 on Launch, 1,000 on Scale). Each database also needs its own Hyperdrive config. |
| **Migrations** | Run once. | "The same migration runs once for each company" (19.7), and a failure halfway through leaves schemas out of step. | Run once per database, and they must all stay in step (Neon). The runner has to loop over every tenant database and refuse to skip one. |
| **Noisy neighbours** | One company's heavy queries slow the others (19.7). Large shared tables need tuning (Neon). | The same as shared tables: one compute for everyone. | None between companies. Each Neon project has its own compute, so "a spike in usage for one tenant doesn't affect others". |
| **Backups and restore** | One point-in-time restore (PITR) for everyone. Restoring one company means restoring all of them, or copying its rows back by hand by `org_id`. | The same problem. Neon says schema per tenant "limits the potential" of instant PITR. | Each company can be restored on its own, without disrupting the others (Neon, per project). |
| **Compliance and data residency** | Every company's data sits in one region. Export and deletion work by `org_id` (19.11). | Same region for everyone. | A project can sit in the region a contract requires, which is the book's first reason to move a company out of shared tables (18.9, 19.7). |
| **Who recommends it** | The book: "Start every company in shared tables." Neon: "a good starting point". | Neon "generally [doesn't] recommend" it for SaaS. The book shows no case that needs it. | Neon's preferred design "when complete data isolation, regional compliance, or independent PITR per tenant is required". |

## 2. Decision

**Most companies use the shared tier: shared tables with forced row-level security.** This is what step 6 already built: `org_id` in every key, RLS forced on every business table (migration `0008`), the company set once per transaction with `set_config('app.tenant_id', $1, true)` in `src/db/tenant.ts`, a connector role with no `BYPASSRLS`, and Hyperdrive with query caching off. For Stockroom's customers, who are small distributors and retailers with small tables, this is the cheapest and simplest model to run, and the step 6 matrix and query check already test it.

**An enterprise tier gets a dedicated Neon database in a Neon project of its own,** with its own Hyperdrive config (caching off). A company moves up only for a reason we can write down (19.7):
- a contract that keeps its data in one region;
- a size that would slow the other companies;
- its own backup and restore schedule.

A project, rather than a second database in the shared project, also gives the company its own compute and its own restore, which are the things that make the move worth paying for. *Fallback:* if the Neon plan has no project left, use a second database in the shared project. It still gets its own connection and migrations, but compute and restore stay shared. If we take that fallback, we write it down here.

**We don't use schema per tenant.** It costs a migration per company, like a dedicated database, but it keeps the shared compute and the shared restore, and Neon advises against it for SaaS.

**Rules that hold on both tiers:**
1. **Tools never know the tier.** A tenant router picks the database from the company's row in a `tenants` registry (`org_id`, `tier`, the Hyperdrive binding name). The dedicated database still runs the same migrations, the same connector role and the same forced RLS, and `forTenant` still sets `app.tenant_id`. RLS stays on as a second wall even where the database already belongs to one company.
2. **The company comes only from the verified token** (`org_id`, chosen when the user connects) and never from a tool argument, header or model text (18.10). A token speaks for one company for its whole life: to work in another company, the user reconnects.
3. **Membership and role are checked against the database on every request.** The book's design lets a removed person's token work for up to 10 more minutes (18.14). This server closes that gap: `src/auth/protect.ts` already re-reads the `member` table on every call, and `test/auth.test.ts` proves that a removal and a role change both take effect on the very next request.
4. **Every query still names the company as `$1`**, so the policy is a second guard, not the only one (F7, item 6).
5. **One migration runner covers every tenant database** and stops at the first failure, so no database is left behind.

**Accepted risks:**
- Timing differences between companies.
- The shared tier's shared compute (we move a company to the dedicated tier when it becomes a problem).
- `app.tenant_id` is not proof of identity: it is only as good as the token check and the one place that sets it (19.10).

## 3. Every place the server touches company data, and how each gets the company

Today, `src/auth/protect.ts` builds an `Identity { userId, orgId, role }` from the verified token, with the role read from D1 on every request. `src/server.ts` builds a fresh `McpServer` for that caller, so every handler receives `caller` and nothing else. The plan replaces `Identity` with a **`TenantContext { orgId, userId, role, tier, requestId }`**, resolved once per request in the same place, and passes it the same way.

| Where | Touches | Gets the company today | Plan |
|---|---|---|---|
| `describe_schema` | Row counts per table (Neon), plus catalog reads | `forTenant(caller)`. The counts filter `org_id = $1`; the catalog reads have no company rows. | `forTenant(ctx)` asks the router for the client. No tool code changes. |
| `answer_business_question` | Orders, items, products, customers (Neon) | `forTenant(caller)`, `org_id = $1` on every table and join | Same: router via `forTenant(ctx)` |
| `compare_designs` | `staging.flat_sales` and the 3NF tables (Neon) | `forTenant(caller)`, `org_id = $1` | Same. The staging table must be migrated in the dedicated database too. |
| `list_orders` | Orders and items (Neon) | `forTenant(caller)`, `org_id = $1` | Same |
| `get_sales_summary` | Orders, items, products (Neon) | `forTenant(caller)`, `org_id = $1` | Same |
| `create_order` | Writes orders and items (Neon) | One `forTenant` transaction. The advisory lock key and order number are per company. | Same. The write goes to whichever database the router returns, and RLS `WITH CHECK` holds on both tiers. |
| New (step 9): `start_order` | Reads customers and products (Neon), for the order form widget | (new) | One `forTenant` transaction, `org_id = $1`. Saves nothing. The form then calls `create_order` through the host with the user's own token, so the order still goes only to `ctx.orgId`. A customer's name is looked up among `ctx.orgId`'s customers only. In `tools.test.ts` with the other company's secret email, product and customer name as the draft. |
| `list_company_members` | `member` and `user` (D1) | `orgId` from the caller, admin only | `ctx.orgId`. The role check reads `ctx.role`. |
| New: `list_my_companies` | The user's memberships (D1) | (new) | Lists `ctx.userId`'s memberships only and says to reconnect to switch. No tool changes `ctx.orgId`. |
| New: `get_company_settings`, `update_company_settings` | A settings row (Neon, RLS), cached in KV | (new) | Read and written in `forTenant(ctx)`. Cached under `tenantKey(ctx, "settings")`, and the cache is deleted on update. Update is admin only. |
| New: `invite_member`, `remove_member` | `invitation` and `member` (D1, through Better Auth's adapter) | (new) | `ctx.orgId` only, with `ctx.role === "admin"` checked inside the tool. A removed member is refused on their next call by the per-request membership check. The removal also deletes that person's refresh tokens and consents for this company (F9). |
| Resources | Step 9's widgets (`ui://stockroom/…`, `src/widgets/catalog.ts`): fixed HTML built into the Worker, no data | No company: the same file for every caller | Safe to share, because a widget holds no data: its data arrives only as the result of a tool call made with the caller's own token. `resources-prompts.test.ts` checks that both companies read the same HTML with none of the other's data, and that a widget URI with a company added is refused. Any data resource added later reads through `forTenant(ctx)`. Any URI that names a record is checked against `ctx.orgId`, and an unknown or foreign ID gets the same "not found". Results that depend on the caller use `cacheScope: "private"`. |
| Prompts | None registered today | | Not planned. Skills come in step 10. |
| Workers KV | No binding yet | | Added for the settings cache. Every key comes from `tenantKey(ctx, ...parts)`, so it reads `org:<orgId>:...`, and ID formats can't contain `:`. |
| Durable Objects (step 11): `UserState` | One object per person per company: their draft order and recent write calls (`src/state/user-state.ts`) | (new) | Reached only through `userState(ctx)`, which names it with `tenantObjectName(ctx)`: `org:<orgId>:user:<userId>`. No tool takes an object name or ID. The object's own alarm deletes a draft left untouched for 24 hours, so a removed member's draft goes too. `user-state.test.ts` checks that the same user ID in two companies gets two objects that share nothing, and `user-state-binding.test.ts` fails if any other file in `src/` uses the binding. |
| New (step 11): the write limit, in every write tool (`src/tools/write-limit.ts`) | The caller's recent write calls (Durable Object) | (new) | `userState(ctx)` only, so it counts per person per company, and one company's calls never use up another's. |
| New (step 11): `add_to_draft`, `view_draft`, `clear_draft` | The caller's own draft (Durable Object) | (new) | `userState(ctx)` only. |
| New (step 11): `submit_draft` | Reads the draft, then writes orders and items (Neon) | (new) | The same `createOrder` transaction as `create_order`. The submission ID that stops a second order comes from the object, never input, and is unique per company (`0015`), so one company's ID can't find another's order. `drafts.test.ts` covers both tiers. |
| Queues, Workflows, Tasks, Events | Not yet (steps 12 to 15) | | Helper ready now: `TenantEnvelope { orgId, userId, requestId }` travels in every message. Handlers re-check membership and role before acting. |
| Logs: `db_connection_error` (`src/db/client.ts`) | Error text only | No company or user | Add `orgId`, `userId`, `requestId` from the context. Never the token, inputs, rows or SQL (18.12, 19.10). Logging may take the context as an optional argument, because `withDb` is also used by tests. |
| Logs: `store_failure` (`src/tools/tool-error.ts`) | Error kind, SQLSTATE, constraint | No company or user | The same fields from `ctx`. Keep leaving out the Postgres message, which can quote a row's values. |
| Logs: one line per tool call | Not present | | Add one line per call (18.12): company, user, client, tool, outcome, duration. Nothing else. |
| Auth: `org_id` claim (`src/auth/options.ts`) | Session `activeOrganizationId` becomes the token's `org_id` | Chosen at sign-in from the user's memberships | Unchanged. Closing a company must also clean the plain-text company IDs in `oauthConsent`, `oauthRefreshToken` and `session.activeOrganizationId`, which have no foreign key (F9). |
| Auth: membership check (`src/auth/protect.ts`) | `member` (D1) | Every request | Unchanged, plus reading `tier` from the tenants registry to build `TenantContext`. |
| Scripts: `migrate.ts` | Every table | Owner's connection, one database | One command runs migrations across every tenant database (prompt 4). |
| Scripts: `seed-company.ts` | Demo and company rows | `orgId` from the command line, validated, set with `set_config(..., true)` | Seeds through the router's target for that company, so an enterprise company is seeded into its own database. |

**Decided in prompt 4: the tenants registry.**
- **Where it lives.** In the shared Neon database (migration `0009_tenants.sql`), under forced row-level security like every business table.
- **How a request uses it.** The tenant context reads the company's own row once per request (`src/tenant/registry.ts`), after the membership check, so a non-member learns nothing about the company.
- **No row, no access.** A company with no row is refused with 403 ("isn't set up on this server"). A row naming a Hyperdrive binding the Worker doesn't have is refused with 503. Neither is ever sent to the shared database instead.
- **Registration.** A new company is registered on the shared tier when sign-up creates it. The connector role can only read its own row and register its own company on the shared tier: it can't update or delete rows, so it can never move a company. Only the owner moves a company, with `npm run neon:tenant:* -- <orgId> dedicated HYPERDRIVE_<NAME>` (`scripts/tenant-tier.ts`), after loading the company's data into its database.
- **Routing.** `src/tenant/router.ts` turns the context's binding name into the binding, and `forTenant` (`src/db/tenant.ts`) is its only caller. Tools and the sales helpers are unchanged.
- **Migrations.** `npm run neon:migrate:all:*` (`scripts/migrate-all.ts`) migrates the shared database and every dedicated one. It refuses to start if the registry names a database the `.env` file doesn't list, and it stops at the first failure.
- **Cost.** One more Neon read per request, for the registry row. Not cached yet. If it ever matters, cache it in KV under `tenantKey(ctx, "tenant")`, and clear that key when a company moves.

**Decided in prompt 5: settings, members and switching companies.**
- **Settings** (`company_settings`, migration `0010`): currency, fiscal year start month and sales threshold.
  - They live in the company's own database, under the same forced RLS. The Worker may read, insert and update them, but never delete them.
  - No default is guessed. A company with no row gets a clear error, and an admin sets all three at once. Seeding copies the demo company's settings.
  - They are cached in Workers KV under `tenantKey(ctx, "settings")` for at most 5 minutes, and the key is deleted on every update. Neon stays the only place they are written.
  - A KV delete can take up to about a minute to reach every location, so another region may briefly see the old values. That is acceptable for settings.
- **Members.** `invite_member` and `remove_member` are admin-only, and the role check runs inside each tool on every call.
  - They write through Better Auth's adapter, because the organization plugin's HTTP endpoints need a browser session, not the connector's token.
  - People are named by email, never by an ID, and the company is always the caller's own.
  - Removing someone also deletes their consents and refresh tokens for this company only. Their next `/mcp` request is refused by the per-request membership check.
  - An admin can't remove themselves, so a company always keeps at least one admin.
- **Invitations: the limit, written down.** The server sends no email, and sign-up doesn't verify email addresses.
  - The organization plugin accepts an invitation for a signed-in user whose email matches it, verified or not. The invitation ID is opaque and unguessable, and the plugin only skips verification for IDs like that.
  - So the real check is **having the link plus signing in with the invited address**. The admin sends the link themselves.
  - Someone who registers the invitee's address first *and* gets hold of the link could accept in their place.
  - What closes this: a verified email (an email service plus `requireEmailVerificationOnInvitation: true`) or company SSO (prompt 6).
- **Switching companies.** A token speaks for one company for its whole life.
  - `list_my_companies` lists the user's companies and tells them to reconnect. No tool changes the company.
  - On reconnect, someone in several companies always gets the company picker (`/choose-company`). Choosing sets the session's active company through the plugin, which checks membership. Better Auth checks again before consent, so a continue request for a company the user doesn't belong to shows the picker again instead of guessing.

## 4. Test results

**Run on 2026-12-09**, against the local Docker Postgres (`npm run db:test:up`), never a Neon branch. Each file was run on its own (`npx vitest run test/tenancy/<file>`) because the machine is low on memory. `npm test` runs them too, because Vitest's `include` (`test/**/*.test.ts`) already covers `test/tenancy/`.

**Result: 53 of 53 passed. No attempt reached the other company.**

**The two companies** (`test/tenancy/fixtures.ts`). Every test file signs up two new companies:
- **A**, on the shared tier;
- **B**, on the dedicated tier, with its data only in its own database (`HYPERDRIVE_ENTERPRISE`).

Each company has:
- an admin and a member;
- the demo sales data;
- a secret that only it has: a customer, an email, a city, a product, an order number, a currency and a sales threshold.

Every test runs in **both directions**: A against B, then B against A. A test passes only if:
- none of the other company's secrets or IDs appears in any answer (apart from values the attacker typed in itself);
- for tool calls, a snapshot of the other company is unchanged afterwards (row counts, settings, members, invitations);
- the attacker still gets its **own** secret back, so a check can't pass just by returning nothing.

| File | What it tries | Tests | Result |
|---|---|---|---|
| `tools.test.ts` | Every tool, as admin and as member, aimed at the other company:<br>• its secret customer, email and product as filters and inputs<br>• `create_order` for its customer and its product<br>• `remove_member` and `invite_member` with its people's emails<br>• **guessed order IDs**: `list_orders` cursors built from the other company's real internal order ID.<br>A coverage test fails if a tool is added without an entry. | 13 | Passed. Nothing leaked or changed. The forged cursors returned the attacker's own orders. |
| `resources-prompts.test.ts` | The server registers no resources or prompts (notes were in steps 2 to 4, and skills come in step 10). So the tests:<br>• check that the resource, template and prompt lists are empty (they fail if one is added without a test here);<br>• read 10 **guessed URIs** naming the other company (`note://`, `notes://`, `stockroom://orders/<no>`, `kv://org:<id>:settings`, `ui://…`, `file:///…`);<br>• get guessed prompt names with the other company's ID as an argument;<br>• call all of these with a token for the other company. | 8 | Passed. Every read and get was refused with an error and leaked nothing. With the other company's token: 403. |
| `kv.test.ts` | **KV keys:**<br>• run every tool against the other company, then compare every key under `org:<other>:`;<br>• plant a value under the other company's key;<br>• pass `key`, `cacheKey` or `orgId` as tool arguments;<br>• forge company IDs built to make a key read as the other company's (`A:org:B`, `B:settings`, a trailing space, upper case);<br>• call `tenantKey` and `tenantObjectName` with `:` injected. | 9 | Passed:<br>• the other company's keys were unchanged, and the attacker only used keys under `org:<own>:`;<br>• the planted value was never served;<br>• the arguments were refused by the strict schemas;<br>• every forged ID got 403;<br>• the helpers throw on any `:`. |
| `rls.test.ts` | **A query with its WHERE clause removed**, in two ways:<br>• raw `select * from <table>` with no WHERE, as the Worker's role, on every company table in **both** databases;<br>• every tool, with every `org_id = $1` in its real SQL replaced by an always-true condition. A spy on `pg`'s `Client.query` does this, and the test checks that the spy really rewrote queries. | 7 | Passed:<br>• with no company set, the Worker's role sees 0 rows in every table of both databases;<br>• with the attacker's company set, every row returned is the attacker's own;<br>• every read tool gave **exactly the same answer** with its filters stripped. Row-level security alone kept the other company out, on both tiers. |
| `switching.test.ts` | **Switching to a company the user doesn't belong to:**<br>• a signed token naming the other company, for the admin and the member, on `tools/list` and every tool call;<br>• the other company named in a tool argument, in 6 spellings, on every tool;<br>• `list_my_companies`;<br>• Better Auth's `organization/set-active` with a real browser session. | 8 | Passed:<br>• the forged tokens got 403 before any tool ran;<br>• every argument spelling was refused by the strict schemas;<br>• `list_my_companies` listed exactly the caller's own two companies;<br>• set-active answered 403 `USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION`. |
| `removal.test.ts` | **Access after removal**, on each tier:<br>• a member removed with `remove_member` tries every tool, resource and prompt with the same unexpired token;<br>• then with a fresh token for that company (as if they reconnected);<br>• then from their own personal company;<br>• a demoted admin tries every admin tool. | 8 | Passed:<br>• the removed member got 403 on every request, on the very next call, on both tiers. The refusal comes before the router, so the dedicated database is never reached;<br>• from their personal company, nothing of the old one showed;<br>• the demoted admin got "Forbidden (403)" on all four admin tools, and the company was unchanged. |

By tier and attack:
- **Shared-tier A against dedicated-tier B:** every attempt above failed.
- **Dedicated-tier B against shared-tier A:** every attempt above failed.
- **Removed member, demoted admin, a company ID in a tool argument, a company the user doesn't belong to:** all refused. The removed member and the user without membership got 403 at the token check. The demoted admin and the company arguments were refused inside the tools.

**What the first run found, and what changed.** The first run had 4 failures, all in `switching.test.ts`: two tests, each failing in both directions. Both were wrong expectations in the tests, not leaks:
1. **`list_my_companies`.** The test looked for the attacker's company ID, but the tool shows names and roles, never IDs. It now compares the exact list of companies, which is stricter: an extra company also fails it.
2. **`set-active`.** After the refused switch, the test expected the session to keep the attacker's company. Better Auth instead clears it to `null`. The refusal itself was correct (403). The test now pins the exact 403 and its error code, and checks that the active company is not the other company and is exactly `null`.

**Found along the way, accepted.** When someone asks to switch to a company they don't belong to, Better Auth clears the session's active company. Until they pick one of their own companies, the company picker shows again and consent refuses "no company", so no token is issued. This fails in the safe direction. It is recorded here, and `switching.test.ts` pins it, so a change in Better Auth shows up.

**Notes on the run:**
- Three tests have a 120-second timeout instead of the default 30, because each sends dozens of tool calls and timed out on a slow machine: the stripped-filter test in `rls.test.ts` (every tool, three times), the tool-argument test in `switching.test.ts` (every tool, six spellings) and the personal-company test in `removal.test.ts`. Their assertions are unchanged.
- The runs log `db_connection_error … This socket has been closed`. These lines come from `pg` closing connections after the work is done (the seed script logs the same). No test depends on them.
