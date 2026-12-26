// The Worker's configuration, read by the Cloudflare CLI (`cf dev`, `cf deploy`) and by
// the tests. Generated from step 8's wrangler.jsonc by `cf migrate`, then finished by hand.
import { bindings, defineConfig, exports } from "cf/config";
// The Worker's module itself, not just its path, so cf knows what it exports and the tests
// get a typed exports.default (cloudflare:workers). The cf-worker attribute tells cf to
// treat the file as the Worker rather than run it inside this config.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		// The Worker's name, and so its URL: learn-mcp-step-11.<your-subdomain>.workers.dev
		name: "learn-mcp-step-11",
		// Today's date in UTC when this step was created. A local date ahead of UTC is rejected.
		// No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-26",
		entrypoint,
		// Workers logs, so you can see each request in the Cloudflare dashboard.
		observability: {
			enabled: true,
		},
		env: {
			// Where this Worker is reached once deployed. Better Auth builds every URL it hands
			// out from this, and the token audience is BETTER_AUTH_URL + "/mcp". Not a secret,
			// so it lives here; .dev.vars overrides it with http://localhost:8787 locally.
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-11.asma-mcp.workers.dev"),
			// Signs Better Auth's cookies and the sign-in page's OAuth request. Declared here by
			// name only, so the type comes from this file and not from whatever .dev.vars holds.
			// The value is never in this file: `cf workers secrets update BETTER_AUTH_SECRET`,
			// run in your own terminal, for production, and .dev.vars locally.
			BETTER_AUTH_SECRET: bindings.secret(),
			// The auth database: Better Auth's users, sessions, OAuth clients, companies and
			// members, and nothing else (business data is in Neon from step 5). Its migrations
			// live in ./migrations and are applied with `cf d1 migrations apply <id> --dir
			// migrations` (npm run db:migrate:local, then db:migrate:remote). The tests use a
			// local copy.
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-11-auth",
				id: "REPLACE-step-11-auth-d1",
			}),
			// The business database, through Cloudflare Hyperdrive, which pools connections to
			// the step-11 Neon branch. The code reads env.HYPERDRIVE.connectionString
			// (src/db/client.ts). The config is created with query caching disabled: the cache
			// doesn't see which company a transaction set, so it could hand one company's rows
			// to another. It logs in as the connector role (migration 0006), with the branch's
			// DIRECT string, because Hyperdrive does its own pooling. No connection string or
			// password here: for local dev, .env.dev holds
			// CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE (the dev branch), and
			// the tests use the local Docker Postgres (vitest.config.ts).
			HYPERDRIVE: bindings.hyperdrive({
				id: "REPLACE-step-11-hyperdrive",
			}),
			// The enterprise tier's own Neon database (TENANCY.md), in its own Neon project, with
			// its own Hyperdrive config, also with caching disabled and also logging in as the
			// connector role. The tenants registry routes a dedicated company here by this
			// binding name (src/tenant/router.ts). Its local string is
			// CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE in .env.dev.
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				id: "REPLACE-step-11-hyperdrive-enterprise",
			}),
			// A short-lived cache for per-company settings (src/settings/settings.ts). Every key
			// starts with the company, built by tenantKey(ctx, ...) (src/tenant/names.ts), and
			// Neon stays the source of truth. The tests use a local copy.
			CACHE: bindings.kv({
				id: "REPLACE-step-11-cache-kv",
			}),
			// Workers AI, for embeddings: bge-m3 turns a question or a policy rule into 1,024
			// numbers (src/retrieval/embed.ts). There is no local copy of Workers AI, so local
			// dev calls Cloudflare too (you must be signed in). The tests never call it: they use
			// the test embedder (EMBEDDINGS=test) with remote bindings off (vitest.config.ts).
			AI: bindings.ai({}),
			// One UserState object per person per company (src/state/user-state.ts). Only its
			// userState(caller) helper uses this binding, so every object is named from the token.
			USER_STATE: bindings.durableObject({ worker: "learn-mcp-step-11", exportName: "UserState" }),
		},
		exports: {
			// The Durable Object class src/index.ts exports. SQLite storage is the recommended
			// kind, and the only one on the Workers Free plan.
			UserState: exports.durableObject({ storage: "sqlite" }),
		},
	},
});
