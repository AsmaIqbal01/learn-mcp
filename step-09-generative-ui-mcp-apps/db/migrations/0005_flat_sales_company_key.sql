-- 0005: put the company into staging.flat_sales's key.
--
-- 0001 keyed the spreadsheet by row_no alone, which only works while one company owns
-- every row. The seed script now copies the demo spreadsheet into a real company too (so
-- compare_designs can compare that company's own spreadsheet with its own normalized
-- tables), and both copies have rows 1 to 256. With the company in the key, like every
-- other table, row 1 of one company and row 1 of another are different rows.
--
-- A new migration rather than an edit to 0001: 0001 has already run on step-05-dev, and
-- an applied migration is never changed.
alter table staging.flat_sales drop constraint flat_sales_pkey;
alter table staging.flat_sales add primary key (org_id, row_no);
