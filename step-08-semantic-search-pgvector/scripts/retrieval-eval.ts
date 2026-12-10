// The retrieval question set (book lesson 19.16): how well search_sales_policy finds the
// rule that answers a question, and abstains when no rule does.
//
//   npm run eval:retrieval        with the test embedder (--test-embedder): no network, the CI run
//   npm run eval:retrieval:real   with bge-m3 on Workers AI, from .env.ai: the measured run
//
// It loads the policy sets into two throwaway companies in a throwaway database on the
// local Docker Postgres (npm run db:test:up), never a Neon branch, then asks every question
// in evals/retrieval.json through the same search code the tool runs (src/retrieval/rank.ts),
// as the connector role under row-level security. It reports:
//
// - found in the top three: the expected rule is among the passages returned;
// - abstained correctly: an off-topic question got no passage at all;
// - false abstentions: a question the policies answer got no passage.
//
// Then a threshold sweep, to tune the model's threshold, and a comparison of search by
// words with search by meaning for questions that name a product by a code.
// It exits 1 if either number falls below the model's pass mark in evals/retrieval.json.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { z } from "zod";
import { testEmbed } from "../src/retrieval/test-embedder.ts";
import { type CompanyQuery, nearestPolicies, nearestProducts, type PolicyPassage, thresholdFor } from "../src/retrieval/rank.ts";
import { chooseEmbedder, type Embedder, embedCompany, readPolicySet } from "./embed.ts";
import { migrate } from "./migrate.ts";
import { seedCompany } from "./seed-company.ts";

const QUESTION_SET = join(import.meta.dirname, "..", "evals", "retrieval.json");
// The local Docker Postgres's superuser (test/test-database.ts), which may create and drop
// databases. Never a Neon string: the eval drops what it creates.
const DEFAULT_ADMIN_URL = "postgres://postgres:postgres@localhost:54328/stockroom_test";

const Expect = z.union([z.literal("abstain"), z.object({ file: z.string(), line: z.number().int().min(1) })]);
const QuestionSet = z.object({
  passMarks: z.record(z.string(), z.object({ found: z.number().int().min(0), abstained: z.number().int().min(0) })),
  questions: z.array(z.object({ company: z.string(), question: z.string().min(3), expect: Expect })).min(1),
  productCodes: z.object({ questions: z.array(z.object({ question: z.string().min(3), expect: z.string() })) }),
});
export type QuestionSet = z.infer<typeof QuestionSet>;
type Question = QuestionSet["questions"][number];

export async function readQuestionSet(file = QUESTION_SET): Promise<QuestionSet> {
  return QuestionSet.parse(JSON.parse(await readFile(file, "utf8")));
}

// The eval creates and drops a database, so it only ever runs on this machine's Postgres.
export function localAdminUrl(url: string): string {
  const { hostname } = new URL(url);
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostname)) {
    throw new Error(`The eval creates and drops a throwaway database, so it only runs on a local Postgres, not ${hostname}.`);
  }
  return url;
}

async function on<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  client.on("error", () => {}); // a dropped connection fails the query in progress instead
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

// One company's read, as the Worker does it: the connector role (no BYPASSRLS), inside a
// transaction with the company set, the company as $1. Read-only, and rolled back.
async function asCompany<T>(dbUrl: string, orgId: string, work: (query: CompanyQuery) => Promise<T>): Promise<T> {
  return on(dbUrl, async (db) => {
    await db.query("begin read only");
    try {
      await db.query("set local role stockroom_app");
      await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      const query: CompanyQuery = async (sql, params = []) => (await db.query(sql, [orgId, ...params])).rows;
      return await work(query);
    } finally {
      await db.query("rollback");
    }
  });
}

const orgFor = (set: string) => `org_eval_${set.replace(/-/g, "_")}`;
const isHit = (expect: Question["expect"], passage: PolicyPassage) =>
  expect !== "abstain" && passage.file === expect.file && passage.line === expect.line;

