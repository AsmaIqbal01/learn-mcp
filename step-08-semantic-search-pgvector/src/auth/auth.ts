import { env } from "cloudflare:workers";
import { betterAuth } from "better-auth";
import { registerSharedTenant } from "../tenant/registry.js";
import { fetchClientMetadataResource } from "./cimd-fetch.js";
import { buildAuthOptions } from "./options.js";

// The Better Auth instance for this Worker, built from the shared options with the real
// D1 database and the Worker's settings.
//
// Created once per copy of the Worker, like the MCP handler: it holds configuration and
// a database binding, never data about one request. Sessions, users and tokens all live
// in D1, so any copy of the Worker can answer any request.
export const auth = betterAuth(
  buildAuthOptions({
    database: env.AUTH_DB,
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    fetchClientMetadataResource,
    // Every new company starts on the shared tier (TENANCY.md).
    onCompanyCreated: registerSharedTenant,
    companiesOf: async (userId) => {
      const { results } = await env.AUTH_DB.prepare(`select "organizationId" as id from member where "userId" = ?1`)
        .bind(userId)
        .all<{ id: string }>();
      return results.map((row) => row.id);
    },
  }),
);
