-- 0004: Third normal form (3NF), and the tables the server's tools will read.
--
-- The rule: 2NF, and no non-key column depends on another non-key column. Every fact
-- depends on "the key, the whole key, and nothing but the key".
--
-- What breaks it in staging.orders_2nf: order_no -> customer_email -> customer_name,
-- customer_city. The city depends on the customer, not on the order; it only reaches the
-- order through the customer. That's why Bluebell Pharmacy can have two cities: one
-- copy per order. The fix: customers get their own table, and an order points at one.
--
-- Categories get their own table too. Strictly, 3NF doesn't demand it (a category here
-- has no columns but its name), but a category is a thing the business names, renames
-- and filters by: in its own table it is spelled one way, renamed in one place, and can
-- exist before any product uses it.
--
-- Tenancy (book lesson 19.7): every table has org_id, every primary key starts with it,
-- and every foreign key includes it. So a row can only ever point at a row of the SAME
-- company: an order item in company A naming an order of company B has no matching key
-- and is refused by the database itself, whatever the code does.
--
-- IDs: generated numbers (identity columns), not names or order numbers. Names change
-- ("Corner Fresh Market" could rebrand); a generated ID never does, so nothing that
-- points at it has to change. The natural values stay, with UNIQUE, so they still can't
-- repeat within a company.

-- Better Auth's IDs: letters, digits, - and _ (the same rule as src/auth/identity.ts).
-- The demo company's ID is 'demo'. A domain is a named type with a rule, used by every org_id below.
create domain company_id as text
  check (value ~ '^[A-Za-z0-9_-]{1,128}$');

create table categories (
  org_id      company_id not null,
  category_id bigint generated always as identity,
  name        text   not null check (name = trim(name) and length(name) between 1 and 100),
  primary key (org_id, category_id),
  unique (org_id, name)
);

create table customers (
  org_id      company_id not null,
  customer_id bigint generated always as identity,
  name        text   not null check (name = trim(name) and length(name) between 1 and 200),
  -- Lower case only, so 'Orders@x.example' and 'orders@x.example' can't be two customers.
  email       text   not null check (email = lower(email) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  city        text   not null check (city = trim(city) and length(city) between 1 and 100),
  primary key (org_id, customer_id),
  unique (org_id, email)
);

create table products (
  org_id      company_id    not null,
  product_id  bigint        generated always as identity,
  category_id bigint        not null,
  name        text          not null check (name = trim(name) and length(name) between 1 and 200),
  list_price  numeric(10,2) not null check (list_price >= 0),  -- today's catalog price
  primary key (org_id, product_id),
  unique (org_id, name),
  foreign key (org_id, category_id) references categories (org_id, category_id)
);

create table orders (
  org_id      company_id not null,
  order_id    bigint generated always as identity,
  order_no    text   not null check (order_no ~ '^SO-[0-9]{4,}$'),  -- the number the business uses
  customer_id bigint not null,
  order_date  date   not null,
  primary key (org_id, order_id),
  unique (org_id, order_no),
  foreign key (org_id, customer_id) references customers (org_id, customer_id)
);

create table order_items (
  org_id     company_id    not null,
  order_id   bigint        not null,
  product_id bigint        not null,
  quantity   integer       not null check (quantity > 0),
  -- A copy on purpose: the price this order was sold at. It looks like a 3NF break
  -- (products already has a price), but it is a different fact. The catalog price
  -- changes (cleaning products went up 10% on 1 June 2026); a sale that happened at
  -- the old price must keep it, or every past invoice and revenue report would change
  -- with the catalog.
  unit_price numeric(10,2) not null check (unit_price >= 0),
  primary key (org_id, order_id, product_id),  -- a product appears once per order
  -- An item means nothing without its order, so deleting an order deletes its items.
  foreign key (org_id, order_id)   references orders (org_id, order_id) on delete cascade,
  -- A product with sales can't be deleted (the default, NO ACTION): history would break.
  foreign key (org_id, product_id) references products (org_id, product_id)
);

-- Postgres indexes primary keys and UNIQUE columns, not foreign keys. These make the
-- joins the tools will run (an order's customer, a product's sales) fast as data grows.
create index orders_customer_idx      on orders (org_id, customer_id);
create index products_category_idx    on products (org_id, category_id);
create index order_items_product_idx  on order_items (org_id, product_id);

-- Move the data, parents first.

insert into categories (org_id, name)
select distinct org_id, product_category
from staging.products_2nf;

-- One row per customer. Where the copies disagree (Bluebell: York or Harrogate?), the
-- most recent order wins: it is the latest thing the customer told us.
insert into customers (org_id, name, email, city)
select distinct on (org_id, customer_email)
  org_id, customer_name, customer_email, customer_city
from staging.orders_2nf
order by org_id, customer_email, order_date desc, order_no desc;

-- A product's list price is the price it last sold at.
insert into products (org_id, category_id, name, list_price)
select p.org_id, c.category_id, p.product_name, latest.unit_price
from staging.products_2nf p
join categories c on c.org_id = p.org_id and c.name = p.product_category
cross join lateral (
  select l.unit_price
  from staging.order_lines_2nf l
  join staging.orders_2nf o on o.org_id = l.org_id and o.order_no = l.order_no
  where l.org_id = p.org_id and l.product_name = p.product_name
  order by o.order_date desc, o.order_no desc
  limit 1
) as latest;

insert into orders (org_id, order_no, customer_id, order_date)
select o.org_id, o.order_no, c.customer_id, o.order_date
from staging.orders_2nf o
join customers c on c.org_id = o.org_id and c.email = o.customer_email;

insert into order_items (org_id, order_id, product_id, quantity, unit_price)
select l.org_id, o.order_id, p.product_id, l.quantity, l.unit_price
from staging.order_lines_2nf l
join orders   o on o.org_id = l.org_id and o.order_no = l.order_no
join products p on p.org_id = l.org_id and p.name = l.product_name;