export interface Answer {
  question: Question;
  candidates: PolicyPassage[]; // the nearest three, before the threshold
}

export interface Score {
  threshold: number;
  answerable: number;
  offTopic: number;
  found: number; // expected rule among the passages returned
  abstained: number; // off-topic questions that got no passage
  falseAbstentions: number; // answerable questions that got no passage
}

// The decision the tool makes (src/retrieval/rank.ts): keep passages at or above the
// threshold, abstain if none is left. Scored here for any threshold, for the sweep.
export function score(answers: Answer[], threshold: number): Score {
  const s: Score = { threshold, answerable: 0, offTopic: 0, found: 0, abstained: 0, falseAbstentions: 0 };
  for (const { question, candidates } of answers) {
    const kept = candidates.filter((passage) => passage.similarity >= threshold);
    if (question.expect === "abstain") {
      s.offTopic++;
      if (kept.length === 0) s.abstained++;
    } else {
      s.answerable++;
      if (kept.some((passage) => isHit(question.expect, passage))) s.found++;
      if (kept.length === 0) s.falseAbstentions++;
    }
  }
  return s;
}

// Reciprocal rank fusion: each list gives a product 1 / (60 + its rank), and the sums are
// ranked. Rewards a product near the top of either list without comparing their scores,
// which are on different scales.
export function reciprocalRankFusion(lists: string[][], k = 60): string[] {
  const scores = new Map<string, number>();
  for (const list of lists) list.forEach((name, i) => scores.set(name, (scores.get(name) ?? 0) + 1 / (k + i + 1)));
  return [...scores.entries()].sort((x, y) => y[1] - x[1]).map(([name]) => name);
}

export interface EvalReport {
  model: string;
  threshold: number;
  answers: Answer[];
  atThreshold: Score;
  sweep: Score[];
  products: { question: string; expect: string; meaning: number | null; words: number | null; hybrid: number | null }[];
}

