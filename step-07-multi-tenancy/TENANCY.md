# Tenancy decision record: Stockroom sales server (step 7)

**Status:** decided, 2026-12-09. **Applies to:** `learn-mcp-step-07` and the steps after it.
**Test results:** still to come, from the cross-tenant suite in `test/tenancy/` (prompt 7). The section at the end is where they go.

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
| `list_company_members` | `member` and `user` (D1) | `orgId` from the caller, admin only | `ctx.orgId`. The role check reads `ctx.role`. |
| New: `list_my_companies` | The user's memberships (D1) | (new) | Lists `ctx.userId`'s memberships only and says to reconnect to switch. No tool changes `ctx.orgId`. |
| New: `get_company_settings`, `update_company_settings` | A settings row (Neon, RLS), cached in KV | (new) | Read and written in `forTenant(ctx)`. Cached under `tenantKey(ctx, "settings")`, and the cache is deleted on update. Update is admin only. |
| New: `invite_member`, `remove_member` | `invitation` and `member` (D1, through Better Auth's adapter) | (new) | `ctx.orgId` only, with `ctx.role === "admin"` checked inside the tool. A removed member is refused on their next call by the per-request membership check. The removal also deletes that person's refresh tokens and consents for this company (F9). |
| Resources | None registered today | | Any resource added later reads through `forTenant(ctx)`. Any URI that names a record is checked against `ctx.orgId`, and an unknown or foreign ID gets the same "not found". Results that depend on the caller use `cacheScope: "private"`. |
| Prompts | None registered today | | Not planned. Skills come in step 10. |
| Workers KV | No binding yet | | Added for the settings cache. Every key comes from `tenantKey(ctx, ...parts)`, so it reads `org:<orgId>:...`, and ID formats can't contain `:`. |
| Durable Objects, Queues, Workflows, Tasks, Events | Not yet (steps 11 to 15) | | Helpers ready now: `tenantObjectName(ctx)` gives `org:<orgId>:user:<userId>`, and `TenantEnvelope { orgId, userId, requestId }` travels in every message. Handlers re-check membership and role before acting. |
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

*To fill in after prompt 7, from `npm test`.*
- Shared-tier company A against company B: …
- Dedicated-tier company against shared-tier: …
- Removed member, demoted admin, a company ID in a tool argument, a company the user doesn't belong to: …
