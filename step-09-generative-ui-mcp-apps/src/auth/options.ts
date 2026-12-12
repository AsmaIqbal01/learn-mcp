import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import type { GenericEndpointContext } from "@better-auth/core";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import type { BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";

// Better Auth's whole configuration, built from plain inputs. This file imports nothing
// from Cloudflare, so two callers can share it: the Worker (src/auth/auth.ts, with the
// real D1 database) and Better Auth's CLI (auth.cli.ts, which only reads the plugins to
// generate the D1 schema). One config means the schema always matches the running code.

export interface AuthInputs {
  // The D1 binding in the Worker; left out by the CLI, which needs no database.
  database?: BetterAuthOptions["database"];
  // Where this Worker is reached: http://localhost:8787 locally, the workers.dev URL
  // when deployed. Better Auth builds every URL it hands out from this.
  baseURL: string;
  // Signs cookies and the OAuth request it passes to the sign-in page. A secret, so it
  // comes from .dev.vars or `cf workers secrets update`, never from the code.
  secret: string;
  // How the CIMD plugin downloads a client's metadata document (src/auth/cimd-fetch.ts).
  fetchClientMetadataResource: ClientMetadataResourceFetch;
  // Registers a company that was just created in the tenants registry (Neon), on the
  // shared tier (src/tenant/registry.ts). Left out by the CLI, which creates no companies.
  onCompanyCreated?: (orgId: string) => Promise<void>;
  // The IDs of every company a user belongs to, for the company picker after sign-in.
  // Left out by the CLI, which signs nobody in.
  companiesOf?: (userId: string) => Promise<string[]>;
}

// The two roles this server knows. Better Auth also has "owner", which we don't use:
// two roles are easier to reason about and to test.
export const ROLES = ["member", "admin"] as const;
export type Role = (typeof ROLES)[number];

export function buildAuthOptions(inputs: AuthInputs) {
  // The MCP endpoint is the "protected resource". Every token is issued for exactly
  // this URL (its audience), so a token for another server is refused here.
  const resource = `${inputs.baseURL}/mcp`;

  return {
    baseURL: inputs.baseURL,
    secret: inputs.secret,
    // Better Auth recognises a D1 binding by itself and talks to it through Kysely,
    // so no separate adapter package is needed.
    database: inputs.database,

    // Sign in with an email address and a password. Simple, and needs no outside
    // provider. There's no email service yet, so addresses aren't verified: fine for a
    // bootcamp server, and SSO (the optional part of this step) is the client-ready
    // answer for real staff accounts.
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
    },

    // Limits how fast one address can call the auth endpoints, so nobody can try
    // thousands of passwords or register thousands of clients. Better Auth turns this on
    // only when NODE_ENV is "production", which Workers never sets, so it is switched on
    // here explicitly. The counters live in D1 (the rateLimit table), because a Worker's
    // memory isn't shared between its copies and is lost between requests. Defaults:
    // 100 requests per 10 seconds per address, and 3 per 10 seconds for sign-in and
    // sign-up. D1 has no transactions, so two requests at the same instant can both slip
    // in; that is fine for slowing down guessing.
    rateLimit: {
      enabled: true,
      storage: "database",
    },

    advanced: {
      // Who the caller is for rate limiting: the address Cloudflare saw. Better Auth's
      // default, X-Forwarded-For, is a header any client can set to anything, which
      // would let one attacker look like a new address on every request.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },

    plugins: [
      // Signs access tokens as JWTs and publishes the public keys at /api/auth/jwks.
      // The /mcp endpoint checks a token's signature against those keys, with no
      // database lookup for the token itself.
      jwt(),

      // The OAuth 2.1 authorization server for MCP. It is the OAuth server, so we don't
      // add oauthProvider() beside it.
      mcp({
        resource,
        // Where the browser goes to sign in, and then to approve the app. Both are small
        // pages this Worker serves (src/auth/pages.ts).
        loginPage: "/sign-in",
        consentPage: "/consent",

        // Dynamic Client Registration, kept only as the fallback the 2026-07-28 spec
        // still allows for clients that don't use CIMD yet. "Unauthenticated" because
        // an AI app registers before anyone has signed in. The client still has to send
        // its user through sign-in and consent before it gets a token.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,

        // After sign-in, choose which company this connection is for. Someone in one
        // company goes straight on. Someone in several is sent to /choose-company, which
        // makes the chosen one the session's active company and continues the flow. The
        // consent, and every token issued from it, is tied to that one company; to work
        // in another, the user reconnects and chooses again (list_my_companies says so).
        postLogin: companyPicker(inputs.companiesOf),

        // Puts the company into the access token as org_id. The server reads it from the
        // verified token, never from a tool argument, and still re-checks membership and
        // role in the database on every request (the role isn't in the token, because
        // it can change after the token is issued).
        customAccessTokenClaims: ({ referenceId }) => ({ org_id: referenceId }),
      }),

      // Client ID Metadata Documents: the preferred way for an AI app to identify
      // itself in the 2026-07-28 spec. Its client_id is an HTTPS URL, and this plugin
      // downloads and checks the document at that URL instead of storing a registration.
      cimd({
        fetchClientMetadataResource: inputs.fetchClientMetadataResource,
        // Apply the MCP 2026-07-28 rules: the document must have a name and redirect URIs.
        metadataProfile: "mcp-2026-07-28",
      }),

      // Companies (tenants), their members and each member's role.
      organization({
        // Whoever creates a company is its admin, so we only ever have member and admin.
        creatorRole: "admin",
        // Users can't create extra companies through the API. Each user gets one
        // personal company when they sign up (below), and joins others by invitation
        // (invite_member, then /accept-invitation).
        allowUserToCreateOrganization: false,
      }),
    ],

    databaseHooks: {
      session: {
        create: {
          // Every new session starts in the user's company, which the OAuth flow then ties
          // the token to. A user with no company yet (a first sign-up) gets a personal
          // company here, with them as its admin, so every user belongs to a company from
          // their first request.
          //
          // Why here and not in a user.create.after hook: Better Auth runs "after" hooks
          // once sign-up has finished, which is after this session already exists, so
          // the session would start without a company and the OAuth flow would stop.
          before: async (session, ctx) => {
            if (!ctx) return;
            const adapter = ctx.context.adapter;
            const membership = await adapter.findOne<{ organizationId: string }>({
              model: "member",
              where: [{ field: "userId", value: session.userId }],
            });
            const orgId = membership?.organizationId ?? (await createPersonalCompany(ctx, session.userId, inputs.onCompanyCreated));
            return { data: { ...session, activeOrganizationId: orgId } };
          },
        },
      },
    },
  } satisfies BetterAuthOptions;
}

// The company picker's rules, for the OAuth provider's postLogin option. A function of
// its own so the tests can check each rule without a browser.
export function companyPicker(companiesOf: AuthInputs["companiesOf"]) {
  return {
    page: "/choose-company",
    shouldRedirect: async ({ user, session, isContinuation }: PickerContext & { isContinuation: boolean }) => {
      const companies = (await companiesOf?.(user.id)) ?? [];
      if (companies.length <= 1) return false;
      // Back from the picker: carry on only if the session's company really is one of the
      // user's. The client decides to send the continue request, so it proves nothing by
      // itself. Anything else shows the picker again, never a guess.
      if (isContinuation) return !companies.includes(String(session.activeOrganizationId ?? ""));
      // A fresh connection always asks, so reconnecting is how to switch companies.
      return true;
    },
    consentReferenceId: async ({ user, session }: PickerContext) => {
      const orgId = session.activeOrganizationId;
      if (typeof orgId !== "string" || orgId === "") {
        throw new Error("The signed-in user has no company. Sign out and sign in again.");
      }
      // Never tie a token to a company the user has left since this session began.
      if (companiesOf && !(await companiesOf(user.id)).includes(orgId)) {
        throw new Error("You aren't a member of that company any more. Connect again and choose another.");
      }
      return orgId;
    },
  };
}

// The parts of Better Auth's postLogin context the picker reads.
interface PickerContext {
  user: { id: string };
  // activeOrganizationId is added by the organization plugin, so it is read as unknown.
  session: Record<string, unknown>;
}

// Creates the company a new user starts with, makes them its admin, and registers it in
// the tenants registry on the shared tier. Returns its ID.
//
// If the registration fails (Neon unreachable), the error stops this sign-up, and the
// company exists in D1 with no registry row, so /mcp refuses it with a clear message
// rather than guessing a database. The owner registers it by hand with
// npm run neon:tenant:step -- <orgId> shared (scripts/tenant-tier.ts).
async function createPersonalCompany(
  ctx: GenericEndpointContext,
  userId: string,
  onCompanyCreated: AuthInputs["onCompanyCreated"],
): Promise<string> {
  const adapter = ctx.context.adapter;
  const user = await ctx.context.internalAdapter.findUserById(userId);
  const now = new Date();
  const company = await adapter.create<{ id: string }>({
    model: "organization",
    data: {
      name: `${user?.name || user?.email || "My"}'s company`,
      // Slugs must be unique, and the user ID already is.
      slug: `personal-${userId}`.toLowerCase(),
      createdAt: now,
    },
  });
  await adapter.create({
    model: "member",
    data: { organizationId: company.id, userId, role: "admin" satisfies Role, createdAt: now },
  });
  await onCompanyCreated?.(company.id);
  return company.id;
}
