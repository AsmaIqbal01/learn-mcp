import { env } from "cloudflare:workers";
import type { TenantContext } from "./context.js";
import { DatabaseBinding } from "./registry.js";

// The tenant router: which database holds this company's data. The tenant context
// already says which Hyperdrive binding, read from the registry once per request
// (src/tenant/context.ts); this turns the name into the binding itself.
//
// - shared tier:    env.HYPERDRIVE, the shared tables, where row-level security keeps
//                   companies apart;
// - dedicated tier: the company's own binding, such as env.HYPERDRIVE_ENTERPRISE, pointing
//                   at its own Neon database. The same migrations, connector role and
//                   policies run there too, so the company is still set per transaction.
//
// Only src/db/tenant.ts calls it. No tool, and no sales helper, knows which one it got.

export class TenantDatabaseMissing extends Error {}

export function databaseFor(ctx: Pick<TenantContext, "database">): Hyperdrive {
  // The name is checked again here, so nothing but a Hyperdrive binding name can ever
  // be looked up on env, whatever the registry row says.
  const name = DatabaseBinding.parse(ctx.database);
  // Read from env at call time, never kept: a test may swap a binding (query-check).
  const binding = (env as unknown as Record<string, unknown>)[name];
  if (!isHyperdrive(binding)) {
    // The registry names a binding this Worker doesn't have: cloudflare.config.ts is missing
    // it. Fail closed, never fall back to the shared database.
    throw new TenantDatabaseMissing(`This Worker has no Hyperdrive binding named ${name}.`);
  }
  return binding;
}

function isHyperdrive(value: unknown): value is Hyperdrive {
  return typeof value === "object" && value !== null && typeof (value as Hyperdrive).connectionString === "string";
}
