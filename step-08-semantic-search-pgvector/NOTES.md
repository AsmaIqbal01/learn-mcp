# Step 08 notes: search by meaning with pgvector

## Deployment and manual tests (2026-12-13)

**Live server:** https://learn-mcp-step-08.asma-mcp.workers.dev/mcp

Tested in Claude and ChatGPT as users of two companies:

| Company | Tier | Test | Result |
|---|---|---|---|
| A | shared (`HYPERDRIVE`) | Discount limit for a new customer | 15%, above that the sales manager approves |
| B | dedicated (`HYPERDRIVE_ENTERPRISE`) | Same question | 10%, above that the sales director approves |
| A | shared | A question about holidays, which the policies don't cover | Abstained, said the policies don't cover it |
| A | shared | "What do we sell that would suit a snack shelf?" (`find_products`) | Salted Crisps, Mixed Nuts and Oat Biscuits |

Screenshots in this folder:

- `claude.png`, `chatgpt.png`: the server connected
- `claude-company-a-signin.png`: signing in as company A
- `claude-company-a-list-companies.png`, `chatgpt-company-a-list-companies.png`: `list_my_companies` for A
- `claude-company-a-discount.png`, `chatgpt-company-a-discount.png`: A's 15% rule
- `claude-companyB.png`: B's 10% rule
- `claude-company-a-holiday-abstain.png`, `chatgpt-company-a-holiday-abstain.png`: the abstention
- `claude-company-a-product-search.png`: the snack shelf search

## Fixes made after deploying

**A junk tenants row.** Running `npm run neon:tenant:step -- B_ORG_ID dedicated
HYPERDRIVE_ENTERPRISE` with the placeholder left in created a tenants registry row for a
company called "B_ORG_ID", which doesn't exist. It was the only effect: the registry isn't
cached, and the script copies no data. The table has no DELETE policy on purpose, so the
Worker can never delete a company. The owner role, which bypasses row-level security,
removed that one row in a transaction that would have rolled back unless exactly one row
matched `org_id`, `tier` and `database_binding`. Afterwards A and B's rows were unchanged.

**`scripts/tenant-tier.ts` now refuses unknown companies.** Before it touches Neon, it
checks that the ID has a row in the sign-in database's `organization` table (D1), and
stops with "nothing was changed" if not, or if D1 can't be asked. `neon:tenant:step` asks
the deployed D1 (`--d1=remote`), and `neon:tenant:dev` asks the local copy (`--d1=local`).
The existing ID format check runs first, so the ID can't change the query.
`test/node/tenant-tier.test.ts` covers it with a fake Wrangler. My local D1 copy was never
migrated, so `neon:tenant:dev` refuses every ID until the auth migrations are applied
locally: the check fails closed.

**Products showed 0.** `embed:step` reported "products 0" for A because A and B had no
sales data at all on the step-08 branches. Each step gets a new D1, so signing up in step
8 gave the companies new IDs. The Neon branch, copied from step 7, still holds the earlier
steps' companies under their old IDs, and the seed was never run for the new ones. Fixed
by seeding each company into its own database, then embedding again:

    npm run neon:seed:step -- <A's orgId>
    npm run neon:seed:step -- <B's orgId> HYPERDRIVE_ENTERPRISE
    npm run embed:step -- <A's orgId> company-a
    npm run embed:step -- <B's orgId> company-b

Each company now has 13 products, all 13 embedded with bge-m3 (Salted Crisps included),
124 orders and 15 policy passages, in its own database only.

**Hyperdrive query caching was on.** `TENANCY.md` and `wrangler.jsonc` say query caching is
off for both step-08 Hyperdrive configs (`learn-mcp-step-08-db` and
`learn-mcp-step-08-enterprise`), but on Cloudflare it was on for both. I turned it off on
2026-12-14 with `cf hyperdrive edit`, which sends a PATCH. It changed only the caching
setting, and the Worker needed no redeploy. Afterwards `cf hyperdrive list` showed
`"disabled": true` for both.

The risk: Hyperdrive's cache doesn't see which company a transaction set, so for about 60
seconds a cached `SELECT` could have returned another tenant's result. The tests missed it
because they don't go through Hyperdrive: they connect straight to the local Docker Postgres.

## Test run (2026-12-13)

| Suite | Files | Tests |
|---|---|---|
| Worker tests (`npx vitest run --maxWorkers=2`) | 23 of 25 passed | 305 of 309 passed |
| Node script tests (`vitest.node.config.ts`) | 7 of 7 passed | 47 of 47 passed |

The 4 failures were timeouts at the 30-second test limit, not wrong results: three in
`test/tenancy/kv.test.ts` (each calls every tool in a loop) and one in
`test/router.test.ts`. The run took 19.7 minutes on a busy laptop. A plain `npm test`,
which starts every file at once, stalled for over 10 minutes before any test ran.
Re-run on their own (`npx vitest run test/tenancy/kv.test.ts test/router.test.ts`), both
files passed, 21 of 21 tests in 75 seconds, so the timeouts came from load on the machine.

