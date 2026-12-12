// Loads one company's sales policies for search by meaning: splits each document into one
// passage per rule, embeds every passage (and every product description), and stores them
// in the company's own database. Run it from the step folder:
//
//   npm run embed:dev  -- <orgId> <policy-set>    (your step-09-dev branches, from .env.dev)
//   npm run embed:step -- <orgId> <policy-set>    (the step-09 branches, from .env.step-09)
//
// <orgId> is the company's ID from the sign-in database (D1), and <policy-set> a folder
// under policies/, such as company-a. The company must be in the tenants registry: the
// script asks the registry which database holds the company (shared or dedicated) and
// writes there, so a dedicated company's passages never land in the shared database.
//
// Which model embeds:
// - bge-m3 on Workers AI, through its REST API, with WORKERS_AI_API_TOKEN and
//   WORKERS_AI_ACCOUNT_ID from .env.ai (git-ignored; see .env.example). Deliberately not
//   CLOUDFLARE_API_TOKEN: the Cloudflare CLI would pick that name up and deploy with it.
// - the test embedder, with EMBEDDINGS=test, for trying the script with no token.
//
// Run it again after changing a policy or the model: each document in the set is replaced
// whole (its old passages go with it), and every product description is embedded again.
// It never prints the token or a connection string.
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { splitRules, type Passage } from "../src/retrieval/split.ts";
import { testEmbed } from "../src/retrieval/test-embedder.ts";
import { BGE_M3, checkVectors, embedInBatches, type Embeddings, parseBgeM3, toVectorLiteral } from "../src/retrieval/vectors.ts";
import { SHARED, tenantDatabase } from "./databases.ts";

const ORG_ID = /^[A-Za-z0-9_-]{1,128}$/;
const POLICY_SET = /^[a-z0-9][a-z0-9-]{0,63}$/;
// The policies/ folder beside scripts/. A function, not a constant, because the tests also
// import this file inside the Workers runtime, where import.meta.dirname doesn't exist.
export function policiesDir(): string {
  return join(import.meta.dirname, "..", "policies");
}

export interface PolicyDocument {
  documentId: string; // the file name without .md, such as "discounts"
  file: string; // "discounts.md"
  title: string;
  passages: Passage[];
}

export type Embedder = (texts: string[]) => Promise<Embeddings>;

export interface EmbedResult {
  model: string;
  documents: number;
  passages: number;
  products: number;
}

