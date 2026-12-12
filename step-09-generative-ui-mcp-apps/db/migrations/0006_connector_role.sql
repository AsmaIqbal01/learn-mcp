-- 0006: the connector role, the least-privilege login the Worker uses (through Hyperdrive).
--
-- Two roles from now on:
-- - the owner (neondb_owner on Neon) owns the tables and runs these migrations;
-- - stockroom_app, the connector, can read and write business rows and nothing else.
--   It can't create, alter or drop anything, can't TRUNCATE, can't read the migration
--   bookkeeping or the staging copies the tools don't use, and has no BYPASSRLS, so the
--   row-level security policies coming later in this step bind it on every query.
--
-- Why a migration and not the Neon console: a role made in the console or the API joins
-- neon_superuser, which carries BYPASSRLS and would skip every policy. A role made with
-- CREATE ROLE gets only what is granted below. (neondb_owner itself has BYPASSRLS; check
-- with: select rolbypassrls from pg_roles where rolname = current_user.)
--
-- No password here: this file is committed to a public fork. Set it per branch with
-- scripts/set-connector-password.ts, which reads it from a git-ignored .env file.

-- Roles belong to the whole Postgres server, not to one database, so the role may already
-- exist (the test database is wiped and migrated on every run): create it only once.
-- Every attribute is spelled out, though each "no" is also Postgres's default. They aren't
-- re-applied with ALTER ROLE, because only a role that itself has BYPASSRLS may name that
-- attribute there. test/roles.test.ts checks them on every run instead.
do $$
begin
  if not exists (select from pg_roles where rolname = 'stockroom_app') then
    create role stockroom_app with login nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  end if;
end
$$;

-- Nobody but the owner creates objects in the schemas (Postgres 15+ already revokes this
-- from PUBLIC on public; saying it keeps the rule visible and true on older databases).
revoke create on schema public from public;

grant usage on schema public, staging to stockroom_app;

-- The five business tables: read and write rows. Not TRUNCATE (row-level security
-- doesn't apply to it, so it could empty every company's rows at once), not REFERENCES
-- or TRIGGER.
grant select, insert, update, delete
  on categories, customers, products, orders, order_items
  to stockroom_app;

-- The generated IDs: inserting a row takes the next value from its identity sequence.
grant usage on all sequences in schema public to stockroom_app;

-- compare_designs reads the company's original spreadsheet, and nothing else in staging.
grant select on staging.flat_sales to stockroom_app;
