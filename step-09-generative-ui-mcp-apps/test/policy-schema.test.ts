import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db/client.js";
import { type CompanyQuery, useIterativeScan } from "../src/retrieval/rank.js";
import { asAdmin, asOwnerOf } from "./owner.js";
import { seedTestCompany } from "./sales.js";
import { TEST_DEDICATED_ADMIN_URL } from "./test-database.js";

// The search-by-meaning schema (migrations 0011 and 0012): pgvector in every tenant
// database, the policy tables, the product descriptions, and the rules that keep each
// company's passages its own. The tools that search them come in a later round; these
// tests check the tables themselves.

const MODEL = "test-schema";

// A vector literal pgvector accepts, '[x,x,...]', with the given number of entries.
function vector(dimensions: number, value = 0.5): string {
  return `[${new Array<number>(dimensions).fill(value).join(",")}]`;
}

// A fresh company ID per test file, so tests never collide in the shared test Postgres.
function companyId(label: string): string {
  return `policy_${label}_${crypto.randomUUID().slice(0, 8)}`;
}

// The Worker's own role (stockroom_app), for one company, in a transaction always rolled
// back: what a tool would be allowed to do.
async function asConnectorOf<T>(orgId: string, work: (db: Client) => Promise<T>): Promise<T> {
  return withDb(env.HYPERDRIVE, async (db) => {
    await db.query("begin");
    try {
      await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      return await work(db);
    } finally {
      await db.query("rollback").catch(() => {});
    }
  });
}

async function addDocument(db: Client, orgId: string, documentId: string): Promise<void> {
  await db.query("insert into policy_documents (org_id, document_id, title, file) values ($1, $2, 'Discounts', 'discounts.md')", [
    orgId,
    documentId,
  ]);
}

async function addPassage(db: Client, orgId: string, documentId: string, line: number, dimensions = 1024): Promise<void> {
  await db.query(
    `insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     values ($1, $2, $3, 'Discounts above 10% need a manager.', $4::vector, $5)`,
    [orgId, documentId, line, vector(dimensions), MODEL],
  );
}

describe("pgvector", () => {
  it("is installed in the shared database and in the dedicated one", async () => {
    const installed = async (connectionString: string) =>
      withDb({ connectionString }, async (db) => (await db.query("select extname from pg_extension where extname = 'vector'")).rowCount);
    expect(await asAdmin(async (db) => (await db.query("select 1 from pg_extension where extname = 'vector'")).rowCount)).toBe(1);
    expect(await installed(TEST_DEDICATED_ADMIN_URL)).toBe(1);
  });

  it("gives every embedding column exactly 1,024 dimensions, bge-m3's size", async () => {
    const columns = await asAdmin(async (db) =>
      (
        await db.query<{ column: string; type: string }>(
          `select c.relname || '.' || a.attname as column, format_type(a.atttypid, a.atttypmod) as type
           from pg_attribute a join pg_class c on c.oid = a.attrelid
           where c.relname in ('policy_passages', 'products') and a.attname in ('embedding', 'description_embedding')
           order by 1`,
        )
      ).rows,
    );
    expect(columns).toEqual([
      { column: "policy_passages.embedding", type: "vector(1024)" },
      { column: "products.description_embedding", type: "vector(1024)" },
    ]);
  });
});