**In CI (GitHub Actions run 49029074556, commit `63d046c`):** everything passed. Typecheck
passed after the workflow copies `.dev.vars.example` to `.dev.vars`; before that change it
failed with "Property 'BETTER_AUTH_SECRET' does not exist on type 'Env'". Worker tests: 25 of
25 files, 309 of 309 tests, in 38 seconds. Node script tests: 7 of 7 files, 47 of 47 tests.
`npm run eval:retrieval` with the test embedder: found 8, abstained 2, which meets its pass mark.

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

## Indexes, `EXPLAIN` and cost (`npm run explain:search`)

Measured on 2026-12-11 on the local Docker Postgres (pgvector 1.0) with the test embedder,
in a throwaway database, running the tool's own SQL (`POLICY_SEARCH_SQL` in
`src/retrieval/rank.ts`) as the connector role under row-level security. Times are the
second run of each query (cached), on a laptop; only the comparisons matter.

### At this step's size: no index is used

With one company's fifteen passages, Postgres reads that company's rows through the
primary key (`Bitmap Index Scan on policy_passages_pkey`), computes all fifteen distances
and sorts them (`Sort`, top-N heapsort). The HNSW index (migration 0013) exists but isn't
used: an exact search of fifteen rows is cheaper than walking the index, and it is exact.
It stays that way for a small company even beside a large one: the planner sees from the
statistics that this company has few rows.

### When the index starts to matter

| Search | Plan | Time |
|---|---|---|
| Company with 20,000 passages, index allowed | `Index Scan using policy_passages_embedding_hnsw` | 9 ms |
| Same company, index scans off (exact) | `Seq Scan`, then sort all 20,000 distances | 625 ms |
| Small company (15 passages) beside it | primary key, then sort 15 | 27 ms |

An exact search costs one distance per passage of the company: fine at hundreds, slow at
tens of thousands (the first, uncached exact run took 12.8 s, reading every vector from
disk). HNSW reads a small part of a graph instead. It is approximate: it can miss a
passage an exact search would find, a trade the question set would show.

Building the index costs too: loading 20,000 passages took 87 s with the index dropped, and
building it afterwards 209 s; with the index kept, the same load took about ten minutes,
because every insert updates the graph. Bulk loads drop the index and build it once.

### Why the search turns iterative scans on

The index is shared by every company. HNSW returns its nearest candidates (40 by default,
`hnsw.ef_search`), and only then do row-level security and `org_id = $1` drop other
companies' rows. With 20,000 passages from another company closer to the question, and the
planner pushed onto the index (`enable_sort` off, standing in for a cached plan that
doesn't know the company is small):

| Iterative scans | Passages returned | Plan detail |
|---|---|---|
| off (the default before pgvector 1.0; Neon runs 0.8.7) | **0 of 3** | `Rows Removed by Filter: 40` |
| `strict_order` (what `nearestPolicies` sets) | 3 of 3 | `Rows Removed by Filter: 19780`, 484 ms |

Without iterative scans the small company would be told its policies don't cover the
question: a false abstention caused by another company's data, though no row of theirs is
ever shown. So `useIterativeScan()` in `src/retrieval/rank.ts` sets
`hnsw.iterative_scan = strict_order` for the search's transaction only. The cost is visible
too: scanning 19,780 other rows to find three is slower than the exact search, which is why
the planner normally picks the exact path for a small company. At real scale with many
companies, the next steps would be a partial index per large company or per tier, or
partitioning by company; not needed at this size.

### Storage per 1,000 passages (measured)

| | MB per 1,000 passages |
|---|---|
| Table, with TOAST (vectors, text, row overhead) | 5.39 |
| HNSW index | 7.81 |
| Together | 13.20 |

One `vector(1024)` alone is 4 × 1,024 + 8 = 4,104 bytes (about 4 MB per 1,000); the table
adds the rule text and row overhead, and the index stores the vectors again plus the graph.

### Workers AI cost of embedding (estimate)

bge-m3 costs $0.012 per million input tokens, or 1,075 neurons per million, and the free
plan includes 10,000 neurons a day (Cloudflare's Workers AI pricing page, read 2026-12-11).
This step's rules average 84 characters, about 21 tokens at four characters a token (an
estimate: the real count depends on bge-m3's tokenizer).

| Per 1,000 rules | |
|---|---|
| Tokens | about 21,000 |
| Neurons | about 23 |
| Cost | about $0.00025 |
| Rules a day inside the free 10,000 neurons | about 440,000 |

Each search embeds one question too (about 15 tokens, a few hundredths of a neuron), so
storage, not embedding, is what grows the bill.

## Reflection

**What was hard and how I got past it:** The test suite failed again and again. I learned to check the environment first: the step-08 test database in Docker was stopped. Then I re-ran the failing tests on their own, and they passed, which showed the failures came from machine load, not from a bug. Now I check the environment and isolate a failure before I change any code.

**What I learned:** I knew a little about embeddings before. In this step I practiced them: each product description is stored as a vector, the question becomes a vector too, and pgvector returns the closest matches by cosine distance. That's why "snack shelf" found Salted Crisps: the match came from its description ("for a snack shelf or a meal deal"), not from its name. I also saw tenant isolation hold on the live deploy: company A got 15% and company B got 10%.

**What I'll learn next on my own:** I'll go deeper into how embeddings and the HNSW index work.
