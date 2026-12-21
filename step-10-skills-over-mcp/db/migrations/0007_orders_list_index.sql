-- 0007: an index for list_orders, which pages through a company's orders newest first.
--
-- list_orders sorts by (order_date desc, order_id desc) and resumes after a bookmark:
-- "orders of this company that come before (date, id)". With this index, Postgres jumps
-- straight to the bookmark and reads just one page, however deep the page is. Without it,
-- it would sort all of the company's orders on every call.
--
-- The company comes first, as in every key here, so one company's orders sit together in
-- the index and a query can never wander into another company's part of it.
create index orders_list_idx on orders (org_id, order_date desc, order_id desc);
