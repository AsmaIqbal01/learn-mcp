-- 0008: row-level security. The database itself keeps each company's rows apart, as a
-- second guard behind the "org_id = $1" in every tool query (book lessons 19.8 and 19.9).
--
-- How the company gets here: each tool call runs in one transaction that starts with
--   select set_config('app.tenant_id', <the company from the verified token>, true)
-- (src/db/tenant.ts). The "true" makes it last for that transaction only, so a pooled
-- connection never carries one company's setting into the next request.
--
-- The policy compares each row's org_id with that setting:
-- - USING decides which rows a query can see, update or delete;
-- - WITH CHECK decides which rows it may write, so a row for another company is refused.
-- current_setting(..., true) gives NULL when no company is set (or '' on a pooled
-- connection after an earlier transaction). No org_id equals either, so a query with no
-- company sees nothing and can write nothing: it fails closed.
--
-- FORCE applies the policies to the tables' owner too. The policy is for every role, so
-- the owner's own scripts set the company the same way (scripts/seed-company.ts). A role
-- with BYPASSRLS still skips them: neondb_owner on Neon has it; the connector never does.
--
-- The tables: the six the connector role can reach (migration 0006). The other staging
-- copies from step 5 have no grant to it at all.

alter table categories        enable row level security;
alter table categories        force  row level security;
alter table customers         enable row level security;
alter table customers         force  row level security;
alter table products          enable row level security;
alter table products          force  row level security;
alter table orders            enable row level security;
alter table orders            force  row level security;
alter table order_items       enable row level security;
alter table order_items       force  row level security;
alter table staging.flat_sales enable row level security;
alter table staging.flat_sales force  row level security;

create policy tenant_isolation on categories for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));
create policy tenant_isolation on customers for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));
create policy tenant_isolation on products for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));
create policy tenant_isolation on orders for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));
create policy tenant_isolation on order_items for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));
create policy tenant_isolation on staging.flat_sales for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- Row-level security doesn't apply to TRUNCATE: it would empty every company's rows at
-- once. The connector never had the right (0006); the owner gives it up here too. (An owner
-- can grant it back to itself, so this guards against accidents, not against the owner.)
revoke truncate on categories, customers, products, orders, order_items, staging.flat_sales from current_user;
