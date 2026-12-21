import { env } from "cloudflare:workers";
import { testEmbed } from "./test-embedder.ts";
import { BGE_M3, embedInBatches, type Embeddings, parseBgeM3 } from "./vectors.ts";

// EMBEDDINGS isn't in cloudflare.config.ts (the deployed Worker leaves it unset), so `cf
// workers types` doesn't generate it; vitest.config.ts sets it to "test" for the tests.
declare global {
  namespace Cloudflare {
    interface Env {
      EMBEDDINGS?: string;
    }
  }
}

// Embeds text inside the Worker. A question must be embedded by the SAME model as the
// passages it is compared with: two models put meanings in different places, so their
// numbers can't be compared even when both have 1,024 of them. Each result says which
// model made it, and the search reads only passages stored with that model.
//
// Which embedder runs:
// - bge-m3 on Workers AI, through the AI binding (cloudflare.config.ts), in the deployed Worker
//   and in local dev (Workers AI has no local copy, so local dev calls Cloudflare);
// - the test embedder when EMBEDDINGS is "test", which vitest.config.ts sets, so the tests
//   need no network and no Cloudflare login.
export async function embed(texts: string[]): Promise<Embeddings> {
  if (texts.length === 0) return { model: currentModel(), vectors: [] };
  if (env.EMBEDDINGS === "test") return testEmbed(texts);
  return embedWithWorkersAi(env.AI, texts);
}

// The model embed() uses right now, for comparing with what a company's passages were
// stored with.
export function currentModel(): string {
  return env.EMBEDDINGS === "test" ? testEmbed([]).model : BGE_M3;
}

// The real model, given the binding explicitly so a test can hand it a fake one.
export async function embedWithWorkersAi(ai: Pick<Ai, "run">, texts: string[]): Promise<Embeddings> {
  const vectors = await embedInBatches(texts, async (batch) => parseBgeM3(await ai.run(BGE_M3, { text: batch }), batch.length));
  return { model: BGE_M3, vectors };
}
