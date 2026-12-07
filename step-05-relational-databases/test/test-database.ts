// The local Postgres the tests own, started by `npm run db:test:up` (see package.json).
// Port 54325, not 5432, so it never collides with a Postgres you may already run.
// Test-only credentials: this database holds nothing but test data.
export const TEST_DATABASE_URL = "postgres://postgres:postgres@localhost:54325/stockroom_test";
