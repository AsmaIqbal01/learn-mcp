-- 0014: each company's own playbook (step 10): its sales targets, product terms and
-- sign-off steps. The server turns it into the company-playbook skill for that company's
-- users only (src/skills/playbook.ts), and a company admin changes it with
-- update_company_playbook. One row per company, read and written in that company's own
-- transaction, like every business table. Runs in every tenant database, so a dedicated
-- company's playbook lives in its own database.
--
-- Plain data, never instructions: the skill quotes these values under a heading that says
-- so. The limits below repeat the tool's (src/skills/playbook.ts) as a last line of defence,
-- so a row can't grow past what the skill is built to quote.

create table company_playbooks (
  org_id         text primary key,
  -- Up to 10 targets of up to 200 characters each, one line each.
  sales_targets  text[] not null default '{}'
                 check (cardinality(sales_targets) <= 10 and char_length(array_to_string(sales_targets, '')) <= 2000),
  -- Free text, such as payment terms and minimum orders.
  product_terms  text not null default '' check (char_length(product_terms) <= 2000),
  -- Up to 8 steps of up to 200 characters each, in order.
  sign_off_steps text[] not null default '{}'
                 check (cardinality(sign_off_steps) <= 8 and char_length(array_to_string(sign_off_steps, '')) <= 1600),
  updated_at     timestamptz not null default now(),
  -- Who last changed it: a Better Auth user ID, from the verified token, never input.
  updated_by     text not null
);

-- The demo company's starter playbook, so the seed script can copy it into a new company
-- with the rest of the demo data. Written before row-level security is turned on below, so
-- the owner needs no company set for it.
insert into company_playbooks (org_id, sales_targets, product_terms, sign_off_steps, updated_by)
values (
  'demo',
  array['Grow monthly revenue by 5% on the same month last year', 'Keep any one customer under 30% of monthly revenue'],
  'Payment within 30 days of the invoice. Minimum order of 10 units per product.',
  array['The sales lead checks the figures against the orders table', 'A company admin approves the review before it is shared'],
  'migration'
);

alter table company_playbooks enable row level security;
alter table company_playbooks force  row level security;

create policy tenant_isolation on company_playbooks for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- The Worker reads and sets its own company's playbook. No DELETE: a playbook is changed,
-- never removed, and no TRUNCATE (row-level security doesn't apply to it).
grant select, insert, update on company_playbooks to stockroom_app;
revoke truncate on company_playbooks from current_user;
