import { beforeAll, describe, expect, it } from "vitest";
import { TEST_EMBEDDER } from "../src/retrieval/test-embedder.js";
import { addMemberTo, signUpTestUser, type TestUser } from "./auth.js";
import { callTool, useToken } from "./mcp.js";
import { asOwnerOf } from "./owner.js";
import { seedTestCompany } from "./sales.js";

// add_policy_document through /mcp, as an admin would use it from Claude or ChatGPT: the
// rules it stores are searchable at once, cited by the line they sit on in the text sent.

const RETURNS = [
  "# Returns and refunds",
  "",
  "1. Unopened goods may be returned within 21 days of delivery.",
  "2. Opened goods can't be returned unless they arrived damaged.",
  "3. Refunds go back as store credit, never cash.",
].join("\n");

const RETURNS_V2 = [
  "# Returns and refunds",
  "",
  "Updated after the December review.",
  "",
  "1. Unopened goods may be returned within 45 days of delivery.",
  "2. Damaged goods are replaced, not refunded.",
].join("\n");

interface Stored {
  document_id: string;
  title: string;
  file: string;
  passages: number;
  replaced: boolean;
  model: string;
}

let admin: TestUser;
let member: TestUser;
let other: TestUser; // another company's admin

async function rowsOf(orgId: string) {
  return asOwnerOf(orgId, async (db) => ({
    documents: (await db.query("select document_id, title, file from policy_documents where org_id = $1 order by 1", [orgId])).rows,
    passages: (
      await db.query("select document_id, line, content, embedding_model from policy_passages where org_id = $1 order by 1, 2", [orgId])
    ).rows,
  }));
}

async function add(user: TestUser, args: Record<string, unknown>) {
  useToken(user.token);
  const result = await callTool("add_policy_document", args);
  return { ...result, stored: result.structuredContent as unknown as Stored };
}

beforeAll(async () => {
  admin = await signUpTestUser("Policy Admin");
  member = await addMemberTo(admin, "Policy Member");
  other = await signUpTestUser("Policy Other");
  await seedTestCompany(admin.orgId);
  await seedTestCompany(other.orgId);
});

describe("add_policy_document", () => {
  it("stores each numbered rule as a passage on its own line, searchable at once", async () => {
    const { isError, stored, content } = await add(admin, { document_id: "returns", text: RETURNS });
    expect(isError).toBeFalsy();
    expect(stored).toEqual({
      document_id: "returns",
      title: "Returns and refunds",
      file: "returns.md",
      passages: 3,
      replaced: false,
      model: TEST_EMBEDDER,
    });
    expect(JSON.stringify(content)).toContain('Added \\"Returns and refunds\\" (returns.md): 3 rules');

    const { passages } = await rowsOf(admin.orgId);
    expect(passages.map((p) => p.line)).toEqual([3, 4, 5]);

    // The search cites the line the rule sits on in the text the admin sent.
    useToken(admin.token);
    const search = (await callTool("search_sales_policy", { question: "Can a customer send back opened goods?" })).structuredContent as {
      abstained: boolean;
      passages: { title: string; file: string; line: number; text: string }[];
    };
    expect(search.abstained).toBe(false);
    expect(search.passages[0]).toMatchObject({ title: "Returns and refunds", file: "returns.md", line: 4 });
  });

  it("replaces the whole earlier version, leaving none of its rules behind", async () => {
    const { stored } = await add(admin, { document_id: "returns", text: RETURNS_V2 });
    expect(stored).toMatchObject({ passages: 2, replaced: true });

    const { documents, passages } = await rowsOf(admin.orgId);
    expect(documents).toEqual([{ document_id: "returns", title: "Returns and refunds", file: "returns.md" }]);
    // The new lines (the note on line 3 isn't a rule), and nothing of version 1.
    expect(passages.map((p) => [p.line, p.content])).toEqual([
      [5, "1. Unopened goods may be returned within 45 days of delivery."],
      [6, "2. Damaged goods are replaced, not refunded."],
    ]);
  });

  it("gives the same result when the same document is sent twice", async () => {
    await add(admin, { document_id: "returns", text: RETURNS_V2 });
    const before = await rowsOf(admin.orgId);
    const { stored } = await add(admin, { document_id: "returns", text: RETURNS_V2 });
    expect(stored).toMatchObject({ passages: 2, replaced: true });
    expect(await rowsOf(admin.orgId)).toEqual(before);
  });

  it("refuses a member with a clear 403, and stores nothing", async () => {
    const before = await rowsOf(admin.orgId);
    const { isError, content } = await add(member, { document_id: "credit-terms", text: "# Credit\n\n1. Pay in 30 days." });
    expect(isError).toBe(true);
    expect(JSON.stringify(content)).toContain("Forbidden (403)");
    expect(await rowsOf(admin.orgId)).toEqual(before);
  });

  it("refuses a document with no title or no numbered rules, says why, and changes nothing", async () => {
    const before = await rowsOf(admin.orgId);
    for (const text of ["1. A rule with no title.", "# Credit terms\n\nPay us whenever you like.", ""]) {
      const { isError, content } = await add(admin, { document_id: "returns", text });
      expect(isError, text).toBe(true);
      expect(JSON.stringify(content)).toContain("Nothing was changed.");
    }
    expect(await rowsOf(admin.orgId)).toEqual(before);
  });

  it("refuses a document_id that isn't a short lowercase name", async () => {
    for (const document_id of ["Returns", "../returns", "returns policy", ""]) {
      const { isError } = await add(admin, { document_id, text: RETURNS });
      expect(isError, document_id).toBe(true);
    }
  });

  it("writes only to the caller's own company, even with the same document_id", async () => {
    const theirs = await rowsOf(other.orgId);
    await add(admin, { document_id: "returns", text: RETURNS });
    expect(await rowsOf(other.orgId)).toEqual(theirs);

    // The other company's admin adds its own "returns"; the first company's stays as it was.
    const mine = await rowsOf(admin.orgId);
    const { stored } = await add(other, { document_id: "returns", text: RETURNS_V2 });
    expect(stored.replaced).toBe(false);
    expect(await rowsOf(admin.orgId)).toEqual(mine);
  });
});
