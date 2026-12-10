-- 0010: each company's own settings (book lesson 19.11): its currency, the month its
-- fiscal year starts, and the sales threshold it watches. One row per company, read and
-- written in that company's own transaction, like every business table. Runs in every
-- tenant database, so a dedicated company's settings live in its own database.
--
-- No shared default: a company with no row has no settings yet, and the tools say so and
-- ask an admin to set them (update_company_settings), rather than guess a currency.

create table company_settings (
  org_id                  text primary key,
  -- ISO 4217 code, such as USD or PKR.
  currency                text not null check (currency ~ '^[A-Z]{3}$'),
  -- 1 = January ... 12 = December.
  fiscal_year_start_month int not null check (fiscal_year_start_month between 1 and 12),
  sales_threshold         numeric(14, 2) not null check (sales_threshold >= 0),
  updated_at              timestamptz not null default now(),
  -- Who last changed them: a Better Auth user ID, from the verified token, never input.
  updated_by              text not null
);

-- The demo company's settings, so the seed script can copy them into a new company with
-- the rest of the demo data. Written before row-level security is turned on below, so
-- the owner needs no company set for it.
insert into company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
values ('demo', 'USD', 1, 5000.00, 'migration');

alter table company_settings enable row level security;
alter table company_settings force  row level security;

create policy tenant_isolation on company_settings for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- The Worker reads and sets its own company's settings. No DELETE: settings are changed,
-- never removed, and no TRUNCATE (row-level security doesn't apply to it).
grant select, insert, update on company_settings to stockroom_app;
revoke truncate on company_settings from current_user;
