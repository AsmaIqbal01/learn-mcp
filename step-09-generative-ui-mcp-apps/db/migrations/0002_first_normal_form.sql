-- 0002: First normal form (1NF).
--
-- The rule: every cell holds ONE value, every column holds one type of value, and each
-- row can be told apart by a key.
--
-- What breaks it in staging.flat_sales: three rows (SO-0121, SO-0122, SO-0123) put
-- several products in one cell, in product_name, unit_price and quantity:
--   'Dish Soap 1L; Sponges (pack of 10)' | '3.20; 2.10' | '4; 2'
-- That is a repeating group. You can't total quantity, join on product_name or check a
-- price, because the database sees one string, not two products. And unit_price and
-- quantity are text, so nothing stops 'abc' in a price.
--
-- The fix: one row per product per order, with real numeric types, and a key that says
-- what a row is: one product in one order of one company, (org_id, order_no, product_name).
create table staging.sales_1nf (
  org_id           text          not null,
  order_no         text          not null,
  order_date       date          not null,
  customer_name    text          not null,
  customer_email   text          not null,
  customer_city    text          not null,
  product_name     text          not null,
  product_category text          not null,
  unit_price       numeric(10,2) not null check (unit_price >= 0),
  quantity         integer       not null check (quantity > 0),
  primary key (org_id, order_no, product_name)
);

-- unnest() with three arrays walks them side by side: the 1st product with the 1st
-- price and 1st quantity, and so on. A one-product row becomes a one-element list, so
-- every row goes through the same path. If a row's lists had different lengths, unnest
-- would pad with NULL and the NOT NULL columns would stop the migration: a broken cell
-- fails loudly instead of loading wrong data.
insert into staging.sales_1nf
  (org_id, order_no, order_date, customer_name, customer_email, customer_city,
   product_name, product_category, unit_price, quantity)
select
  f.org_id, f.order_no, f.order_date, f.customer_name, f.customer_email, f.customer_city,
  trim(item.name), f.product_category, trim(item.price)::numeric(10,2), trim(item.qty)::integer
from staging.flat_sales f
cross join lateral unnest(
  string_to_array(f.product_name, ';'),
  string_to_array(f.unit_price, ';'),
  string_to_array(f.quantity, ';')
) as item (name, price, qty);