export async function runEval(adminUrl: string, set: QuestionSet, embedder: Embedder): Promise<EvalReport> {
  localAdminUrl(adminUrl);
  const dbName = `retrieval_eval_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const dbUrl = adminUrl.replace(/\/[^/?]+(\?|$)/, `/${dbName}$1`);
  await on(adminUrl, (db) => db.query(`create database ${dbName}`));
  try {
    await migrate(dbUrl);
    const sets = [...new Set(set.questions.map((q) => q.company))];
    for (const name of sets) {
      await seedCompany(dbUrl, orgFor(name));
      await embedCompany(dbUrl, orgFor(name), await readPolicySet(name), embedder);
    }

    // Every question in one call: one request to Workers AI for the measured run.
    const texts = [...set.questions.map((q) => q.question), ...set.productCodes.questions.map((q) => q.question)];
    const { model, vectors } = await embedder(texts);
    const threshold = thresholdFor(model);

    const answers: Answer[] = [];
    for (const [i, question] of set.questions.entries()) {
      const search = await asCompany(dbUrl, orgFor(question.company), (query) => nearestPolicies(query, vectors[i]!, model));
      answers.push({ question, candidates: search.candidates });
    }

    // Product codes: where in the top five each way of searching puts the expected product.
    const products: EvalReport["products"] = [];
    const catalog = orgFor(sets[0]!);
    for (const [j, { question, expect }] of set.productCodes.questions.entries()) {
      const vector = vectors[set.questions.length + j]!;
      const { meaning, words } = await asCompany(dbUrl, catalog, async (query) => ({
        meaning: (await nearestProducts(query, vector, model, 5, 0)).candidates.map((p) => p.name),
        // Search by words: Postgres full-text search over name and description, any word
        // of the question counting ("|"), best match first.
        words: (
          await query<{ name: string }>(
            `with q as (select replace(plainto_tsquery('english', $2)::text, '&', '|')::tsquery as q)
             select p.name
             from products p, q
             where p.org_id = $1 and to_tsvector('english', p.name || ' ' || coalesce(p.description, '')) @@ q.q
             order by ts_rank(to_tsvector('english', p.name || ' ' || coalesce(p.description, '')), q.q) desc, p.name
             limit 5`,
            [question],
          )
        ).map((row) => row.name),
      }));
      const rank = (list: string[]) => (list.indexOf(expect) >= 0 ? list.indexOf(expect) + 1 : null);
      products.push({
        question,
        expect,
        meaning: rank(meaning),
        words: rank(words),
        hybrid: rank(reciprocalRankFusion([meaning, words]).slice(0, 5)),
      });
    }

    const sweep: Score[] = [];
    for (let t = 20; t <= 80; t += 5) sweep.push(score(answers, t / 100));
    return { model, threshold, answers, atThreshold: score(answers, threshold), sweep, products };
  } finally {
    await on(adminUrl, (db) => db.query(`drop database if exists ${dbName} with (force)`));
  }
}

function print(report: EvalReport): void {
  const { model, threshold, answers, atThreshold: s } = report;
  console.log(`Retrieval question set, ${model}, threshold ${threshold}\n`);
  console.table(
    answers.map(({ question, candidates }) => {
      const kept = candidates.filter((p) => p.similarity >= threshold);
      const top = candidates[0];
      const verdict =
        question.expect === "abstain"
          ? kept.length === 0
            ? "abstained ✓"
            : "should abstain ✗"
          : kept.some((p) => isHit(question.expect, p))
            ? "found ✓"
            : kept.length === 0
              ? "false abstention ✗"
              : "missed ✗";
      return {
        company: question.company,
        question: question.question.length > 48 ? `${question.question.slice(0, 47)}…` : question.question,
        expected: question.expect === "abstain" ? "abstain" : `${question.expect.file}:${question.expect.line}`,
        nearest: top ? `${top.file}:${top.line}` : "-",
        similarity: top?.similarity ?? "-",
        verdict,
      };
    }),
  );
  console.log(`Found in the top three:  ${s.found}/${s.answerable}`);
  console.log(`Abstained correctly:     ${s.abstained}/${s.offTopic}`);
  console.log(`False abstentions:       ${s.falseAbstentions}\n`);

  console.log("Threshold sweep (★ = finds every answer and abstains on every off-topic question):");
  console.table(
    report.sweep.map((x) => ({
      threshold: x.threshold.toFixed(2),
      found: `${x.found}/${x.answerable}`,
      abstained: `${x.abstained}/${x.offTopic}`,
      "false abstentions": x.falseAbstentions,
      "": x.found === x.answerable && x.abstained === x.offTopic ? "★" : "",
    })),
  );

  console.log("Product codes: rank of the expected product in the top five (- = not there):");
  console.table(
    report.products.map((p) => ({ question: p.question, expected: p.expect, meaning: p.meaning ?? "-", words: p.words ?? "-", hybrid: p.hybrid ?? "-" })),
  );
}

// Run directly (npm run eval:retrieval*), not when a test imports these functions.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const set = await readQuestionSet();
    // A flag, not EMBEDDINGS=test in the npm script: setting a variable that way doesn't
    // work in the Windows shell npm uses.
    const embedder: Embedder = process.argv.includes("--test-embedder") ? async (texts) => testEmbed(texts) : chooseEmbedder();
    const report = await runEval(process.env.EVAL_ADMIN_URL ?? DEFAULT_ADMIN_URL, set, embedder);
    print(report);
    const mark = set.passMarks[report.model];
    if (!mark) {
      console.log(`No pass mark recorded for ${report.model} yet: record one in evals/retrieval.json once the threshold is tuned.`);
    } else {
      const { found, abstained } = report.atThreshold;
      const ok = found >= mark.found && abstained >= mark.abstained;
      console.log(`Pass mark for ${report.model}: found ${mark.found}, abstained ${mark.abstained}. ${ok ? "PASS" : "FAIL"}`);
      if (!ok) process.exit(1);
    }
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error));
    process.exit(1);
  }
}
