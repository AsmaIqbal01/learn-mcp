import { companyTransaction } from "../sales/db.js";
import type { TenantContext } from "../tenant/context.js";
import { embed } from "./embed.js";
import { TEST_EMBEDDER } from "./test-embedder.ts";
import { BGE_M3, toVectorLiteral } from "./vectors.ts";

// Search by meaning, inside the caller's company only (book lessons 19.13 to 19.15).
//
// How a search stays inside one company: the company comes from the verified token
// (caller), never from the question; every query runs through companyTransaction, which
// sets app.tenant_id for row-level security and puts the company in $1 (src/db/tenant.ts);
// and each query also filters "org_id = $1" itself. A dedicated-tier company's caller
// carries its own database binding, so its search runs in its own database.
//
// How it cites or abstains: the nearest passages come back with their document, line and
// similarity (1 - cosine distance: 1 = same meaning, 0 = unrelated). Passages below the
// model's threshold are dropped; if none is left, the search abstains rather than hand the
// model the closest wrong rule. Search returns what is nearest, not what is right.

// The lowest similarity each model's results must reach. The test embedder's is the book's
// 0.3; bge-m3's starts at the book's 0.5 and is tuned on the question set (evals/).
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
  nearest: number | null; // the best similarity seen, for tuning the threshold; never a passage
  storedModels: string[]; // the models the company's passages were embedded with
}

// Three decimals: enough to compare with the threshold, short in the model's context.
const round = (value: number) => Math.round(value * 1000) / 1000;

// The nearest passages for a vector, with no threshold: the search tool and the question
// set (evals/) both start here.
export async function searchPolicies(caller: Pick<TenantContext, "orgId" | "database">, question: string): Promise<PolicySearch> {
  const { model, vectors } = await embed([question]);
  const threshold = thresholdFor(model);
  const vector = toVectorLiteral(vectors[0]!);

  const { rows, storedModels } = await companyTransaction(caller, async (query) => {
    // $1 is the company (added by the transaction helper), $2 the question's vector, $3 the
    // model: a question is compared only with passages embedded by the same model.
    const rows = await query<PolicyPassage>(
      `select p.document_id, d.title, d.file, p.line, p.content as text,
              1 - (p.embedding <=> $2::vector) as similarity
       from policy_passages p
       join policy_documents d on d.org_id = p.org_id and d.document_id = p.document_id
       where p.org_id = $1 and p.embedding_model = $3
       order by p.embedding <=> $2::vector
       limit ${MAX_PASSAGES}`,
      [vector, model],
    );
    // Only asked when nothing came back: does the company have passages from another model?
    const storedModels =
      rows.length > 0
        ? [model]
        : (await query<{ embedding_model: string }>("select distinct embedding_model from policy_passages where org_id = $1 order by 1")).map(
            (row) => row.embedding_model,
          );
    return { rows, storedModels };
  });

  const passages = rows.map((row) => ({ ...row, similarity: round(Number(row.similarity)) }));
  const nearest = passages[0]?.similarity ?? null;
  const close = passages.filter((passage) => passage.similarity >= threshold);
  const outcome: Outcome =
    close.length > 0 ? "found" : passages.length > 0 ? "not_close_enough" : storedModels.length > 0 ? "model_mismatch" : "no_policies";
  return { outcome, model, threshold, passages: close, nearest, storedModels };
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
  nearest: number | null;
}

// Products by meaning, from their descriptions (migration 0012), in the caller's company.
export async function searchProducts(
  caller: Pick<TenantContext, "orgId" | "database">,
  description: string,
  limit: number,
): Promise<ProductSearch> {
  const { model, vectors } = await embed([description]);
  const threshold = thresholdFor(model);
  const vector = toVectorLiteral(vectors[0]!);

  const { rows, embeddedOtherwise } = await companyTransaction(caller, async (query) => {
    const rows = await query<ProductMatch>(
      `select p.product_id::int as product_id, p.name, c.name as category, p.list_price::text as list_price, p.description,
              1 - (p.description_embedding <=> $2::vector) as similarity
       from products p
       join categories c on c.org_id = p.org_id and c.category_id = p.category_id
       where p.org_id = $1 and p.description_model = $3
       order by p.description_embedding <=> $2::vector
       limit $4`,
      [vector, model, limit],
    );
    const embeddedOtherwise =
      rows.length > 0
        ? 0
        : (await query<{ n: number }>("select count(*)::int as n from products where org_id = $1 and description_model is not null"))[0]!.n;
    return { rows, embeddedOtherwise };
  });

  const products = rows.map((row) => ({ ...row, similarity: round(Number(row.similarity)) }));
  const nearest = products[0]?.similarity ?? null;
  const close = products.filter((product) => product.similarity >= threshold);
  const outcome: Outcome =
    close.length > 0 ? "found" : products.length > 0 ? "not_close_enough" : embeddedOtherwise > 0 ? "model_mismatch" : "no_policies";
  return { outcome, model, threshold, products: close, nearest };
}
