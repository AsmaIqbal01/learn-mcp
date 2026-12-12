import { Client } from "pg";

// The business database: Neon Postgres, reached with node-postgres (pg) through
// Cloudflare Hyperdrive. D1 stays for auth only; every sales row lives here.
//
// The Worker passes env.HYPERDRIVE, whose connectionString points at Hyperdrive, not at
// Neon. Hyperdrive keeps a pool of warm connections to Neon close to the database, so a
// request doesn't pay for a new TLS handshake and login each time, and thousands of short
// requests share a few real connections instead of exhausting Neon's limit.
// Hyperdrive logs in as the connector role (migration 0006), which can read and write
// business rows but can't change the schema and has no BYPASSRLS.
//
// One new Client per call, closed before the call returns. Hyperdrive's docs say the
// same: create the client inside the request, never in global scope. A Worker must not
// keep a connection (or any request data) in memory between requests (book lesson 17.4),
// and with Hyperdrive holding the real pool, a new Client per call is cheap.
//
// The source is anything with a connectionString, so the tests can also open the owner's
// connection with the same helper.
export async function withDb<T>(source: { connectionString: string }, work: (db: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: source.connectionString });

  // Without a listener, a connection that drops mid-request (Neon scaling to zero, a
  // network blip) emits an "error" event nobody handles, which crashes the request.
  // With one, it is logged and the query in flight rejects, so the tool can return a
  // clear, recoverable error instead.
  client.on("error", (error) => {
    console.error(JSON.stringify({ event: "db_connection_error", error: String(error) }));
  });

  await client.connect();
  try {
    return await work(client);
  } finally {
    // Always close, even when the work failed. Ignore a failure to close: the request's
    // own result (or error) is what matters, and the socket goes away with the request.
    await client.end().catch(() => {});
  }
}
