import { DIMENSIONS, type Embeddings } from "./vectors.ts";

// The test embedder: the book's "test-lexicon-v1" idea (field guide F4). NOT a real model.
//
// It turns text into 1,024 numbers with no network, the same way every time, so unit tests
// and CI need no Cloudflare login and give the same result on every machine. It knows a
// small fixed list of words for the ideas in sales policies (discounts, approvals, returns,
// credit terms) and puts each idea in its own slot, so "knock 15% off" and "discount" land
// in the same place. Any other word gets a slot from a hash of its spelling, so only the
// same word matches it.
//
// What it is good for: checking the pipeline (splitting, line numbers, storage, company
// scoping, the threshold and abstaining) with numbers you can predict. What it is not good
// for: measuring how well search by meaning works. Only the real model (bge-m3) can do that.
// Its vectors never mix with bge-m3's: each row records the model that made it.

export const TEST_EMBEDDER = "test-lexicon-v1";

// One slot per idea. The words are written in their simplest form; tokens() strips a
// trailing "s", "ed" or "ing" before looking them up.
const IDEAS: Record<string, string[]> = {
  discount: ["discount", "off", "reduction", "markdown", "cheaper", "percent", "price"],
  approval: ["approval", "approve", "manager", "sign", "signoff", "authorise", "authorize", "permission", "agree"],
  newcustomer: ["new", "first", "brand", "firsttime", "onboard"],
  return: ["return", "refund", "exchange", "back", "send"],
  opened: ["open", "unsealed", "used", "seal"],
  damaged: ["damage", "broken", "faulty", "defective", "leak"],
  credit: ["credit", "term", "account", "invoice", "net"],
  payment: ["pay", "paid", "payment", "due", "settle"],
  late: ["late", "overdue", "miss", "unpaid", "behind"],
  time: ["day", "week", "month", "within", "after"],
  limit: ["limit", "maximum", "max", "most", "cap", "ceiling", "up"],
  order: ["order", "purchase", "po", "basket"],
  customer: ["customer", "client", "buyer", "shop", "retailer"],
  receipt: ["receipt", "proof", "note"],
  bulk: ["bulk", "volume", "large", "quantity", "case", "pallet"],
  delivery: ["delivery", "deliver", "shipping", "ship", "collect", "collection"],
};

// Words with no meaning of their own here.
const STOP = new Set(
  "a an and are as at be by can could do does for from get gets give gives has have how i if in is it its may me might must my need needs no not of on or our should so that the their them then there they this to us we what when which who will with would you your".split(
    " ",
  ),
);

const IDEA_SLOT = new Map<string, number>();
Object.values(IDEAS).forEach((words, slot) => words.forEach((word) => IDEA_SLOT.set(word, slot)));
const FIRST_HASHED_SLOT = 64; // slots 0 to 63 are for ideas; words seen nowhere above hash into the rest

// "Discounts", "approved", "returning" -> "discount", "approve", "return". Crude, but the
// same text always gives the same words, which is all a test needs.
function stem(word: string): string {
  for (const ending of ["ing", "ed", "s"]) {
    if (word.length > ending.length + 2 && word.endsWith(ending)) {
      const base = word.slice(0, -ending.length);
      if (IDEA_SLOT.has(base)) return base;
      if (ending === "ed" && IDEA_SLOT.has(`${base}e`)) return `${base}e`; // approved -> approve
    }
  }
  return word.endsWith("s") && word.length > 3 ? word.slice(0, -1) : word;
}

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/purchase order/g, "po")
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "" && !STOP.has(word))
    .map(stem);
}

// FNV-1a: a small, fixed hash, so a word always lands in the same slot.
function hash(word: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < word.length; i++) {
    h ^= word.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

export function testEmbedOne(text: string): number[] {
  const vector = new Array<number>(DIMENSIONS).fill(0);
  for (const word of tokens(text)) {
    const slot = IDEA_SLOT.get(word) ?? FIRST_HASHED_SLOT + (hash(word) % (DIMENSIONS - FIRST_HASHED_SLOT));
    vector[slot] = (vector[slot] ?? 0) + 1;
  }
  const length = Math.hypot(...vector);
  // Text with no words at all: point it in a direction of its own, never a zero vector,
  // whose cosine distance to anything is undefined.
  if (length === 0) {
    vector[DIMENSIONS - 1] = 1;
    return vector;
  }
  return vector.map((value) => value / length);
}

export function testEmbed(texts: string[]): Embeddings {
  return { model: TEST_EMBEDDER, vectors: texts.map(testEmbedOne) };
}
