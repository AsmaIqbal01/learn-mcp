import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { policiesDir, readPolicySet } from "../../scripts/embed.js";
import { MAX_RULES, PolicyFormatError, splitRules } from "../../src/retrieval/split.js";
import { TEST_EMBEDDER, testEmbed, testEmbedOne } from "../../src/retrieval/test-embedder.js";
import { checkVectors, DIMENSIONS, EmbeddingShapeError, parseBgeM3, toVectorLiteral } from "../../src/retrieval/vectors.js";

// The pieces of search by meaning that need no database: splitting a document into rules,
// the 1,024-number check, the test embedder, and the policy files themselves.

function cosine(a: number[], b: number[]): number {
  const dot = a.reduce((sum, value, i) => sum + value * (b[i] ?? 0), 0);
  return dot / (Math.hypot(...a) * Math.hypot(...b));
}

describe("splitRules: one passage per rule", () => {
  const doc = ["# Discounts", "", "Owner: the sales manager.", "", "1. Up to 5% without asking.", "2. Above 5% needs approval.", ""].join("\n");

  it("returns each numbered rule with its line in the file, title and blank lines counted", () => {
    expect(splitRules(doc)).toEqual({
      title: "Discounts",
      passages: [
        { line: 5, content: "1. Up to 5% without asking." },
        { line: 6, content: "2. Above 5% needs approval." },
      ],
    });
  });

  it("counts lines the same for a file saved with Windows line endings", () => {
    expect(splitRules(doc.replaceAll("\n", "\r\n"))).toEqual(splitRules(doc));
  });

  it("refuses a document it can't cite: no title, no rules, too many rules", () => {
    expect(() => splitRules("1. A rule with no title.")).toThrow(PolicyFormatError);
    expect(() => splitRules("# Discounts\n\nJust prose, no numbered rules.")).toThrow(/no numbered rules/);
    const many = ["# Big", ...Array.from({ length: MAX_RULES + 1 }, (_, i) => `${i + 1}. Rule ${i + 1}.`)].join("\n");
    expect(() => splitRules(many)).toThrow(/limit is 50/);
  });

  it("refuses a rule too long to be one rule", () => {
    expect(() => splitRules(`# Discounts\n\n1. ${"x".repeat(1000)}`)).toThrow(/line 3 has 1003 characters/);
  });
});

describe("vectors: exactly 1,024 numbers, or a loud failure", () => {
  const good = Array.from({ length: 2 }, () => new Array<number>(DIMENSIONS).fill(0.1));

  it("accepts one 1,024-number vector per text", () => {
    expect(checkVectors(good, 2)).toBe(good);
  });

  it("refuses the wrong count, the wrong length and a number that isn't finite", () => {
    expect(() => checkVectors(good, 3)).toThrow(/Expected 3 embeddings, got 2/);
    expect(() => checkVectors([new Array<number>(768).fill(0.1)], 1)).toThrow(/768 numbers, not 1024/);
    expect(() => checkVectors([[...new Array<number>(DIMENSIONS - 1).fill(0.1), Number.NaN]], 1)).toThrow(EmbeddingShapeError);
  });

  it("reads bge-m3's answer from its data array, and refuses an answer without one", () => {
    expect(parseBgeM3({ shape: [2, DIMENSIONS], data: good, pooling: "cls" }, 2)).toEqual(good);
    expect(() => parseBgeM3({ request_id: "async-123" }, 2)).toThrow(/no "data" array/);
  });

  it("writes pgvector's text form", () => {
    expect(toVectorLiteral([0.5, -1, 0])).toBe("[0.5,-1,0]");
  });
});

describe("the test embedder (not a real model)", () => {
  it("gives 1,024 numbers of length 1, the same every time", () => {
    const vector = testEmbedOne("Discounts above 5% need the sales manager's approval.");
    expect(vector).toHaveLength(DIMENSIONS);
    expect(Math.hypot(...vector)).toBeCloseTo(1, 10);
    expect(testEmbedOne("Discounts above 5% need the sales manager's approval.")).toEqual(vector);
    expect(testEmbed(["a", "b"]).model).toBe(TEST_EMBEDDER);
  });

  it("puts a question near the rule it is about, in other words than the rule's", () => {
    const question = testEmbedOne("Can I knock 15% off for a brand-new customer?");
    const discountRule = testEmbedOne("4. A new customer's first order may get at most 5% off, and only once their credit account is open.");
    const returnsRule = testEmbedOne("1. A customer may return unopened goods within 30 days of delivery for a full refund.");
    expect(cosine(question, discountRule)).toBeGreaterThan(cosine(question, returnsRule));
  });

  it("finds nothing in common between a policy rule and an unrelated question", () => {
    const question = testEmbedOne("What's the weather like in Lahore tomorrow?");
    const rule = testEmbedOne("1. Invoices are due within 14 days of the invoice date.");
    expect(cosine(question, rule)).toBe(0);
  });

  it("never returns a zero vector, even for text with no words", () => {
    expect(Math.hypot(...testEmbedOne("?!"))).toBeCloseTo(1, 10);
  });
});

describe("the policy sets", () => {
  for (const set of ["company-a", "company-b"]) {
    it(`${set}: discounts, returns and credit terms, each with numbered rules`, async () => {
      const documents = await readPolicySet(set);
      expect(documents.map((d) => d.documentId)).toEqual(["credit-terms", "discounts", "returns"]);
      for (const document of documents) {
        expect(document.passages.length, document.file).toBeGreaterThanOrEqual(4);
        // Rule N is numbered N, so a citation's line and the rule a person sees agree.
        document.passages.forEach((passage, i) => expect(passage.content, document.file).toMatch(new RegExp(`^${i + 1}\\. `)));
      }
    });
  }

  it("cites the line a person sees when they open the file", async () => {
    const [discounts] = (await readPolicySet("company-a")).filter((d) => d.documentId === "discounts");
    const lines = (await readFile(join(policiesDir(), "company-a", "discounts.md"), "utf8")).split(/\r?\n/);
    for (const passage of discounts!.passages) expect(lines[passage.line - 1]).toBe(passage.content);
  });

  it("gives company B a lower discount limit than company A", async () => {
    const limit = async (set: string) => {
      const [discounts] = (await readPolicySet(set)).filter((d) => d.documentId === "discounts");
      const rule = discounts!.passages.find((p) => /no order may get more than/i.test(p.content));
      return Number(rule?.content.match(/(\d+)%/)?.[1]);
    };
    expect({ a: await limit("company-a"), b: await limit("company-b") }).toEqual({ a: 15, b: 10 });
  });

  it("refuses a set name that isn't a folder name, and a set with no documents", async () => {
    await expect(readPolicySet("../secrets")).rejects.toThrow(/isn't a policy set name/);
    await expect(readPolicySet("no-such-company")).rejects.toThrow(/No \.md policy documents/);
  });
});