describe("policy documents and passages", () => {
  const a = companyId("a");
  const b = companyId("b");

  it("refuses a passage whose embedding has the wrong number of dimensions", async () => {
    await expect(
      asOwnerOf(a, async (db) => {
        await addDocument(db, a, "discounts");
        await addPassage(db, a, "discounts", 5, 768);
      }),
    ).rejects.toThrow(/expected 1024 dimensions/);
  });

  it("refuses a passage with no model name, so no one can mix two models' numbers", async () => {
    await expect(
      asOwnerOf(a, async (db) => {
        await addDocument(db, a, "discounts");
        await db.query(
          `insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model)
           values ($1, 'discounts', 5, 'A rule.', $2::vector, null)`,
          [a, vector(1024)],
        );
      }),
    ).rejects.toMatchObject({ code: "23502" });
  });

  it("lets the Worker's role write and read its own company's passages", async () => {
    const seen = await asConnectorOf(a, async (db) => {
      await addDocument(db, a, "discounts");
      await addPassage(db, a, "discounts", 5);
      return (await db.query("select org_id, document_id, line from policy_passages")).rows;
    });
    expect(seen).toEqual([{ org_id: a, document_id: "discounts", line: 5 }]);
  });

  it("refuses, with WITH CHECK, a document or passage written for another company", async () => {
    // Company A's transaction tries to write rows that say they belong to company B.
    await expect(asConnectorOf(a, (db) => addDocument(db, b, "discounts"))).rejects.toMatchObject({ code: "42501" });
    await expect(
      asConnectorOf(a, async (db) => {
        await addDocument(db, a, "discounts");
        await addPassage(db, b, "discounts", 5);
      }),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("hides, with USING, another company's passages, even with no filter in the query", async () => {
    await asOwnerOf(b, async (db) => {
      await addDocument(db, b, "returns");
      await addPassage(db, b, "returns", 3);
    });
    const seenByA = await asConnectorOf(a, async (db) => (await db.query("select org_id from policy_passages")).rows);
    expect(seenByA.filter((row) => row.org_id === b)).toEqual([]);
    // Nor can A change or delete them: the policy hides them from UPDATE and DELETE too.
    const changed = await asConnectorOf(a, async (db) => (await db.query("update policy_passages set content = 'changed'")).rowCount);
    const deleted = await asConnectorOf(a, async (db) => (await db.query("delete from policy_documents")).rowCount);
    expect({ changed, deleted }).toEqual({ changed: 0, deleted: 0 });
    // B's rows are still there, unchanged.
    const stillThere = await asOwnerOf(b, async (db) => (await db.query("select content from policy_passages where org_id = $1", [b])).rows);
    expect(stillThere).toEqual([{ content: "Discounts above 10% need a manager." }]);
  });

  it("never lets a passage point at another company's document", async () => {
    // As the superuser, which skips row-level security, so only the foreign key can stop it.
    await expect(
      asAdmin(async (db) => {
        await db.query("begin");
        try {
          await addDocument(db, b, "only-in-b");
          await addPassage(db, a, "only-in-b", 1);
        } finally {
          await db.query("rollback");
        }
      }),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("deletes a document's passages with it, so a replaced document leaves nothing behind", async () => {
    const left = await asConnectorOf(a, async (db) => {
      await addDocument(db, a, "credit-terms");
      await addPassage(db, a, "credit-terms", 3);
      await addPassage(db, a, "credit-terms", 4);
      await db.query("delete from policy_documents where org_id = $1 and document_id = 'credit-terms'", [a]);
      return (await db.query("select count(*)::int as n from policy_passages where org_id = $1 and document_id = 'credit-terms'", [a])).rows[0]
        .n;
    });
    expect(left).toBe(0);
  });
});

describe("product descriptions", () => {
  const seeded = companyId("seeded");

  beforeAll(async () => {
    await seedTestCompany(seeded);
  });

  it("gives every demo product a description, with no embedding until npm run embed", async () => {
    const demo = await asOwnerOf("demo", async (db) =>
      (
        await db.query<{ products: number; described: number; embedded: number }>(
          `select count(*)::int as products, count(description)::int as described,
                  count(description_embedding)::int as embedded
           from products where org_id = 'demo'`,
        )
      ).rows[0],
    );
    expect(demo).toEqual({ products: 13, described: 13, embedded: 0 });
  });

  it("copies the descriptions into a seeded company", async () => {
    const descriptions = (orgId: string) =>
      asOwnerOf(orgId, async (db) => (await db.query("select name, description from products where org_id = $1 order by name", [orgId])).rows);
    const copied = await descriptions(seeded);
    expect(copied).toHaveLength(13);
    expect(copied).toEqual(await descriptions("demo"));
  });

  it("refuses an embedding without the model that made it", async () => {
    await expect(
      asOwnerOf(seeded, (db) =>
        db.query("update products set description_embedding = $2::vector where org_id = $1", [seeded, vector(1024)]),
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });
});

describe("the HNSW index (migration 0013)", () => {
  it("indexes policy passages for cosine distance, in the shared database and the dedicated one", async () => {
    const definition = async (db: Client) =>
      (await db.query<{ indexdef: string }>("select indexdef from pg_indexes where indexname = 'policy_passages_embedding_hnsw'")).rows.map(
        (row) => row.indexdef,
      );
    const shared = await asAdmin(definition);
    const dedicated = await withDb({ connectionString: TEST_DEDICATED_ADMIN_URL }, definition);
    for (const found of [shared, dedicated]) {
      expect(found).toHaveLength(1);
      // vector_cosine_ops: the index serves <=>, the operator the search orders by.
      expect(found[0]).toMatch(/USING hnsw \(embedding vector_cosine_ops\)/);
    }
  });

  it("turns iterative scans on for the search's transaction only", async () => {
    const orgId = companyId("iterative");
    await withDb(env.HYPERDRIVE, async (db) => {
      const query: CompanyQuery = async (sql, params = []) => (await db.query(sql, [orgId, ...params])).rows;
      const setting = async () => (await db.query<{ v: string | null }>("select current_setting('hnsw.iterative_scan', true) as v")).rows[0]!.v;
      // Use a vector first, so pgvector's library (and its settings) is loaded either way.
      await db.query("select '[1]'::vector");
      const before = await setting();
      await db.query("begin");
      await useIterativeScan(query);
      const inside = await setting();
      await db.query("rollback");
      expect(inside).toBe("strict_order");
      // Back to the server's default once the transaction ends, so a pooled connection
      // never carries it into another request.
      expect(await setting()).toBe(before);
    });
  });
});
