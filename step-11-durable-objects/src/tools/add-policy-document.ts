import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { replacePolicyDocument, type StoredDocument } from "../retrieval/documents.js";
import { MAX_DOCUMENT_CHARS, MAX_RULES, PolicyFormatError, splitRules, type SplitDocument } from "../retrieval/split.js";
import type { TenantContext } from "../tenant/context.js";
import { adminOnly, storeFailure, toolError } from "./tool-error.js";
import { writeLimit } from "./write-limit.js";

// The document's short name and its whole text. Never a company: the document goes to the
// caller's company, from the verified token. The text may be longer than the limit here
// so that an oversized document gets the clear message below, not a bare schema error;
// the schema still caps what the server will read at all.
const inputSchema = z.strictObject({
  document_id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "Use lowercase letters, digits and hyphens, such as returns or credit-terms.")
    .describe(
      "The document's short name, such as returns or credit-terms. A document with the same name in this company is " +
        "replaced, so use list names consistently.",
    ),
  text: z
    .string()
    .max(5 * MAX_DOCUMENT_CHARS)
    .describe(
      'The whole document as Markdown: a title line ("# Returns and refunds"), then each rule on its own line, ' +
        `numbered "1. ", "2. " and so on. At most ${MAX_RULES} rules and ${MAX_DOCUMENT_CHARS} characters. Lines are ` +
        "counted from the title, so citations match the document as written.",
    ),
});

const outputSchema = z.object({
  document_id: z.string(),
  title: z.string(),
  file: z.string().describe("The file name searches cite, such as returns.md."),
  passages: z.number().int().describe("Rules stored, one passage each."),
  replaced: z.boolean().describe("True when an earlier version of this document was replaced."),
  model: z.string().describe("The embeddings model the rules were embedded with."),
});

export function registerAddPolicyDocument(server: McpServer, caller: TenantContext): void {
  server.registerTool(
    "add_policy_document",
    {
      title: "Add policy document",
      description:
        "Company admins only. Add one of the company's sales policy documents, or replace it if one with the same " +
        "document_id exists, so search_sales_policy can find and cite its rules. The text must be Markdown with a " +
        'title line and numbered rules ("1. ...", "2. ..."), one per line. Each rule becomes one searchable passage, ' +
        "cited by its line. Only use text the user gave you; confirm with the user before replacing a document.",
      inputSchema,
      outputSchema,
      // Destructive: a document with the same name is replaced, and its old rules are gone.
      // Idempotent: sending the same document twice leaves the same rules.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ document_id, text }) => {
      const limited = await writeLimit(caller, "add_policy_document");
      if (limited) return limited;

      const refused = adminOnly(caller, "add or replace the company's policy documents");
      if (refused) return refused;

      let document: SplitDocument;
      try {
        document = splitRules(text);
      } catch (error) {
        if (error instanceof PolicyFormatError) {
          return toolError(`The document wasn't stored: ${error.message} Nothing was changed.`);
        }
        throw error;
      }

      let stored: StoredDocument;
      try {
        stored = await replacePolicyDocument(caller, document_id, document);
      } catch (error) {
        return storeFailure(
          "add_policy_document",
          error,
          "The document couldn't be stored just now, and nothing was changed: the previous version, if any, is still " +
            "in place. Try again in a moment.",
        );
      }

      const action = stored.replaced ? "Replaced" : "Added";
      return {
        content: [
          {
            type: "text",
            text: `${action} "${stored.title}" (${stored.file}): ${stored.passages} rules, now searchable with search_sales_policy.`,
          },
        ],
        structuredContent: {
          document_id: stored.documentId,
          title: stored.title,
          file: stored.file,
          passages: stored.passages,
          replaced: stored.replaced,
          model: stored.model,
        },
      };
    },
  );
}
