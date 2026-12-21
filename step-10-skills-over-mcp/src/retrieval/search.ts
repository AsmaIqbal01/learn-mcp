import { companyTransaction } from "../sales/db.js";
import type { TenantContext } from "../tenant/context.js";
import { embed } from "./embed.js";
import { nearestPolicies, nearestProducts, type PolicySearch, type ProductSearch } from "./rank.ts";

export type { Outcome, PolicyPassage, PolicySearch, ProductMatch, ProductSearch } from "./rank.ts";
export { MAX_PASSAGES, THRESHOLDS, thresholdFor } from "./rank.ts";

// Search by meaning, inside the caller's company only (book lessons 19.13 to 19.15).
//
// How a search stays inside one company: the company comes from the verified token
// (caller), never from the question; every query runs through companyTransaction, which
// sets app.tenant_id for row-level security and puts the company in $1 (src/db/tenant.ts);
// and each query also filters "org_id = $1" itself (src/retrieval/rank.ts). A
// dedicated-tier company's caller carries its own database binding, so its search runs in
// its own database.
//
// How it cites or abstains: the nearest passages come back with their document, line and
// similarity (1 - cosine distance: 1 = same meaning, 0 = unrelated). Passages below the
// model's threshold are dropped; if none is left, the search abstains rather than hand the
// model the closest wrong rule. Search returns what is nearest, not what is right.
//
// Embedding comes first, outside the transaction: it calls Workers AI, and a transaction
// shouldn't stay open while it waits.

export async function searchPolicies(caller: Pick<TenantContext, "orgId" | "database">, question: string): Promise<PolicySearch> {
  const { model, vectors } = await embed([question]);
  return companyTransaction(caller, (query) => nearestPolicies(query, vectors[0]!, model));
}

export async function searchProducts(
  caller: Pick<TenantContext, "orgId" | "database">,
  description: string,
  limit: number,
): Promise<ProductSearch> {
  const { model, vectors } = await embed([description]);
  return companyTransaction(caller, (query) => nearestProducts(query, vectors[0]!, model, limit));
}
