-- 0012: a plain description for each product, and room for its embedding, so find_products
-- can find "something to wipe down kitchen counters" by meaning rather than by name.
--
-- products already has forced row-level security (0008), so the new columns are covered
-- by the same policy: a company sees and changes only its own products' descriptions.

alter table products
  add column description text
    check (description = trim(description) and length(description) between 1 and 500),
  -- bge-m3's 1,024 numbers for the description. Empty until npm run embed fills it in,
  -- because a migration can't call an embeddings model.
  add column description_embedding vector(1024),
  -- Which model made description_embedding, as on policy_passages.
  add column description_model text
    check (length(description_model) between 1 and 100),
  -- An embedding always says which model made it, and a model name always has an embedding.
  add constraint products_description_embedding_model
    check ((description_embedding is null) = (description_model is null));

-- One plain sentence for each of the demo company's products. The seed script copies them
-- into every company it seeds (scripts/seed-company.ts).
--
-- Row-level security is forced on products and binds the owner too, unless it has
-- BYPASSRLS, so the update says whose rows it means, for this transaction only, exactly
-- as the seed script does. Each migration runs in its own transaction (scripts/migrate.ts).
select set_config('app.tenant_id', 'demo', true);

update products p
set description = d.description
from (values
  ('Dish Soap 1L',                 'Concentrated washing-up liquid for dishes, pans and kitchen utensils, in a 1 litre bottle.'),
  ('Multi-Surface Spray 750ml',    'Cleaning spray for wiping down kitchen counters, tables and other hard surfaces, in a 750 ml trigger bottle.'),
  ('Sponges (pack of 10)',         'Ten scrubbing sponges with a soft side and a rough side, for washing up and cleaning surfaces.'),
  ('Paper Towels (6 rolls)',       'Six rolls of absorbent kitchen paper for drying hands and mopping up spills.'),
  ('Toilet Roll (24 pack)',        'Twenty-four rolls of soft two-ply toilet paper for staff and customer washrooms.'),
  ('Napkins (500)',                'Five hundred white paper serviettes for cafes, counters and takeaway orders.'),
  ('Ground Coffee 1kg',            'One kilogram of medium-roast ground coffee for filter machines and cafetieres.'),
  ('Black Tea (240 bags)',         'Two hundred and forty black tea bags for a strong everyday cup of tea.'),
  ('Sparkling Water (24 x 500ml)', 'Twenty-four 500 ml bottles of chilled sparkling mineral water to sell in a drinks fridge.'),
  ('Salted Crisps (36 bags)',      'Thirty-six single-serve bags of salted potato crisps for a snack shelf or a meal deal.'),
  ('Oat Biscuits (12 packs)',      'Twelve packs of wholegrain oat biscuits, a lighter snack to have with tea or coffee.'),
  ('Mixed Nuts 1kg',               'One kilogram of roasted mixed nuts, a high-protein snack to sell loose or in small bags.'),
  ('Baking Paper (50m)',           'A 50 metre roll of non-stick greaseproof paper for lining baking trays and cake tins.')
) as d (name, description)
where p.org_id = 'demo' and p.name = d.name;
