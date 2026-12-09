Live `/mcp` URL: https://learn-mcp-step-05.asma-mcp.workers.dev/mcp

# Step 05 notes

## What this step added

- **A business database.** Neon Postgres, reached from the Worker with node-postgres (`pg`) through `withDb()` in `src/db/client.ts`: one connection per request, closed before the request ends, with an error listener so a dropped connection becomes a tool error instead of a crash. D1 stays for sign-in only.
- **Neon branches.** `step-05` (what the deployed Worker uses) and `step-05-dev` (made from it, to experiment on), in project `wild-frog-39088978`. Step 6 branches from `step-05`, so it can never break this step.
- **A migration runner** (`scripts/migrate.ts`). It applies `db/migrations/NNNN_*.sql` in order, each file in its own transaction, records them in `schema_migrations`, refuses to run if an applied file was edited, and takes a lock so two runs can't overlap. It uses the owner's direct connection string from `.env.dev` / `.env.step-05`; the Worker never has it.
- **The sales data**, in four migrations: the flat spreadsheet (0001), then 1NF (0002), 2NF (0003) and 3NF (0004).
- **A seed script** (`scripts/seed-company.ts`) that copies the demo company's data, spreadsheet included, into my own company.
- **Three read-only sales tools** in place of the KV notes tools (the notes code, its resource and prompt, and the `NOTES` binding are gone). See [The tools](#the-tools).
- **Tests against a real Postgres** (Docker, `postgres:18`, the same major version as Neon's 18.7), not a mock.

## The spreadsheet and its anomalies

`staging.flat_sales` (migration 0001) is the demo company's sales spreadsheet as it arrived: 256 rows, one per order line, for 124 orders from 1 December 2025 to 30 November 2026. Every row repeats the customer's name, email and city and the product's name, category and price.

I showed three anomalies on `step-05-dev` (every change rolled back):

- **Update anomaly.** One fact is stored on many rows, so a change has to reach all of them. It already happened: Bluebell Pharmacy has **York** on 24 rows and **Harrogate** on 9, because it moved in September 2026 and only some rows were updated. And updating Corner Fresh Market's email on one order's rows left it with **two emails** (32 rows old, 2 rows new).
- **Insert anomaly.** A new product, Bin Bags (50), can't be added before someone buys it: `null value in column "order_no" ... violates not-null constraint`. A row is a sale, so a product without a sale has nowhere to go, unless you invent a fake order that then counts in every total.
- **Delete anomaly.** Cancelling order SO-0124 deleted its only row, and with it everything we knew about **Maple Street Bakery** (its only order) and **Baking Paper (50m)** (its only sale).

The cause: one row describes three things at once, a sale, a customer and a product.

## Normalizing, one form at a time

### 1NF: one value per cell (`0002_first_normal_form.sql`)

**Rule:** every cell holds one value, of one type, and each row has a key.

**What broke it:** three rows (SO-0121, SO-0122, SO-0123) held lists in `product_name`, `unit_price` and `quantity`, e.g. `'Dish Soap 1L; Sponges (pack of 10)' | '3.20; 2.10' | '4; 2'`. The database sees one string, so it can't total, join or check the values. `unit_price` and `quantity` were also text, so `'abc'` would have been accepted as a price.

**Fix:** `staging.sales_1nf`, one row per product per order, with `numeric(10,2)` prices and `integer` quantities, and the key `(org_id, order_no, product_name)`. `unnest()` walks the three lists side by side, so SO-0122 became Salted Crisps × 2, Oat Biscuits × 3 and Mixed Nuts × 1. **256 rows became 260 lines.** If a row's lists had different lengths, the NOT NULL columns would stop the migration instead of loading wrong data.

### 2NF: every column needs the whole key (`0003_second_normal_form.sql`)

**Rule:** 1NF, and no non-key column depends on only part of a key made of several columns.

**What broke it:** for each column of `sales_1nf`, do you need the whole key `(org_id, order_no, product_name)` to know it?

| Column | Depends on | |
|---|---|---|
| `order_date`, `customer_name`, `customer_email`, `customer_city` | `order_no` alone | partial: repeated on every line of an order |
| `product_category` | `product_name` alone | partial |
| `unit_price`, `quantity` | the whole key | fine: the price changed on 1 June 2026, so it belongs to the sale |

**Fix:** a table keyed by each part: `staging.orders_2nf` (124), `staging.products_2nf` (13) and `staging.order_lines_2nf` (260). `SELECT DISTINCT` collapses the copies; if one order's lines had disagreed, the primary key would have stopped the migration.

### 3NF: nothing but the key (`0004_third_normal_form.sql`)

**Rule:** 2NF, and no non-key column depends on another non-key column.

**What broke it:** in `orders_2nf`, `order_no → customer_email → customer_name, customer_city`. The city depends on the customer, not the order, and reaches the order only through the customer. That's exactly how Bluebell got two cities: one copy per order.

**Fix:** the final tables, in `public`:

- **customers**: one row each. Where copies disagreed, the latest order won, so Bluebell is in **Harrogate**.
- **categories**: 3NF alone doesn't require this (a category here is only a name), but a category is something the business names, renames and filters by, so it gets its own table: one spelling, renamed in one place, and it can exist before any product uses it.
- **products**: `list_price` is the price each product last sold at (cleaning products show the 10% rise, e.g. Dish Soap 3.52).
- **orders** and **order_items**.

### The copy on purpose: `order_items.unit_price`

It looks like a 3NF break, because `products.list_price` exists. But it's a different fact: the price **this sale** happened at. Cleaning products went up 10% on 1 June 2026; if past orders read the catalog price, every earlier invoice and revenue total would change with it. So the sale keeps its own price.

### Company in every key (book lesson 19.7)

Every table has `org_id` (the company from step 4's sign-in), every primary key starts with it (e.g. `(org_id, order_id)`), and every foreign key includes it. A row can only point at a row of the same company, and the database enforces that whatever the code does: an order in company `acme` pointing at a `demo` customer is refused with `Key (org_id, customer_id)=(acme, 1) is not present in table "customers"`.

### Constraints

- **NOT NULL** on every column.
- **CHECK**: quantity > 0; prices ≥ 0; emails lower case with an `@` and a domain; order numbers like `SO-0001`; names trimmed and length-limited; `org_id` uses the `company_id` domain (letters, digits, `-`, `_`, the same rule as `src/auth/identity.ts`).
- **UNIQUE** per company: category names, customer emails, product names, order numbers.
- **Generated IDs**, so renaming a customer or product changes nothing that points at it. Indexes on the foreign keys, which Postgres doesn't create by itself.

### Proof nothing was lost

| | flat | 1NF | 3NF |
|---|---|---|---|
| lines | 256 rows | 260 | 260 order items |
| units | | 882 | 882 |
| revenue | | 7222.21 | 7222.21 |

And the anomalies are gone: changing Corner Fresh's email is one row; Bin Bags (50) can be added with no sales; cancelling SO-0124 removes its item but keeps Maple Street Bakery and Baking Paper (50m).

## ER diagram

```mermaid
erDiagram
    categories ||--o{ products : "groups"
    customers  ||--o{ orders : "places"
    orders     ||--|{ order_items : "contains"
    products   ||--o{ order_items : "sold as"

    categories {
        text org_id PK
        bigint category_id PK
        text name "UNIQUE per company"
    }
    customers {
        text org_id PK
        bigint customer_id PK
        text name
        text email "UNIQUE per company"
        text city
    }
    products {
        text org_id PK
        bigint product_id PK
        bigint category_id FK
        text name "UNIQUE per company"
        numeric list_price "today's catalog price"
    }
    orders {
        text org_id PK
        bigint order_id PK
        text order_no "UNIQUE per company"
        bigint customer_id FK
        date order_date
    }
    order_items {
        text org_id PK
        bigint order_id PK
        bigint product_id PK
        int quantity
        numeric unit_price "price at the time of sale"
    }
```

Every foreign key includes `org_id`, e.g. `order_items (org_id, order_id) → orders (org_id, order_id)`.

## Seeding my own company

The demo data belongs to company `demo`. The tools will show the signed-in user's company only, so my company needs its own copy:

1. Sign in to the step 5 server (locally with `npm run dev`, or the deployed one) so the company exists.
2. Find its ID in the sign-in database:
   - local: `npx wrangler d1 execute learn-mcp-step-05-auth --local --command "select id, name from organization"`
   - deployed: the same with `--remote` instead of `--local` (I run this one myself).
3. Copy the demo data into it: `npm run neon:seed:dev -- <orgId>` for `step-05-dev`, or `npm run neon:seed:step -- <orgId>` for `step-05`.

The seed runs in one transaction and matches rows by natural key, so running it twice adds nothing.

My company (local sign-in database): "Umama's company", ID `1ZemwEf5kIOqraskWXhm9K5W7wyl4Zjw`, me as admin. Seeded on `step-05-dev` on 7 December 2026: 4 categories, 9 customers, 13 products, 124 orders and 260 order items, 7222.21 of revenue, the same as `demo`. Seeded again on 8 December after migration 0005, which added its own copy of the spreadsheet (256 rows) and nothing else. The deployed server has its own sign-in database, so it will give me a different company ID to seed on `step-05`.

## The tools

All three are read-only (`readOnlyHint: true`), take the company only from the verified token, and refuse any argument they don't define (strict input schemas), so a model can't pass SQL, a table name or a company ID.

| Tool | What it does |
|---|---|
| `describe_schema` | The five tables: purpose, columns and types, primary and foreign keys, unique and check rules (read from Postgres's own catalog, so they can't drift from the migrations), and how many rows **my company** has in each. |
| `answer_business_question` | One of ten fixed, parameterized questions: `monthly_revenue`, `top_products`, `top_customers`, `revenue_by_category`, `average_order_value`, `sales_by_city`, `repeat_customers`, `products_never_sold`, `lapsed_customers`, `price_changes`. Optional `from`/`to` dates and a row `limit`; `truncated` says when there's more. Money comes back as text ("7222.21") so no cent is lost. |
| `compare_designs` | One of three questions (`customer_details`, `revenue_by_category`, `product_list`) asked of both my company's old spreadsheet and the normalized tables, with each difference explained: Bluebell's two cities, the revenue the spreadsheet can't add up, the cells holding several products, and the prices kept on purpose. |

`list_company_members` (admins only) stays from step 4.

How the company is enforced: every query on a business table goes through `companyQuery()` in `src/sales/db.ts`, which always passes the caller's company as `$1`, and every statement filters on `org_id = $1` and joins on `org_id` as well as the ID. Step 6 adds row-level security so the database enforces it too.

Migration **0005** puts the company into `staging.flat_sales`'s key (it was `row_no` alone in 0001, which only worked while `demo` owned every row), so each company can have its own spreadsheet.

## Tenant isolation at this step

`test/isolation.test.ts` gives company B a secret customer, product, order and spreadsheet row ("Zebra Secret …"), then, for both an admin and a member of company A, runs **all ten questions and all three comparisons** and checks none mentions it. It also checks that:

- company B does see its own secret sale (so the checks above aren't passing on empty data);
- two people in the same company get the same answers (sales are company data, not personal data);
- `describe_schema` counts only the caller's own rows;
- a company ID smuggled into a tool argument is refused;
- a valid token naming a company the user doesn't belong to is refused with 403 before any tool runs;
- a new company with no sales gets empty answers, not someone else's.

## Running the migrations

| What | Command |
|---|---|
| Dev branch | `npm run neon:migrate:dev` |
| `step-05` branch, before deploying | `npm run neon:migrate:step` |
| Test Postgres (Docker) | `npm run db:test:up` / `npm run db:test:down` |

Never edit a migration once it has run on a branch; put the change in a new numbered file. The runner refuses an edited file.

## Tests

- `test/db.test.ts` (Workers runtime, against the Docker Postgres the run owns): `withDb` connects and survives a dropped connection; the flat table has 256 rows, 3 multi-product cells and Bluebell's two cities; 3NF keeps all 260 lines and 7222.21 of revenue; a cross-company foreign key is refused.
- `test/node/migrate.test.ts`: order, run-once, rollback of a failing file, refusal of an edited file.
- `test/node/seed.test.ts`: the seed copies every row, adds nothing a second time, never links to the demo's rows, and refuses `demo` and malformed IDs.
- `test/sales.test.ts`: the tool list (three read-only sales tools, no notes tools); `describe_schema` puts `org_id` first in every key; all ten questions answer; monthly revenue adds up to 7222.21; periods, limits and `truncated` work; bad dates, backwards periods, unknown questions and SQL arguments are refused; `compare_designs` finds Bluebell's cities, the list cells and the price changes, and says so when a company has no spreadsheet.
- `test/isolation.test.ts`: see above.

On this computer the full suite can run out of memory when every test file runs at once. `npx vitest run --maxWorkers=1` runs them one at a time: 87 passed, plus 6 in the Node suite (8 December 2026).

## Decisions and deviations

- **Driver: `pg`**, because step 6's Hyperdrive recommends it, so only the connection string changes then.
- **Own migration runner** rather than a framework, so every line can be read and explained.
- **Tests on Docker Postgres 18**, not a Neon test branch: free, offline, and the same major version as Neon.
- **Staging tables kept** (`staging.*`), so a later tool can compare the flat and normalized designs.
- **Bluebell's city**: the latest order wins. A real client should confirm this.
- **Local test runs** can fail with `Scrypt failed` or timeouts when the computer is low on memory (it has 3.9 GB). Those aren't code failures; closing programs and rerunning fixes them.

## Issues found in testing

- **Claude chose the wrong tool for the two-cities question.** Asked why the old spreadsheet showed a customer in two different cities, Claude called `answer_business_question` instead of `compare_designs`. It only used `compare_designs` once I named the tool in the prompt. The tool descriptions are unchanged for now; this is to fix and retest.
- **ChatGPT added a currency the data doesn't have.** Asked for total revenue, ChatGPT showed **$7,222.21**, but the sales data has no currency (money comes back as plain text such as "7222.21"). Claude gave the same figure and said the data doesn't name a currency. Not changed yet.

## Reflection

When the old spreadsheet showed Bluebell Pharmacy in two cities, I saw that the same facts were written in many places. In the normalized design, each fact lives in one table, so every update, insert and delete happens in one place. That makes the data much easier to keep correct.

I also learned that a product's price can mean different things: the current price in products, and the price on the day of the sale in order_items.unit_price. Keeping both is not a 3NF violation.

Testing in Claude and ChatGPT showed me that a working tool is not enough. Claude picked the wrong tool for the two-cities question until I gave it the tool's name, and ChatGPT added a $ sign even though the data has no currency. The model chooses a tool from its description and can add details that are not in the data, so I have to check answers against my database every time.

Tenant isolation is enforced on the server. The org_id comes from the sign-in token, never from the model, so a new company sees 0 revenue, not ours.

Next time I will write tool descriptions more carefully, and test each tool by name before I deploy.

**What I learned:** In a normalized design each fact lives in one table, so updates happen in one place, and a product's current price and its price on the day of sale are two different facts.

**What was hard, and how I got past it:** Claude kept picking the wrong tool for the two-cities question; I found the cause was the tool description, tested the tool by name, and checked the answer against my database.

**What I will learn next, on my own:** How to write clear MCP tool descriptions, so the model chooses the right tool without being told its name.
