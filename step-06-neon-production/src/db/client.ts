import { Client } from "pg";

// The business database: Neon Postgres, reached with node-postgres (pg) over TCP.
// D1 stays for auth only; every sales row lives here.
//
// One new Client per call, closed before the call returns. A Worker must not keep a
// connection (or any request data) in memory between requests (book lesson 17.4), and a
// fresh Client per request is what Neon's pooled endpoint and, from step 6, Hyperdrive
// are built for. That's why DATABASE_URL is the *pooled* connection string.
export async function withDb<T>(env: Pick<Env, "DATABASE_URL">, work: (db: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.DATABASE_URL });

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