// Every .md file in policies/<set>/, split into rules. Fails on the first document that
// can't be split, naming the file, before anything is embedded or written.
export async function readPolicySet(set: string, dir = policiesDir()): Promise<PolicyDocument[]> {
  if (!POLICY_SET.test(set)) throw new Error(`"${set}" isn't a policy set name: use a folder name under policies/, such as company-a.`);
  const folder = join(dir, set);
  const files = (await readdir(folder).catch(() => [])).filter((file) => file.endsWith(".md")).sort();
  if (files.length === 0) throw new Error(`No .md policy documents in policies/${set}/.`);
  return Promise.all(
    files.map(async (file) => {
      const documentId = basename(file, ".md");
      try {
        return { documentId, file, ...splitRules(await readFile(join(folder, file), "utf8")) };
      } catch (error) {
        throw new Error(`policies/${set}/${file}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
    }),
  );
}

// Which database holds the company: its binding in the tenants registry, which lives in the
// shared database. An unregistered company is refused rather than guessed.
export async function registryBinding(sharedOwnerUrl: string, orgId: string): Promise<string> {
  const client = new pg.Client({ connectionString: sharedOwnerUrl });
  client.on("error", (error) => console.error(`embed: database connection error: ${String(error)}`));
  await client.connect();
  try {
    await client.query("begin read only");
    // The registry is under forced row-level security too, so the owner names the company.
    await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
    const { rows } = await client.query<{ database_binding: string }>("select database_binding from tenants where org_id = $1", [orgId]);
    await client.query("rollback");
    const binding = rows[0]?.database_binding;
    if (!binding) throw new Error(`Company ${orgId} isn't in the tenants registry. Sign in once (or run npm run neon:tenant:*) first.`);
    return binding;
  } finally {
    await client.end();
  }
}

async function withClient<T>(connectionString: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString });
  client.on("error", (error) => console.error(`embed: database connection error: ${String(error)}`));
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

// Embeds and stores one company's policies and product descriptions, in its own database.
// Embedding happens first, outside any transaction (it is the slow part, and calls the
// network); then one short transaction writes everything, so the company has the new
// passages or the old ones, never half of each.
export async function embedCompany(ownerUrl: string, orgId: string, documents: PolicyDocument[], embedder: Embedder): Promise<EmbedResult> {
  if (!ORG_ID.test(orgId)) throw new Error(`"${orgId}" isn't a company ID: use letters, digits, - and _ only.`);

  return withClient(ownerUrl, async (client) => {
    // The company's product descriptions, read as the company (forced row-level security).
    await client.query("begin read only");
    await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
    const { rows: products } = await client.query<{ product_id: string; description: string }>(
      "select product_id, description from products where org_id = $1 and description is not null order by product_id",
      [orgId],
    );
    await client.query("rollback");

    // One embedding call for all of it; a passage and a question must come from one model.
    const passages = documents.flatMap((document) => document.passages);
    const texts = [...passages.map((passage) => passage.content), ...products.map((product) => product.description)];
    const { model, vectors } = await embedder(texts);
    // Exactly one 1,024-number vector per text, checked before anything is written.
    checkVectors(vectors, texts.length);
    const passageVectors = vectors.slice(0, passages.length);
    const productVectors = vectors.slice(passages.length);

    await client.query("begin");
    try {
      await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      let next = 0;
      for (const document of documents) {
        // Replace the document whole: deleting it deletes its old passages (on delete cascade).
        await client.query("delete from policy_documents where org_id = $1 and document_id = $2", [orgId, document.documentId]);
        await client.query("insert into policy_documents (org_id, document_id, title, file) values ($1, $2, $3, $4)", [
          orgId,
          document.documentId,
          document.title,
          document.file,
        ]);
        for (const passage of document.passages) {
          await client.query(
            `insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model)
             values ($1, $2, $3, $4, $5::vector, $6)`,
            [orgId, document.documentId, passage.line, passage.content, toVectorLiteral(passageVectors[next++]!), model],
          );
        }
      }
      for (const [index, product] of products.entries()) {
        await client.query(
          "update products set description_embedding = $3::vector, description_model = $4 where org_id = $1 and product_id = $2",
          [orgId, product.product_id, toVectorLiteral(productVectors[index]!), model],
        );
      }
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    }
    return { model, documents: documents.length, passages: passages.length, products: products.length };
  });
}

// bge-m3 through the Workers AI REST API, for this script on your machine (the Worker uses
// its AI binding instead). The token needs the "Workers AI Read" and "Workers AI Edit"
// permissions, and nothing else.
export function workersAiEmbedder(accountId: string, token: string): Embedder {
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${BGE_M3}`;
  return async (texts) => {
    const vectors = await embedInBatches(texts, async (batch) => {
      const response = await fetch(url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ text: batch }),
      });
      const body = (await response.json().catch(() => null)) as { success?: boolean; result?: unknown; errors?: { message?: string }[] } | null;
      if (!response.ok || !body?.success) {
        // Cloudflare's error messages name the problem (a bad token, a wrong account), never the token.
        const reason = body?.errors?.map((error) => error.message).join("; ") || response.statusText;
        throw new Error(`Workers AI refused the request (HTTP ${response.status}): ${reason}`);
      }
      return parseBgeM3(body.result, batch.length);
    });
    return { model: BGE_M3, vectors };
  };
}

export function chooseEmbedder(): Embedder {
  if (process.env.EMBEDDINGS === "test") return async (texts) => testEmbed(texts);
  const token = process.env.WORKERS_AI_API_TOKEN;
  const accountId = process.env.WORKERS_AI_ACCOUNT_ID;
  if (!token || !accountId) {
    throw new Error(
      "WORKERS_AI_API_TOKEN and WORKERS_AI_ACCOUNT_ID are not set. Put them in .env.ai (git-ignored, see .env.example), " +
        "or set EMBEDDINGS=test to try the script with the test embedder.",
    );
  }
  return workersAiEmbedder(accountId, token);
}

// Run directly (npm run embed:*), not when a test imports these functions.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [orgId, set] = process.argv.slice(2);
  if (!orgId || !set) {
    console.error(
      "Usage: npm run embed:dev -- <orgId> <policy-set>\n" +
        "<orgId> is the company's ID from the sign-in database, <policy-set> a folder under policies/ (such as company-a).",
    );
    process.exit(1);
  }
  try {
    const documents = await readPolicySet(set);
    const embedder = chooseEmbedder();
    const binding = await registryBinding(tenantDatabase(SHARED).ownerUrl, orgId);
    const result = await embedCompany(tenantDatabase(binding).ownerUrl, orgId, documents, embedder);
    console.log(`Embedded policies/${set} for company ${orgId} on ${binding} with ${result.model}:`);
    console.table({ documents: result.documents, passages: result.passages, products: result.products });
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error));
    process.exit(1);
  }
}
