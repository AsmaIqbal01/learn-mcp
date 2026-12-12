import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { embedCompany, type Embedder, readPolicySet, registryBinding, workersAiEmbedder } from "../../scripts/embed.js";
import { migrate } from "../../scripts/migrate.js";
import { seedCompany } from "../../scripts/seed-company.js";
import { testEmbed } from "../../src/retrieval/test-embedder.js";
import { BGE_M3, DIMENSIONS } from "../../src/retrieval/vectors.js";
import { TEST_DATABASE_URL } from "../test-database.js";

// The embed script against a brand-new database on the local Docker Postgres with every
// real migration applied (as the superuser, which can create the vector extension), and
// the test embedder, so no network and no Workers AI account are needed.

const dbName = `embed_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const dbUrl = TEST_DATABASE_URL.replace(/\/[^/]+$/, `/${dbName}`);
const A = "org_embed_a";
const B = "org_embed_b";
const testEmbedder: Embedder = async (texts) => testEmbed(texts);

async function on<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

// What one company has, read as that company.
async function stored(orgId: string) {
  return on(dbUrl, async (db) => {
    await db.query("begin");
    await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
    const passages = (
      await db.query<{ document_id: string; line: number; embedding_model: string; dims: number }>(
        `select document_id, line, embedding_model, vector_dims(embedding) as dims
         from policy_passages where org_id = $1 order by document_id, line`,
        [orgId],
      )
    ).rows;
    const products = (
      await db.query<{ n: number; embedded: number; models: string[] }>(
        `select count(*)::int as n, count(description_embedding)::int as embedded,
                coalesce(array_agg(distinct description_model) filter (where description_model is not null), '{}') as models
         from products where org_id = $1`,
        [orgId],
      )
    ).rows[0]!;
    await db.query("rollback");
    return { passages, products };
  });
}

beforeAll(async () => {
  await on(TEST_DATABASE_URL, (db) => db.query(`create database ${dbName}`));
  await migrate(dbUrl);
  await seedCompany(dbUrl, A);
  await seedCompany(dbUrl, B);
});

afterAll(async () => {
  await on(TEST_DATABASE_URL, (db) => db.query(`drop database if exists ${dbName} with (force)`));
});

afterEach(() => vi.unstubAllGlobals());

describe("embedCompany", () => {
  it("stores one passage per rule, at its line, with the model that embedded it", async () => {
    const documents = await readPolicySet("company-a");
    expect(await embedCompany(dbUrl, A, documents, testEmbedder)).toEqual({
      model: "test-lexicon-v1",
      documents: 3,
      passages: 15,
      products: 13,
    });
    const { passages, products } = await stored(A);
    expect(passages).toHaveLength(15);
    // Rule 1 of discounts.md is on line 5: title, blank, owner line, blank, then the rules.
    expect(passages.filter((p) => p.document_id === "discounts").map((p) => p.line)).toEqual([5, 6, 7, 8, 9]);
    expect(new Set(passages.map((p) => p.embedding_model))).toEqual(new Set(["test-lexicon-v1"]));
    expect(new Set(passages.map((p) => p.dims))).toEqual(new Set([DIMENSIONS]));
    expect(products).toEqual({ n: 13, embedded: 13, models: ["test-lexicon-v1"] });
  });

  it("replaces a document whole when run again, leaving no old passages behind", async () => {
    const documents = await readPolicySet("company-a");
    await embedCompany(dbUrl, A, documents, testEmbedder);
    // The discounts document loses its last two rules: its old lines 8 and 9 must go too.
    const shorter = documents.map((d) => (d.documentId === "discounts" ? { ...d, passages: d.passages.slice(0, 3) } : d));
    await embedCompany(dbUrl, A, shorter, testEmbedder);
    const { passages } = await stored(A);
    expect(passages.filter((p) => p.document_id === "discounts").map((p) => p.line)).toEqual([5, 6, 7]);
    expect(passages).toHaveLength(13);
  });

  it("writes only to the company it was given", async () => {
    await embedCompany(dbUrl, A, await readPolicySet("company-a"), testEmbedder);
    expect((await stored(B)).passages).toEqual([]);
    expect((await stored(B)).products.embedded).toBe(0);
  });

  it("writes nothing when the model returns the wrong number of dimensions", async () => {
    const wrongModel: Embedder = async (texts) => ({ model: "wrong", vectors: texts.map(() => new Array<number>(768).fill(0.1)) });
    await expect(embedCompany(dbUrl, B, await readPolicySet("company-b"), wrongModel)).rejects.toThrow(/768 numbers, not 1024/);
    expect((await stored(B)).passages).toEqual([]);
  });

  it("refuses a company ID the server could never issue", async () => {
    await expect(embedCompany(dbUrl, "org:1; drop table products", [], testEmbedder)).rejects.toThrow(/isn't a company ID/);
  });
});

describe("registryBinding", () => {
  it("finds which database holds a company, and refuses one that isn't registered", async () => {
    await on(dbUrl, async (db) => {
      await db.query("begin");
      await db.query("select set_config('app.tenant_id', $1, true)", [B]);
      await db.query("insert into tenants (org_id, tier, database_binding) values ($1, 'dedicated', 'HYPERDRIVE_ENTERPRISE')", [B]);
      await db.query("commit");
    });
    expect(await registryBinding(dbUrl, B)).toBe("HYPERDRIVE_ENTERPRISE");
    await expect(registryBinding(dbUrl, "org_not_registered")).rejects.toThrow(/isn't in the tenants registry/);
  });
});

describe("workersAiEmbedder (bge-m3 over the REST API)", () => {
  it("sends the texts to bge-m3 with the token, and reads the vectors from the result", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const texts = (JSON.parse(String(init.body)) as { text: string[] }).text;
      const data = texts.map(() => new Array<number>(DIMENSIONS).fill(0.01));
      return Response.json({ success: true, errors: [], result: { shape: [texts.length, DIMENSIONS], data } });
    });
    const result = await workersAiEmbedder("acct123", "token-abc")(["one", "two"]);
    expect(result.model).toBe(BGE_M3);
    expect(result.vectors).toHaveLength(2);
    expect(calls[0]!.url).toBe("https://api.cloudflare.com/client/v4/accounts/acct123/ai/run/@cf/baai/bge-m3");
    expect(new Headers(calls[0]!.init.headers).get("authorization")).toBe("Bearer token-abc");
  });

  it("splits more than 50 texts into batches, well under Workers AI's 100", async () => {
    const sizes: number[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const texts = (JSON.parse(String(init.body)) as { text: string[] }).text;
      sizes.push(texts.length);
      return Response.json({ success: true, result: { data: texts.map(() => new Array<number>(DIMENSIONS).fill(0.01)) } });
    });
    await workersAiEmbedder("acct", "token")(Array.from({ length: 120 }, (_, i) => `text ${i}`));
    expect(sizes).toEqual([50, 50, 20]);
  });

  it("reports Cloudflare's reason for a refusal, and never the token", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ success: false, errors: [{ message: "Authentication error" }] }, { status: 401, statusText: "Unauthorized" }),
    );
    const failure = workersAiEmbedder("acct", "secret-token-xyz")(["one"]);
    await expect(failure).rejects.toThrow(/HTTP 401\): Authentication error/);
    await expect(failure).rejects.not.toThrow(/secret-token-xyz/);
  });
});
