-- 0009: the tenants registry. One row per company, saying which tier it is on and which
-- Hyperdrive binding reaches its data (TENANCY.md):
-- - shared:    the shared tables in this database, through the HYPERDRIVE binding;
-- - dedicated: its own Neon database, through its own binding, such as HYPERDRIVE_ENTERPRISE.
--
-- The Worker reads its own company's row on every request (src/tenant/registry.ts) and
-- refuses a company with no row, rather than guessing a database for it.
--
-- The registry lives in the shared database. This migration also runs in every dedicated
-- database (the same numbered migrations everywhere), where the table stays empty and unused.

create table tenants (
  org_id           text primary key,
  tier             text not null,
  database_binding text not null,
  created_at       timestamptz not null default now(),
  -- The tier and the binding must agree, so a row can't say "shared" and point at a
  -- dedicated database, or the other way round. The binding name is checked here too,
  -- because the Worker looks it up by name: only HYPERDRIVE or HYPERDRIVE_<NAME>.
  constraint tenants_tier_binding check (
    (tier = 'shared' and database_binding = 'HYPERDRIVE')
    or (tier = 'dedicated' and database_binding ~ '^HYPERDRIVE_[A-Z0-9_]{1,50}$')
  )
);

-- The same guard as every business table (migration 0008): a transaction sees and writes
-- only the company it set with set_config('app.tenant_id', ..., true).
alter table tenants enable row level security;
alter table tenants force  row level security;

-- Anyone may read their own company's row.
create policy tenant_read on tenants for select to public
  using (org_id = current_setting('app.tenant_id', true));

-- A new company is registered on the shared tier when it is created (at sign-up). The
-- policy allows only that: a row for the company that is set, on the shared tier.
create policy tenant_register on tenants for insert to public
  with check (
    org_id = current_setting('app.tenant_id', true)
    and tier = 'shared'
    and database_binding = 'HYPERDRIVE'
  );

-- Moving a company to another tier is the owner's job (scripts/tenant-tier.ts), still for
-- one company at a time. The connector gets no UPDATE grant (below), so this policy never
-- lets the Worker move a company to another database.
create policy tenant_move on tenants for update to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- The connector reads its row and registers a new company. It can't move or delete one,
-- or TRUNCATE the registry.
grant select, insert on tenants to stockroom_app;
revoke truncate on tenants from current_user;
