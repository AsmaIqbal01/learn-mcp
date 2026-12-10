-- 0011: search by meaning. Each company's sales policies, split into passages, each with
-- its embedding (book lessons 19.13 to 19.15, field guide F4).
--
-- A passage is one numbered rule of one document, stored with the document it came from
-- and the line it sits on, so every search result can be cited ("Discounts, line 5").
-- The embedding is the list of 1,024 numbers bge-m3 makes from the rule's text; the
-- search compares it with the question's embedding by cosine distance (<=>).
--
-- The company and the vector sit on the SAME row (policy_passages has both org_id and
-- embedding). Row-level security then filters the very rows the search sorts, and the
-- book measured that a separate embeddings table gives short results.

-- pgvector: the vector type, the <=> operator and its indexes. Installed per database, so
-- migrate-all puts it in the shared database and in every dedicated one. On Neon the
-- branch owner (neondb_owner) may create it. pgvector isn't a "trusted" extension, so in
-- the local test Postgres the superuser creates it first (test/global-setup.ts) and this
-- line finds it already there.
create extension if not exists vector;

-- One row per policy document a company has: its title and file, for citations.
create table policy_documents (
  org_id      company_id  not null,
  -- A short name from the file, such as 'discounts' (discounts.md). Never a company ID:
  -- the company is org_id, from the verified token.
  document_id text        not null check (document_id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  -- The document's first "# " heading, as people would cite it.
  title       text        not null check (title = trim(title) and length(title) between 1 and 200),
  -- The file it was loaded from, so a person can open it and find the line.
  file        text        not null check (file ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  updated_at  timestamptz not null default now(),
  primary key (org_id, document_id)
);

-- One row per rule: the passage the search returns.
create table policy_passages (
  org_id          company_id   not null,
  document_id     text         not null,
  -- The rule's line in the file, counting the title and blank lines, as a person reading
  -- the file would count them. The citation.
  line            int          not null check (line between 1 and 10000),
  -- The rule's text, as written. One rule, so it stays short.
  content         text         not null check (length(content) between 1 and 1000),
  -- bge-m3 makes exactly 1,024 numbers. pgvector refuses a vector of any other length,
  -- so a wrong model fails on insert, not later as a wrong answer.
  embedding       vector(1024) not null,
  -- Which model made the embedding ('@cf/baai/bge-m3', or the test embedder). A question
  -- is only compared with passages from the same model: numbers from two models don't
  -- mean the same thing, even when they have the same length.
  embedding_model text         not null check (length(embedding_model) between 1 and 100),
  primary key (org_id, document_id, line),
  -- The company is part of the key, so a passage can only belong to a document of its
  -- own company. Replacing a document deletes its old passages with it.
  foreign key (org_id, document_id) references policy_documents (org_id, document_id) on delete cascade
);

-- No vector index yet. At a dozen passages per company, Postgres reads the company's rows
-- and sorts them exactly, which is fast and exact; an approximate HNSW index starts to
-- matter at many thousands of passages per company (a later migration shows this with
-- EXPLAIN).

-- Row-level security, exactly as on every other business table (0008): USING decides
-- which rows a query can see, change or delete; WITH CHECK which rows it may write. Both
-- compare org_id with the company set for this transaction only (src/db/tenant.ts), so a
-- query with no company set sees nothing and writes nothing. FORCE binds the owner too.
alter table policy_documents enable row level security;
alter table policy_documents force  row level security;
alter table policy_passages  enable row level security;
alter table policy_passages  force  row level security;

create policy tenant_isolation on policy_documents for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));
create policy tenant_isolation on policy_passages for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- The Worker searches passages, and an admin's add_policy_document replaces a document's
-- passages, so the connector may read and write both, always inside its own company.
-- No TRUNCATE for anyone: row-level security doesn't apply to it.
grant select, insert, update, delete on policy_documents, policy_passages to stockroom_app;
revoke truncate on policy_documents, policy_passages from current_user;
