import type { QueryResultRow } from "pg";
import { TEST_EMBEDDER } from "./test-embedder.ts";
import { BGE_M3, toVectorLiteral } from "./vectors.ts";

// The search itself: the SQL and the decision to cite or abstain. Pure, so the same code
// runs in the Worker (src/retrieval/search.ts, for the tools) and in Node (the question
// set, scripts/retrieval-eval.ts). A score from the question set is then a score of what
// the tools really do, not of a copy.
//
// Every query here runs through a CompanyQuery: a query inside one company's transaction,
// with app.tenant_id set for row-level security and the company as $1 (src/db/tenant.ts in
// the Worker, the eval's own transaction in Node). Nothing here chooses the company.

export type CompanyQuery = <T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]) => Promise<T[]>;

// The lowest similarity each model's results must reach. The test embedder's is the book's
// 0.3. bge-m3's is set from the question set (npm run eval:retrieval): see NOTES.md.
export const THRESHOLDS: Record<string, number> = {
  [TEST_EMBEDDER]: 0.3,
  [BGE_M3]: 0.5,
};

export function thresholdFor(model: string): number {
  const threshold = THRESHOLDS[model];
  if (threshold === undefined) throw new Error(`No similarity threshold is set for the model ${model}.`);
  return threshold;
}

export const MAX_PASSAGES = 3;

export interface PolicyPassage {
  document_id: string;
  title: string;
  file: string;
  line: number;
  text: string;
  similarity: number;
}

// Why the search found nothing to cite, so the tool can tell the model what to say.
export type Outcome = "found" | "not_close_enough" | "no_policies" | "model_mismatch";

export interface PolicySearch {
  outcome: Outcome;
  model: string;
  threshold: number;
  passages: PolicyPassage[]; // only those at or above the threshold; empty unless found
  candidates: PolicyPassage[]; // the nearest, before the threshold: for the question set only, never shown to the model
  nearest: number | null; // the best similarity seen
  storedModels: string[]; // the models the company's passages were embedded with
}

// Three decimals: enough to compare with the threshold, short in the model's context.
const round = (value: number) => Math.round(value * 1000) / 1000;

function outcomeOf(kept: number, seen: number, embeddedOtherwise: boolean): Outcome {
  return kept > 0 ? "found" : seen > 0 ? "not_close_enough" : embeddedOtherwise ? "model_mismatch" : "no_policies";
}

// The policy search, as one statement, so npm run explain:search can show the plan of
// exactly what the tool runs. $1 the company, $2 the question's vector, $3 the model.
export const POLICY_SEARCH_SQL = `select p.document_id, d.title, d.file, p.line, p.content as text,
       1 - (p.embedding <=> $2::vector) as similarity
from policy_passages p
join policy_documents d on d.org_id = p.org_id and d.document_id = p.document_id
where p.org_id = $1 and p.embedding_model = $3
order by p.embedding <=> $2::vector
limit ${MAX_PASSAGES}`;

// If Postgres uses the HNSW index (migration 0013, at many thousands of passages), keep
// scanning until enough rows pass the company filter, in distance order, instead of
// stopping at the index's first 40 candidates, which may all be other companies' rows. Off
// by default before pgvector 1.0, and Neon runs 0.8. For this transaction only (true), so
// a pooled connection never carries it to another request; ignored when no index is used.
export async function useIterativeScan(query: CompanyQuery): Promise<void> {
  // The company is always sent as $1 (src/db/tenant.ts), and Postgres refuses a parameter a
  // statement doesn't use, so this one names it, harmlessly.
  await query("select set_config('hnsw.iterative_scan', 'strict_order', true), $1::text as company", []);
}

export async function nearestPolicies(query: CompanyQuery, vector: number[], model: string, threshold = thresholdFor(model)): Promise<PolicySearch> {
  await useIterativeScan(query);
  // $1 is the company (added by the transaction), $2 the question's vector, $3 the model:
  // a question is compared only with passages embedded by the same model.
  const rows = await query<PolicyPassage>(POLICY_SEARCH_SQL, [toVectorLiteral(vector), model]);
  // Only asked when nothing came back: does the company have passages from another model?
  const storedModels =
    rows.length > 0
      ? [model]
      : (await query<{ embedding_model: string }>("select distinct embedding_model from policy_passages where org_id = $1 order by 1")).map(
          (row) => row.embedding_model,
        );

  const candidates = rows.map((row) => ({ ...row, similarity: round(Number(row.similarity)) }));
  const passages = candidates.filter((passage) => passage.similarity >= threshold);
  return {
    outcome: outcomeOf(passages.length, candidates.length, storedModels.length > 0),
    model,
    threshold,
    passages,
    candidates,
    nearest: candidates[0]?.similarity ?? null,
    storedModels,
  };
}

export interface ProductMatch {
  product_id: number;
  name: string;
  category: string;
  list_price: string;
  description: string;
  similarity: number;
}

export interface ProductSearch {
  outcome: Outcome;
  model: string;
  threshold: number;
  products: ProductMatch[];
  candidates: ProductMatch[];
  nearest: number | null;
}

// Products by meaning, from their descriptions (migration 0012).
export async function nearestProducts(
  query: CompanyQuery,
  vector: number[],
  model: string,
  limit: number,
  threshold = thresholdFor(model),
): Promise<ProductSearch> {
  const rows = await query<ProductMatch>(
    `select p.product_id::int as product_id, p.name, c.name as category, p.list_price::text as list_price, p.description,
            1 - (p.description_embedding <=> $2::vector) as similarity
     from products p
     join categories c on c.org_id = p.org_id and c.category_id = p.category_id
     where p.org_id = $1 and p.description_model = $3
     order by p.description_embedding <=> $2::vector
     limit $4`,
    [toVectorLiteral(vector), model, limit],
  );
  const embeddedOtherwise =
    rows.length > 0
      ? 0
      : (await query<{ n: number }>("select count(*)::int as n from products where org_id = $1 and description_model is not null"))[0]!.n;

  const candidates = rows.map((row) => ({ ...row, similarity: round(Number(row.similarity)) }));
  const products = candidates.filter((product) => product.similarity >= threshold);
  return {
    outcome: outcomeOf(products.length, candidates.length, embeddedOtherwise > 0),
    model,
    threshold,
    products,
    candidates,
    nearest: candidates[0]?.similarity ?? null,
  };
}
