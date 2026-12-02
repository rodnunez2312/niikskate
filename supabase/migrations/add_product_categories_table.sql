-- Editable product categories for the Skateshop.
-- Replaces the fixed product_category enum on products.category with a text
-- column pointing at product_categories. Deleting a category leaves its
-- products in place with category = NULL (the admin table flags them).
-- Run once in Supabase Dashboard → SQL Editor. Safe to re-run.

BEGIN;

CREATE TABLE IF NOT EXISTS product_categories (
  id TEXT PRIMARY KEY,
  name_es TEXT NOT NULL,
  name_en TEXT NOT NULL,
  -- Storefront tile the category lives under; NULL = only under "Todo".
  shop_group TEXT CHECK (shop_group IN ('skate_equip', 'security_equip', 'clothing')),
  sort_order INT NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ DEFAULT now()
);

INSERT INTO product_categories (id, name_es, name_en, shop_group, sort_order) VALUES
  ('tablas',       'Tablas',       'Boards',     'skate_equip',    10),
  ('llantas',      'Llantas',      'Wheels',     'skate_equip',    20),
  ('lijas',        'Lijas',        'Grip tape',  'skate_equip',    30),
  ('hardware',     'Hardware',     'Hardware',   'skate_equip',    40),
  ('ramps',        'Rampas',       'Ramps',      'skate_equip',    50),
  ('cascos',       'Cascos',       'Helmets',    'security_equip', 60),
  ('protecciones', 'Protecciones', 'Pads',       'security_equip', 70),
  ('merch',        'Para ponerse', 'Apparel',    'clothing',       80)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE product_categories ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can read product_categories" ON product_categories;
CREATE POLICY "Public can read product_categories" ON product_categories
  FOR SELECT TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Admins manage product_categories" ON product_categories;
CREATE POLICY "Admins manage product_categories" ON product_categories
  FOR ALL TO authenticated
  USING (
    EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role = 'admin')
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role = 'admin')
  );

-- products.category: enum → nullable text with a foreign key.
ALTER TABLE products ALTER COLUMN category DROP NOT NULL;
ALTER TABLE products ALTER COLUMN category TYPE TEXT USING category::text;

-- Any value already in use must exist before the foreign key goes on.
INSERT INTO product_categories (id, name_es, name_en)
SELECT DISTINCT category, category, category
FROM products
WHERE category IS NOT NULL
ON CONFLICT (id) DO NOTHING;

ALTER TABLE products DROP CONSTRAINT IF EXISTS products_category_fkey;
ALTER TABLE products
  ADD CONSTRAINT products_category_fkey
  FOREIGN KEY (category) REFERENCES product_categories (id)
  ON UPDATE CASCADE
  ON DELETE SET NULL;

COMMIT;

-- The old product_category enum type is left in place (unused) so nothing else breaks.
-- Verify:
-- SELECT c.id, c.name_es, COUNT(p.id) FROM product_categories c
--   LEFT JOIN products p ON p.category = c.id GROUP BY c.id ORDER BY c.sort_order;
