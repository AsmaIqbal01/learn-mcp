import { describe, expect, it } from "vitest";
import { type Answer, localAdminUrl, readQuestionSet, reciprocalRankFusion, score } from "../../scripts/retrieval-eval.js";
import type { PolicyPassage } from "../../src/retrieval/rank.js";

// The eval's scoring, with hand-made answers, so a wrong count can't hide behind a model.

const passage = (file: string, line: number, similarity: number): PolicyPassage => ({
  document_id: file.replace(".md", ""),
  title: file,
  file,
  line,
  text: `rule on line ${line}`,
  similarity,
});

const answers: Answer[] = [
  // Expected rule second, at 0.4.
  { question: { company: "a", question: "q1", expect: { file: "d.md", line: 7 } }, candidates: [passage("d.md", 6, 0.6), passage("d.md", 7, 0.4)] },
  // Expected rule not in the top three at all.
  { question: { company: "a", question: "q2", expect: { file: "r.md", line: 5 } }, candidates: [passage("d.md", 8, 0.5)] },
  // Off-topic, nearest at 0.25.
  { question: { company: "a", question: "q3", expect: "abstain" }, candidates: [passage("d.md", 5, 0.25)] },
];

describe("score", () => {
  it("counts a find only when the expected rule is kept, and an abstention only when nothing is", () => {
    expect(score(answers, 0.3)).toEqual({ threshold: 0.3, answerable: 2, offTopic: 1, found: 1, abstained: 1, falseAbstentions: 0 });
    // At 0.2 the off-topic question keeps a passage: no longer an abstention.
    expect(score(answers, 0.2)).toMatchObject({ found: 1, abstained: 0 });
    // At 0.45 the expected rule (0.4) is dropped, though a wrong one is still kept.
    expect(score(answers, 0.45)).toMatchObject({ found: 0, abstained: 1, falseAbstentions: 0 });
    // At 0.65 everything is dropped: two false abstentions.
    expect(score(answers, 0.65)).toMatchObject({ found: 0, abstained: 1, falseAbstentions: 2 });
  });
});

describe("reciprocalRankFusion", () => {
  it("ranks first what is near the top of both lists", () => {
    expect(reciprocalRankFusion([["a", "b", "c"], ["b", "c", "a"]])).toEqual(["b", "a", "c"]);
  });
  it("keeps an item found by only one list", () => {
    expect(reciprocalRankFusion([["a"], ["z"]]).sort()).toEqual(["a", "z"]);
  });
});

describe("localAdminUrl", () => {
  it("allows only a local Postgres, because the eval drops what it creates", () => {
    expect(localAdminUrl("postgres://postgres:postgres@localhost:54328/stockroom_test")).toContain("localhost");
    expect(() => localAdminUrl("postgres://owner:pw@ep-example-123.neon.tech/neondb")).toThrow(/only runs on a local Postgres/);
  });
});

describe("evals/retrieval.json", () => {
  it("has twelve questions, six per company, one off-topic each, and a pass mark for each model", async () => {
    const set = await readQuestionSet();
    expect(set.questions).toHaveLength(12);
    for (const company of ["company-a", "company-b"]) {
      const mine = set.questions.filter((q) => q.company === company);
      expect(mine).toHaveLength(6);
      expect(mine.filter((q) => q.expect === "abstain")).toHaveLength(1);
    }
    expect(set.passMarks["test-lexicon-v1"]).toEqual({ found: 8, abstained: 2 });
    // From the measured run with bge-m3 (NOTES.md): every answer found, both off-topic abstained.
    expect(set.passMarks["@cf/baai/bge-m3"]).toEqual({ found: 10, abstained: 2 });
    expect(set.productCodes.questions).toHaveLength(3);
  });
});
