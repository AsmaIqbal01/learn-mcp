import { describe, expect, it } from "vitest";
import { currentModel, embed, embedWithWorkersAi } from "../src/retrieval/embed.js";
import { TEST_EMBEDDER, testEmbedOne } from "../src/retrieval/test-embedder.js";
import { BGE_M3, DIMENSIONS } from "../src/retrieval/vectors.js";

// embed() inside the Workers runtime. The tests run with EMBEDDINGS=test and remote
// bindings off (vitest.config.ts), so they never reach Workers AI.

// A stand-in for the AI binding that answers like bge-m3, or with whatever `answer` makes.
function fakeAi(answer: (texts: string[]) => unknown) {
  const calls: { model: string; texts: string[] }[] = [];
  const ai = {
    run: async (model: string, input: { text: string[] }) => {
      calls.push({ model, texts: input.text });
      return answer(input.text);
    },
  } as unknown as Pick<Ai, "run">; // a fake: the real binding's type has one overload per model
  return { ai, calls };
}

describe("embed()", () => {
  it("uses the test embedder in the tests, and says so", async () => {
    const result = await embed(["Discounts above 5% need approval."]);
    expect(result.model).toBe(TEST_EMBEDDER);
    expect(currentModel()).toBe(TEST_EMBEDDER);
    expect(result.vectors).toEqual([testEmbedOne("Discounts above 5% need approval.")]);
  });

  it("returns nothing for nothing, without calling a model", async () => {
    expect((await embed([])).vectors).toEqual([]);
  });
});

describe("embedWithWorkersAi (the AI binding)", () => {
  it("asks bge-m3 for every text and returns its 1,024-number vectors, labelled with the model", async () => {
    const { ai, calls } = fakeAi((texts) => ({ shape: [texts.length, DIMENSIONS], data: texts.map(() => new Array<number>(DIMENSIONS).fill(0.02)) }));
    const result = await embedWithWorkersAi(ai, ["one", "two", "three"]);
    expect(result.model).toBe(BGE_M3);
    expect(result.vectors).toHaveLength(3);
    expect(calls).toEqual([{ model: BGE_M3, texts: ["one", "two", "three"] }]);
  });

  it("fails loudly when the model returns vectors of the wrong length", async () => {
    const { ai } = fakeAi((texts) => ({ data: texts.map(() => new Array<number>(768).fill(0.02)) }));
    await expect(embedWithWorkersAi(ai, ["one"])).rejects.toThrow(/768 numbers, not 1024/);
  });

  it("fails loudly when the model returns fewer vectors than texts, or no data at all", async () => {
    await expect(embedWithWorkersAi(fakeAi(() => ({ data: [new Array<number>(DIMENSIONS).fill(0)] })).ai, ["one", "two"])).rejects.toThrow(
      /Expected 2 embeddings, got 1/,
    );
    await expect(embedWithWorkersAi(fakeAi(() => ({ request_id: "queued" })).ai, ["one"])).rejects.toThrow(/no "data" array/);
  });
});
