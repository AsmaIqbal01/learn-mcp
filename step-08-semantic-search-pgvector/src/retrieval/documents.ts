import { companyTransaction } from "../sales/db.js";
import type { TenantContext } from "../tenant/context.js";
import { embed } from "./embed.js";
import { type SplitDocument } from "./split.ts";
import { toVectorLiteral } from "./vectors.ts";

// Replaces one of the caller's company's policy documents with a new version, for
// add_policy_document. The same steps as the embed script (scripts/embed.ts), inside the
// Worker: embed every rule through the AI binding, then write in one transaction.
//
// Embedding comes first, outside the transaction: it is the slow part and calls Workers AI.
// If it fails, nothing has been touched. Then one transaction deletes the old version
// (its passages go with it, on delete cascade) and writes the new one, so a search sees
// the old version or the new one, never half of each.

export interface StoredDocument {
  documentId: string;
  title: string;
  file: string;
  passages: number;
  replaced: boolean;
  model: string;
}

export async function replacePolicyDocument(
  caller: Pick<TenantContext, "orgId" | "database">,
  documentId: string,
  document: SplitDocument,
): Promise<StoredDocument> {
  const { model, vectors } = await embed(document.passages.map((passage) => passage.content));
  const file = `${documentId}.md`;

  const replaced = await companyTransaction(caller, async (query) => {
    // $1 is the company, added by the transaction helper.
    const old = await query("delete from policy_documents where org_id = $1 and document_id = $2 returning document_id", [documentId]);
    await query("insert into policy_documents (org_id, document_id, title, file) values ($1, $2, $3, $4)", [documentId, document.title, file]);
    // One statement for every rule: unnest turns the arrays into one row per rule.
    await query(
      `insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model)
       select $1, $2, rule.line, rule.content, rule.embedding::vector, $6
       from unnest($3::int[], $4::text[], $5::text[]) as rule (line, content, embedding)`,
      [
        documentId,
        document.passages.map((passage) => passage.line),
        document.passages.map((passage) => passage.content),
        vectors.map(toVectorLiteral),
        model,
      ],
    );
    return old.length > 0;
  });

  return { documentId, title: document.title, file, passages: document.passages.length, replaced, model };
}
