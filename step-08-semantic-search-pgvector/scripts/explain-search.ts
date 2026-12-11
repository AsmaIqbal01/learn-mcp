// Does the policy search use the HNSW index (migration 0013), and when does it start to
// matter? Shows Postgres's plan for the exact SQL search_sales_policy runs
// (POLICY_SEARCH_SQL in src/retrieval/rank.ts), as the connector role under row-level
// security, first at this step's size and then with many passages, and measures storage.
//
//   npm run explain:search
//
// Runs on a throwaway database on the local Docker Postgres (npm run db:test:up), never a
// Neon branch, with the test embedder: plans and sizes don't depend on which model made the
// numbers, only on how many there are.
import { fileURLToPath } from "node:url";
import pg from "pg";
import { POLICY_SEARCH_SQL } from "../src/retrieval/rank.ts";
import { TEST_EMBEDDER, testEmbed, testEmbedOne } from "../src/retrieval/test-embedder.ts";
import { toVectorLiteral } from "../src/retrieval/vectors.ts";
import { embedCompany, readPolicySet } from "./embed.ts";
import { migrate } from "./migrate.ts";
import { localAdminUrl } from "./retrieval-eval.ts";
import { seedCompany } from "./seed-company.ts";

const DEFAULT_ADMIN_URL = "postgres://postgres:postgres@localhost:54328/stockroom_test";
const SMALL = "org_explain_small"; // this step's size: one company's fifteen real rules
const LARGE = "org_explain_large"; // a company with many passages
const LARGE_PASSAGES = 20_000;
const QUESTION = "What's the biggest discount any order can ever get?";

// bge-m3's price (developers.cloudflare.com/workers-ai/platform/pricing, 2026-12-11).
const BGE_M3_DOLLARS_PER_MILLION_TOKENS = 0.012;
const BGE_M3_NEURONS_PER_MILLION_TOKENS = 1075;
const FREE_NEURONS_PER_DAY = 10_000;

async function on<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  client.on("error", () => {});
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

interface Run {
  plan: string[];
  rows: number;
  ms: number;
  usesHnsw: boolean;
}

// The search as one company, as the Worker runs it: connector role, company set, $1 the
// company. settings are extra SET LOCALs for this transaction only.
async function search(dbUrl: string, orgId: string, settings: Record<string, string>): Promise<Run> {
  return on(dbUrl, async (db) => {
    await db.query("begin");
    try {
      await db.query("set local role stockroom_app");
      await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      for (const [name, value] of Object.entries(settings)) await db.query("select set_config($1, $2, true)", [name, value]);
      const params = [orgId, toVectorLiteral(testEmbedOne(QUESTION)), TEST_EMBEDDER];
      const plan = (await db.query<{ "QUERY PLAN": string }>(`explain (analyze, costs off, summary on) ${POLICY_SEARCH_SQL}`, params)).rows.map(
        (row) => row["QUERY PLAN"],
      );
      // Timed on a second run: EXPLAIN ANALYZE's own run reads from disk into the cache first.
      const started = performance.now();
      const rows = (await db.query(POLICY_SEARCH_SQL, params)).rowCount ?? 0;
      return { plan, rows, ms: Math.round((performance.now() - started) * 10) / 10, usesHnsw: plan.some((line) => line.includes("policy_passages_embedding_hnsw")) };
    } finally {
      await db.query("rollback");
    }
  });
}

function show(title: string, run: Run): void {
  console.log(`\n── ${title}`);
  console.log(
    `   ${run.usesHnsw ? "Uses the HNSW index" : "Doesn't use the HNSW index"}; ${run.rows} of 3 passages returned; ${run.ms} ms (second run, cached)`,
  );
  // The question's 1,024 numbers, shortened: they say nothing about the plan.
  for (const line of run.plan) console.log(`   ${line.replace(/'\[[^\]]*\]'::vector/g, "'[the question, 1,024 numbers]'::vector")}`);
}

