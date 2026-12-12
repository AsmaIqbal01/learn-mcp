-- 0001: the sales spreadsheet, loaded as it arrived.
--
-- Stockroom's demo company kept a year of sales (1 December 2025 to 30 November 2026)
-- in one spreadsheet: one row per order line, with the customer and the product typed
-- out again on every row. This migration loads it as-is into a staging table, so the
-- next migrations can normalize it (1NF, 2NF, 3NF) and you can see why that matters.
--
-- Its problems are kept on purpose:
--   * the customer's name, email and city repeat on every row (an update anomaly waits);
--   * a product exists here only while some row sells it (insert and delete anomalies);
--   * a few rows put several products in one cell (not even 1NF);
--   * one customer moved, and only some of their rows were updated.
--
-- No random(): every value is computed from the row number, so the step-05 branch, the
-- dev branch and the tests all get exactly the same rows.

create schema if not exists staging;

-- Columns follow the spreadsheet. unit_price and quantity are text because that's what
-- a cell holds, and some cells hold a list ("3.20; 2.10"). The normalized tables use
-- real numeric types.
--
-- org_id: every business row in this server belongs to one company. The spreadsheet
-- came from the demo company, so each row says so ('demo'). A seed script will later
-- copy the demo data into your own company.
create table staging.flat_sales (
  row_no           integer primary key,   -- the spreadsheet's row number
  org_id           text    not null,
  order_no         text    not null,
  order_date       date    not null,
  customer_name    text    not null,
  customer_email   text    not null,
  customer_city    text    not null,
  product_name     text    not null,
  product_category text    not null,
  unit_price       text    not null,      -- as typed, e.g. '3.20' or '3.20; 2.10'
  quantity         text    not null       -- as typed, e.g. '4'    or '4; 2'
);

-- 120 orders, spread evenly over the year, with 1 to 4 lines each.
insert into staging.flat_sales
  (row_no, org_id, order_no, order_date, customer_name, customer_email, customer_city,
   product_name, product_category, unit_price, quantity)
with
  customers (c, name, email, city) as (values
    (1, 'Corner Fresh Market',       'buying@cornerfresh.example',          'Leeds'),
    (2, 'Hilltop Hardware',          'orders@hilltophardware.example',      'Sheffield'),
    (3, 'Bluebell Pharmacy',         'stock@bluebellpharmacy.example',      'York'),
    (4, 'Harbour Cafe Supplies',     'hello@harbourcafe.example',           'Hull'),
    (5, 'Oakwood Convenience',       'manager@oakwoodconvenience.example',  'Bradford'),
    (6, 'Riverside Deli',            'orders@riversidedeli.example',        'Leeds'),
    (7, 'Northgate Office Supplies', 'purchasing@northgateoffice.example',  'Wakefield'),
    (8, 'Sunrise Mini Mart',         'owner@sunriseminimart.example',       'Huddersfield')
  ),
  products (p, name, category, price) as (values
    ( 1, 'Dish Soap 1L',                 'Cleaning',     3.20),
    ( 2, 'Multi-Surface Spray 750ml',    'Cleaning',     4.10),
    ( 3, 'Sponges (pack of 10)',         'Cleaning',     2.10),
    ( 4, 'Paper Towels (6 rolls)',       'Paper goods',  6.50),
    ( 5, 'Toilet Roll (24 pack)',        'Paper goods', 11.90),
    ( 6, 'Napkins (500)',                'Paper goods',  5.40),
    ( 7, 'Ground Coffee 1kg',            'Beverages',   14.80),
    ( 8, 'Black Tea (240 bags)',         'Beverages',    7.25),
    ( 9, 'Sparkling Water (24 x 500ml)', 'Beverages',    8.60),
    (10, 'Salted Crisps (36 bags)',      'Snacks',      13.50),
    (11, 'Oat Biscuits (12 packs)',      'Snacks',       9.90),
    (12, 'Mixed Nuts 1kg',               'Snacks',      12.40)
  ),
  orders as (
    select
      n                                         as order_seq,
      date '2025-12-01' + ((n - 1) * 364 / 119) as order_date,  -- first and last day of the year
      1 + (n * 7) % 8                           as c,           -- 7 and 8 share no factor, so every customer orders
      1 + n % 3 + (n % 10 = 0)::int             as line_count   -- 1 to 4 lines
    from generate_series(1, 120) as n
  ),
  lines as (
    select
      o.order_seq, o.order_date, o.c, l as line_no,
      1 + (o.order_seq * 5 + l * 3) % 12 as p,                  -- never the same product twice in one order
      1 + (o.order_seq + l) % 6          as qty
    from orders o
    cross join generate_series(1, o.line_count) as l
  )
select
  row_number() over (order by lines.order_seq, lines.line_no),
  'demo',
  'SO-' || lpad(lines.order_seq::text, 4, '0'),
  lines.order_date,
  cu.name,
  cu.email,
  -- Bluebell Pharmacy moved to Harrogate in September 2026, and whoever kept the
  -- spreadsheet updated only some of the new rows: the same customer, two cities.
  case
    when cu.c = 3 and lines.order_date >= date '2026-09-01' and lines.order_seq % 2 = 0
      then 'Harrogate'
    else cu.city
  end,
  pr.name,
  pr.category,
  -- Cleaning products went up 10% on 1 June 2026. A row keeps the price it was sold at.
  to_char(round(pr.price * case when pr.category = 'Cleaning' and lines.order_date >= date '2026-06-01'
                                then 1.10 else 1 end, 2), 'FM999990.00'),
  lines.qty::text
from lines
join customers cu on cu.c = lines.c
join products  pr on pr.p = lines.p;

-- Typed in by hand later, after the generated rows. Three orders that put several
-- products in one cell (a repeating group, which breaks 1NF), and one small customer
-- whose only order is the only sale of a product nobody else buys: delete that row and
-- both the customer and the product vanish from the business's records.
insert into staging.flat_sales
  (row_no, org_id, order_no, order_date, customer_name, customer_email, customer_city,
   product_name, product_category, unit_price, quantity)
select
  (select max(row_no) from staging.flat_sales) + v.k, 'demo', v.order_no, v.order_date,
  v.customer_name, v.customer_email, v.customer_city,
  v.product_name, v.product_category, v.unit_price, v.quantity
from (values
  (1, 'SO-0121', date '2026-02-14', 'Corner Fresh Market', 'buying@cornerfresh.example', 'Leeds',
      'Dish Soap 1L; Sponges (pack of 10)', 'Cleaning', '3.20; 2.10', '4; 2'),
  (2, 'SO-0122', date '2026-07-03', 'Oakwood Convenience', 'manager@oakwoodconvenience.example', 'Bradford',
      'Salted Crisps (36 bags); Oat Biscuits (12 packs); Mixed Nuts 1kg', 'Snacks', '13.50; 9.90; 12.40', '2; 3; 1'),
  (3, 'SO-0123', date '2026-10-21', 'Sunrise Mini Mart', 'owner@sunriseminimart.example', 'Huddersfield',
      'Ground Coffee 1kg; Black Tea (240 bags)', 'Beverages', '14.80; 7.25', '1; 2'),
  (4, 'SO-0124', date '2026-11-12', 'Maple Street Bakery', 'orders@maplestreetbakery.example', 'Ripon',
      'Baking Paper (50m)', 'Paper goods', '4.75', '3')
) as v (k, order_no, order_date, customer_name, customer_email, customer_city,
        product_name, product_category, unit_price, quantity);
