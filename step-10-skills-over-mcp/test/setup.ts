import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Runs before each test file: creates the auth tables in the test's local D1 database.
// Already-applied migrations are skipped, so running it more than once is harmless.
await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);
