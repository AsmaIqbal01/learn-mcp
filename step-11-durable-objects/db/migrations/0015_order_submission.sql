-- 0015: the submission an order came from (step 11), so submitting one draft twice can't
-- create two orders.
--
-- submit_draft saves the order here, then clears the draft in the user's Durable Object. Those
-- are two systems, so the connection can drop in between: the order is saved, but the
-- draft is still there and the user submits again. The draft keeps one submission ID until it
-- is settled, and createOrder (src/sales/create-order.ts) looks for that ID first, so the
-- second try finds the order already saved instead of adding another.
--
-- The ID is made by the server, never taken from a tool argument. Empty for every other
-- order: earlier ones, the demo data, and orders made with create_order.
alter table orders add column submission_id uuid;

-- The company comes first, as in every key here. Postgres treats empty values as different from
-- each other, so any number of orders can have none.
alter table orders add constraint orders_submission_key unique (org_id, submission_id);
