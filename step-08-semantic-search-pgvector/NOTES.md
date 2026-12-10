# Step 08 notes: search by meaning with pgvector

## Retrieval question set (`evals/retrieval.json`)

Twelve questions, six per company (`policies/company-a`, `policies/company-b`): five that the
policies answer and one off-topic question each, worded as a user would ask, not as the
policy reads. Each expects the file and line of the rule that answers it, or "abstain".
`npm run eval:retrieval` runs them with the test embedder (and CI runs it on every change);
`npm run eval:retrieval:real` runs them with bge-m3 on Workers AI. Both load the policies
into a throwaway database on the local Docker Postgres and search through the same code
the tools use (`src/retrieval/rank.ts`), as the connector role under row-level security.

### Measured run with bge-m3 (`@cf/baai/bge-m3`), 2026-12-11

| Measure | Result |
|---|---|
| Found in the top three | 10/10 |
| Abstained correctly (off-topic) | 2/2 |
| False abstentions | 0 |
| Threshold | 0.5 |

The full output is in `evals/real-run-2026-12-11.txt`. "Nearest" is the passage ranked
first; a question counts as found when the expected rule is anywhere in the top three
passages that reach the threshold.

| # | Company | Question | Expected | Nearest | Similarity | Verdict |
|---|---|---|---|---|---|---|
| 0 | company-a | Can I knock 15% off for a brand-new customer? | discounts.md:8 | discounts.md:8 | 0.671 | found ✓ |
| 1 | company-a | What's the biggest discount any order can ever get? | discounts.md:7 | discounts.md:7 | 0.614 | found ✓ |
| 2 | company-a | Can a customer send back goods they've already opened? | returns.md:6 | returns.md:6 | 0.722 | found ✓ |
| 3 | company-a | A shop's invoice is overdue. Can they still place orders? | credit-terms.md:7 | credit-terms.md:7 | 0.717 | found ✓ |
| 4 | company-a | Does a buyer get anything off for paying quickly? | credit-terms.md:9 | credit-terms.md:9 | 0.641 | found ✓ |
| 5 | company-a | What's the weather going to be like in Lahore tomorrow? | abstain | returns.md:7 | 0.357 | abstained ✓ |
| 6 | company-b | How much off can a rep give without permission? | discounts.md:5 | discounts.md:5 | 0.669 | found ✓ |
| 7 | company-b | Do pallet orders get a bulk discount? | discounts.md:9 | discounts.md:9 | 0.672 | found ✓ |
| 8 | company-b | A box arrived broken. What do we need for a refund? | returns.md:7 | returns.md:5 | 0.638 | found ✓ |
| 9 | company-b | Do we charge interest when a client pays late? | credit-terms.md:8 | credit-terms.md:8 | 0.68 | found ✓ |
| 10 | company-b | Can a brand-new customer buy on credit straight away? | credit-terms.md:6 | credit-terms.md:6 | 0.702 | found ✓ |
| 11 | company-b | Who won the cricket match last night? | abstain | returns.md:8 | 0.356 | abstained ✓ |

**Threshold sweep:**

| Threshold | Found | Abstained | False abstentions | All right |
|---|---|---|---|---|
| 0.20 | 10/10 | 0/2 | 0 | |
| 0.25 | 10/10 | 0/2 | 0 | |
| 0.30 | 10/10 | 0/2 | 0 | |
| 0.35 | 10/10 | 0/2 | 0 | |
| 0.40 | 10/10 | 2/2 | 0 | ★ |
| 0.45 | 10/10 | 2/2 | 0 | ★ |
| **0.50** | **10/10** | **2/2** | **0** | **★ (chosen)** |
| 0.55 | 10/10 | 2/2 | 0 | ★ |
| 0.60 | 10/10 | 2/2 | 0 | ★ |
| 0.65 | 7/10 | 2/2 | 3 | |
| 0.70 | 3/10 | 2/2 | 7 | |
| 0.75 | 0/10 | 2/2 | 10 | |
| 0.80 | 0/10 | 2/2 | 10 | |

**Threshold: kept at 0.5.** The threshold sweep showed a safe band from 0.40 to 0.60: at
every threshold in it, all ten answers were found and both off-topic questions abstained.
The off-topic questions' nearest passages scored 0.357 and 0.356, so anything above
0.36 abstains on both; at 0.35 neither abstains. Every expected rule scored at least 0.60
(all ten are still found at 0.60, and three drop out at 0.65). The lowest first-ranked
answer shown is 0.614 (row 1); row 8's expected rule isn't first, so its own score isn't
printed, but the sweep puts it at 0.60 or more. 0.5 sits in the middle of that band, so it has room on both
sides: a new question a little further from its rule, or an off-topic question a little
closer to one, still lands on the right side. A threshold at either edge of the band
would pass today's set and fail the first such question.

**Pass mark for bge-m3: found 10, abstained 2**, recorded in `evals/retrieval.json`. Any
change that makes the measured run find fewer, or abstain less, fails it.

**Row 8:** for "A box arrived broken. What do we need for a refund?" (company-b), the
passage ranked first was `returns.md:5` (unopened goods may be returned within 14 days,
0.638), not the expected `returns.md:7` (damage must be noted on the delivery note). The
expected rule was still in the top three above the threshold, so it counts as found, and
the model gets both rules to answer from. It is the one answer where the right rule isn't
first: a reminder that the tool returns three passages for a reason, and that the
question set measures top three, not top one.

### Search by words vs search by meaning (product codes)

Three questions name a product by a code-like size: "the 750ml spray", "the 50m roll",
"the 24 x 500ml pack". With bge-m3, search by meaning ranked all three expected products
first, as did search by words and the hybrid of the two:

| Question | Expected | Meaning | Words | Hybrid |
|---|---|---|---|---|
| Do we sell the 750ml spray? | Multi-Surface Spray 750ml | 1 | 1 | 1 |
| What's the price of the 50m roll? | Baking Paper (50m) | 1 | 1 | 1 |
| Is the 24 x 500ml pack still in the catalog? | Sparkling Water (24 x 500ml) | 1 | 1 | 1 |

So **hybrid search was not added**: search by words can't improve on first place,
and it would be one more query and one more thing to explain. Revisit it if real product
codes (SKUs) are added to the catalog.

(With the test embedder the same questions came out 3rd, 3rd and not found by meaning,
and 1st by words: that embedder only matches whole words it has seen, so it says nothing
about how bge-m3 handles them.)

### The test embedder's two misses

With the test embedder (`test-lexicon-v1`) the set scores **8/10 found, 2/2 abstained, 1
false abstention**. Its pass mark is set to exactly that, so CI fails if it gets worse.
The two misses are kept as written, not reworded to suit the embedder:

- **"A shop's invoice is overdue. Can they still place orders?"** (company-a, expects
  `credit-terms.md:7`). The test embedder links "orders" to the discount rules, which
  talk about orders, and has nothing linking "place orders" to an account on hold, so a
  discount rule comes first and the credit rule isn't in the top three.
- **"A box arrived broken. What do we need for a refund?"** (company-b, expects
  `returns.md:7`). It reads "arrived" and "arrive" as different words, so the damage rule
  scores 0.277, under its 0.3 threshold, and it abstains.

Both are limits of a word-list embedder, which is there to check the pipeline (splitting,
line numbers, company scoping, the threshold and citations) with no network. bge-m3 finds
both: row 3 ranks `credit-terms.md:7` first (0.717), and row 8 has `returns.md:7` in its
top three. Quality is measured only by the real-model run.
