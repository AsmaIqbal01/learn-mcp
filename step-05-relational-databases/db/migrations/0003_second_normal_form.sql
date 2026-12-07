-- 0003: Second normal form (2NF).
--
-- The rule: 1NF, and every non-key column depends on the WHOLE key, not on part of it.
-- (It only matters when the key has several columns, as ours does.)
--
-- The key of staging.sales_1nf is (org_id, order_no, product_name). Ask of each column:
-- "to know this, do I need the whole key, or only part of it?"
--   order_date, customer_name, customer_email, customer_city -> order_no alone
--       (every line of one order repeats them: that's the update anomaly's home)
--   product_category                                         -> product_name alone
--   unit_price, quantity                                     -> the whole key
--       (how many of THIS product in THIS order, and the price it was sold at, which
--       changed for cleaning products on 1 June 2026)
--
-- The fix: move each partly dependent group to a table keyed by the part it depends
-- on. org_id stays in every key: the same order number can exist in two companies.

-- One row per order.
create table staging.orders_2nf (
  org_id         text not null,
  order_no       text not null,
  order_date     date not null,
  customer_name  text not null,
  customer_email text not null,
  customer_city  text not null,
  primary key (org_id, order_no)
);

-- One row per product.
create table staging.products_2nf (
  org_id           text not null,
  product_name     text not null,
  product_category text not null,
  primary key (org_id, product_name)
);

-- One row per product in an order: only the columns that need the whole key.
create table staging.order_lines_2nf (
  org_id       text          not null,
  order_no     text          not null,
  product_name text          not null,
  unit_price   numeric(10,2) not null check (unit_price >= 0),
  quantity     integer       not null check (quantity > 0),
  primary key (org_id, order_no, product_name),
  foreign key (org_id, order_no)     references staging.orders_2nf (org_id, order_no),
  foreign key (org_id, product_name) references staging.products_2nf (org_id, product_name)
);

-- SELECT DISTINCT collapses the repeated copies to one row each. If one order's lines
-- disagreed (two dates, two cities), DISTINCT would keep both and the primary key
-- would stop the migration, so a contradiction can't slip through unseen.
insert into staging.orders_2nf (org_id, order_no, order_date, customer_name, customer_email, customer_city)
select distinct org_id, order_no, order_date, customer_name, customer_email, customer_city
from staging.sales_1nf;

insert into staging.products_2nf (org_id, product_name, product_category)
select distinct org_id, product_name, product_category
from staging.sales_1nf;

insert into staging.order_lines_2nf (org_id, order_no, product_name, unit_price, quantity)
select org_id, order_no, product_name, unit_price, quantity
from staging.sales_1nf;