async function main(): Promise<void> {
  const adminUrl = localAdminUrl(process.env.EVAL_ADMIN_URL ?? DEFAULT_ADMIN_URL);
  const dbName = `explain_search_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const dbUrl = adminUrl.replace(/\/[^/?]+(\?|$)/, `/${dbName}$1`);
  await on(adminUrl, (db) => db.query(`create database ${dbName}`));
  try {
    await migrate(dbUrl);
    await seedCompany(dbUrl, SMALL);
    const documents = await readPolicySet("company-a");
    await embedCompany(dbUrl, SMALL, documents, async (texts) => testEmbed(texts));
    // Iterative scans as the server has them by default: off before pgvector 1.0 (Neon
    // runs 0.8), so set off explicitly to see what Neon does.
    const neonDefault = { "hnsw.iterative_scan": "off" };
    const asTheToolRuns = { "hnsw.iterative_scan": "strict_order" };

    console.log("1. At this step's size: one company, fifteen passages.");
    show("the search, as the tool runs it", await search(dbUrl, SMALL, asTheToolRuns));

    console.log(`\n2. Another company with ${LARGE_PASSAGES.toLocaleString()} passages, all about the same topic as the question`);
    console.log("   (each one the question's vector plus a little noise, so they are nearer to it than the small company's rules).");
    let started = performance.now();
    await on(dbUrl, async (db) => {
      // Bulk load the way you would for real: drop the index, load, build it once. Kept,
      // the index is updated on every insert, which took about ten minutes here.
      await db.query("drop index policy_passages_embedding_hnsw");
      await db.query(
        `insert into policy_documents (org_id, document_id, title, file)
         select $1, 'bulk-' || n, 'Bulk ' || n, 'bulk-' || n || '.md' from generate_series(0, $2::int / 10000) n`,
        [LARGE, LARGE_PASSAGES],
      );
      // "where g > 0" ties the noise to each row, so Postgres doesn't compute it once and copy it.
      await db.query(
        `insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model)
         select $1, 'bulk-' || ((g - 1) / 10000), ((g - 1) % 10000) + 1, 'Synthetic rule ' || g,
                (select array_agg(q.x + (random()::real - 0.5) * 0.02 order by q.i)
                 from unnest($4::real[]) with ordinality as q (x, i) where g > 0)::vector,
                $3
         from generate_series(1, $2::int) g`,
        [LARGE, LARGE_PASSAGES, TEST_EMBEDDER, testEmbedOne(QUESTION)],
      );
      console.log(`   Loaded in ${Math.round((performance.now() - started) / 1000)} s.`);
      started = performance.now();
      // The same definition as migration 0013.
      await db.query("create index policy_passages_embedding_hnsw on policy_passages using hnsw (embedding vector_cosine_ops)");
      console.log(`   Index built in ${Math.round((performance.now() - started) / 1000)} s.`);
      await db.query("analyze policy_passages");
    });

    show("the large company: index allowed", await search(dbUrl, LARGE, asTheToolRuns));
    show("the large company: exact search (index scans off)", await search(dbUrl, LARGE, { ...asTheToolRuns, enable_indexscan: "off" }));
    show("the small company, now beside the large one", await search(dbUrl, SMALL, asTheToolRuns));

    console.log("\n3. Why the search turns iterative scans on: the small company, with the planner pushed onto the index");
    console.log("   (enable_sort off, as a cached generic plan that ignores the company could do).");
    show("iterative scans off (Neon's default)", await search(dbUrl, SMALL, { ...neonDefault, enable_sort: "off" }));
    show("iterative scans on (strict_order, as the tool sets it)", await search(dbUrl, SMALL, { ...asTheToolRuns, enable_sort: "off" }));

    console.log("\n4. Storage, measured");
    const sizes = await on(dbUrl, async (db) =>
      (
        await db.query<{ passages: number; table_bytes: string; index_bytes: string }>(
          `select (select count(*)::int from policy_passages) as passages,
                  pg_table_size('policy_passages')::text as table_bytes,
                  pg_relation_size('policy_passages_embedding_hnsw')::text as index_bytes`,
        )
      ).rows[0]!,
    );
    const perThousand = (bytes: string) => ((Number(bytes) / sizes.passages) * 1000) / 1024 / 1024;
    console.table({
      "table, with its TOAST (MB per 1,000 passages)": perThousand(sizes.table_bytes).toFixed(2),
      "HNSW index (MB per 1,000 passages)": perThousand(sizes.index_bytes).toFixed(2),
      "together (MB per 1,000 passages)": (perThousand(sizes.table_bytes) + perThousand(sizes.index_bytes)).toFixed(2),
      "one vector alone (bytes: 4 x 1,024 + 8)": 4 * 1024 + 8,
    });

    console.log("5. Workers AI cost of embedding 1,000 passages with bge-m3 (estimate)");
    // Tokens from characters: about four characters a token for English. An estimate; the
    // real count depends on bge-m3's tokenizer.
    const rules = documents.flatMap((d) => d.passages.map((p) => p.content));
    const charsPerRule = rules.reduce((sum, rule) => sum + rule.length, 0) / rules.length;
    const tokensPerThousand = (charsPerRule / 4) * 1000;
    console.table({
      "characters per rule (this step's policies)": Math.round(charsPerRule),
      "tokens per 1,000 rules (about)": Math.round(tokensPerThousand),
      "neurons per 1,000 rules": Math.round((tokensPerThousand / 1e6) * BGE_M3_NEURONS_PER_MILLION_TOKENS * 10) / 10,
      "dollars per 1,000 rules": `$${((tokensPerThousand / 1e6) * BGE_M3_DOLLARS_PER_MILLION_TOKENS).toFixed(5)}`,
      "rules a day inside the free 10,000 neurons": Math.round(FREE_NEURONS_PER_DAY / ((tokensPerThousand / 1e6) * BGE_M3_NEURONS_PER_MILLION_TOKENS) * 1000).toLocaleString(),
    });
  } finally {
    await on(adminUrl, (db) => db.query(`drop database if exists ${dbName} with (force)`));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await main();
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error));
    process.exit(1);
  }
}
