import { z } from "zod";

// What every embedding in this server must be, whichever code made it: the Worker (through
// the AI binding), the Node embed script (through the Workers AI REST API) or the test
// embedder. No Workers-only imports, so the Node scripts can use this file too.

// The model the book uses (field guide F4): BAAI's bge-m3 on Workers AI.
export const BGE_M3 = "@cf/baai/bge-m3";

// bge-m3 makes 1,024 numbers per text, and the vector(1024) columns (migrations 0011 and
// 0012) accept nothing else.
export const DIMENSIONS = 1024;

// Workers AI takes at most 100 texts in one bge-m3 call; staying well under it keeps each
// call small.
export const BATCH_SIZE = 50;

export interface Embeddings {
  model: string; // stored beside every vector (embedding_model), so search compares like with like
  vectors: number[][];
}

// Thrown when a model returns something that isn't one 1,024-number vector per text.
export class EmbeddingShapeError extends Error {
  override name = "EmbeddingShapeError";
}

// Fails loudly rather than store a vector the search can't use. A wrong length would be
// refused by Postgres anyway, but only later and with a less helpful message.
export function checkVectors(vectors: number[][], expectedCount: number): number[][] {
  if (vectors.length !== expectedCount) {
    throw new EmbeddingShapeError(`Expected ${expectedCount} embeddings, got ${vectors.length}.`);
  }
  vectors.forEach((vector, index) => {
    if (vector.length !== DIMENSIONS) {
      throw new EmbeddingShapeError(`Embedding ${index + 1} has ${vector.length} numbers, not ${DIMENSIONS}. Is the model ${BGE_M3}?`);
    }
    if (!vector.every(Number.isFinite)) throw new EmbeddingShapeError(`Embedding ${index + 1} contains a number that isn't finite.`);
  });
  return vectors;
}

// bge-m3's answer for { text: [...] }: one vector per text in `data`. The SDK's type marks
// every field optional and allows other shapes (an async request id, a query's scores), so
// the answer is checked here rather than trusted.
const BgeM3Output = z.object({
  data: z.array(z.array(z.number())),
  shape: z.array(z.number()).optional(),
});

export function parseBgeM3(output: unknown, expectedCount: number): number[][] {
  const parsed = BgeM3Output.safeParse(output);
  if (!parsed.success) throw new EmbeddingShapeError(`${BGE_M3} returned no "data" array of embeddings.`);
  return checkVectors(parsed.data.data, expectedCount);
}

// Splits texts into batches, embeds each with `embedBatch` and checks every result.
export async function embedInBatches(
  texts: string[],
  embedBatch: (batch: string[]) => Promise<number[][]>,
): Promise<number[][]> {
  const vectors: number[][] = [];
  for (let start = 0; start < texts.length; start += BATCH_SIZE) {
    const batch = texts.slice(start, start + BATCH_SIZE);
    vectors.push(...checkVectors(await embedBatch(batch), batch.length));
  }
  return vectors;
}

// pgvector's text form, '[0.1,0.2,...]', passed as a parameter and cast with $n::vector.
export function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}
