// Every tenant database the Node scripts can reach, from the git-ignored .env file
// (.env.dev or .env.step-08, see .env.example). Each one is named by the Hyperdrive binding
// the Worker reaches it through, which is also the name the tenants registry uses:
//
//   MIGRATE_DATABASE_URL                          HYPERDRIVE, the shared database
//   MIGRATE_DATABASE_URL_HYPERDRIVE_ENTERPRISE    HYPERDRIVE_ENTERPRISE, a dedicated one
//
// and, for the connector role's password on each:
//
//   CONNECTOR_PASSWORD                            HYPERDRIVE
//   CONNECTOR_PASSWORD_HYPERDRIVE_ENTERPRISE      HYPERDRIVE_ENTERPRISE
//
// Each URL is the database OWNER's direct connection string. The scripts print binding
// names only, never a URL or a password.

export const SHARED = "HYPERDRIVE";
const BINDING = /^HYPERDRIVE(_[A-Z0-9_]{1,50})?$/;

export interface TenantDatabase {
  binding: string;
  ownerUrl: string;
}

export type Env = Record<string, string | undefined>;

// The shared database first, then every dedicated one in name order, so runs are repeatable.
export function tenantDatabases(environment: Env = process.env): TenantDatabase[] {
  const shared = environment.MIGRATE_DATABASE_URL;
  if (!shared) {
    throw new Error(
      "MIGRATE_DATABASE_URL is not set. Put the shared database's direct owner connection string " +
        "in .env.dev or .env.step-08 (see .env.example).",
    );
  }
  const dedicated = Object.entries(environment)
    .flatMap(([key, value]) => {
      const binding = key.startsWith("MIGRATE_DATABASE_URL_") ? key.slice("MIGRATE_DATABASE_URL_".length) : null;
      return binding !== null && BINDING.test(binding) && binding !== SHARED && value ? [{ binding, ownerUrl: value }] : [];
    })
    .sort((a, b) => a.binding.localeCompare(b.binding));
  return [{ binding: SHARED, ownerUrl: shared }, ...dedicated];
}

// One database by binding name: HYPERDRIVE (the default) or a dedicated one.
export function tenantDatabase(binding: string = SHARED, environment: Env = process.env): TenantDatabase {
  if (!BINDING.test(binding)) throw new Error(`"${binding}" isn't a binding name: use HYPERDRIVE or HYPERDRIVE_<NAME>.`);
  const found = tenantDatabases(environment).find((db) => db.binding === binding);
  if (!found) throw new Error(`MIGRATE_DATABASE_URL_${binding} is not set in your .env file (see .env.example).`);
  return found;
}

// The connector password for one database.
export function connectorPassword(binding: string = SHARED, environment: Env = process.env): string {
  const key = binding === SHARED ? "CONNECTOR_PASSWORD" : `CONNECTOR_PASSWORD_${binding}`;
  const password = environment[key];
  if (!password) throw new Error(`${key} is not set in your .env file (see .env.example).`);
  return password;
}
