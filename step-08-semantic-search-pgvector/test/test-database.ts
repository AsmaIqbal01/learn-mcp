// The local Docker Postgres the tests own (npm run db:test:up), never a Neon branch.
// Port 54328, not 5432, so it never collides with a Postgres you may already run
// (or with step 5's on 54325, or step 7's on 54327).
//
// Three logins, mirroring Neon (test-only passwords; this database exists only on your machine):
// - ADMIN: the container's superuser. Only global setup and the Node tests use it, to wipe
//   the database and create throwaway ones.
// - OWNER: owns the tables and runs the migrations, like neondb_owner on Neon. Unlike
//   neondb_owner it has no BYPASSRLS, so from step 6's row-level security on, the tests
//   prove the policies bind even the table owner.
// - CONNECTOR: the least-privilege role the Worker uses (migration 0006). The tests reach
//   it through the HYPERDRIVE binding (vitest.config.ts), as the deployed Worker does.
const HOST = "localhost:54328/stockroom_test";
export const TEST_ADMIN_URL = `postgres://postgres:postgres@${HOST}`;
export const TEST_OWNER_URL = `postgres://stockroom_owner:owner-test-only@${HOST}`;
export const TEST_CONNECTOR_URL = `postgres://stockroom_app:connector-test-only-0123456789@${HOST}`;

// The enterprise tier's dedicated database, a second database on the same local Postgres,
// standing in for its own Neon project. Same roles (roles belong to the whole server), same
// migrations. The tests reach it through the HYPERDRIVE_ENTERPRISE binding (vitest.config.ts).
const DEDICATED_HOST = "localhost:54328/stockroom_dedicated";
export const TEST_DEDICATED_DATABASE = "stockroom_dedicated";
export const TEST_DEDICATED_OWNER_URL = `postgres://stockroom_owner:owner-test-only@${DEDICATED_HOST}`;
export const TEST_DEDICATED_CONNECTOR_URL = `postgres://stockroom_app:connector-test-only-0123456789@${DEDICATED_HOST}`;
export const TEST_DEDICATED_ADMIN_URL = `postgres://postgres:postgres@${DEDICATED_HOST}`;

// Kept for the Node tests, which create throwaway databases as the superuser.
export const TEST_DATABASE_URL = TEST_ADMIN_URL;
