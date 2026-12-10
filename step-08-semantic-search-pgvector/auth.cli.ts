import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { buildAuthOptions } from "./src/auth/options.js";

// Only for Better Auth's CLI, which reads this file to generate the next D1 migration:
//
//   npm run auth:generate -- --output migrations/000N_what_changed.sql
//
// The CLI runs in Node, not in the Workers runtime, so it can't import src/auth/auth.ts
// (that file reads the D1 binding from cloudflare:workers). It uses the same options with
// placeholder values instead: generating the schema only needs the list of plugins.
//
// The CLI writes the SQL that turns the database it's given into the one the plugins
// need. So it gets an in-memory SQLite database (D1 is SQLite too) with every migration
// we already have applied: the output is then only the difference, ready to be the next
// migration file. The Worker never imports this file.
const database = new DatabaseSync(":memory:");
for (const file of readdirSync("migrations").filter((name) => name.endsWith(".sql")).sort()) {
  database.exec(readFileSync(`migrations/${file}`, "utf8"));
}

export const auth = betterAuth(
  buildAuthOptions({
    database,
    baseURL: "http://localhost:8787",
    secret: "schema-generation-only-not-a-real-secret",
    fetchClientMetadataResource: () => {
      throw new Error("The CLI never fetches client metadata.");
    },
  }),
);
