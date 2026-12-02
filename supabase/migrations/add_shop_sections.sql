-- Editable main categories ("sections": the big tiles in the Skateshop — Skate,
-- Equipo de seguridad, Para ponerse…) with an uploadable icon.
-- Requires add_product_categories_table.sql to have been run first.
-- Deleting a main category keeps its subcategories (shop_group becomes NULL → they only
-- show under "Todo" until moved) and keeps every product.
-- Run once in Supabase Dashboard → SQL Editor. Safe to re-run.

BEGIN;

CREATE TABLE IF NOT EXISTS shop_sections (
  id TEXT PRIMARY KEY,
  name_es TEXT NOT NULL,
  name_en TEXT NOT NULL,
  -- Tile picture. Public URL (Supabase Storage) or a path under /public.
  icon_url TEXT,
  sort_order INT NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ DEFAULT now()
);

INSERT INTO shop_sections (id, name_es, name_en, icon_url, sort_order) VALUES
  ('skate_equip',    'Skate',               'Skate',       '/images/shop-categories/skate.jpg',     10),
  ('security_equip', 'Equipo de seguridad', 'Safety gear', '/images/shop-categories/safety.jpg',    20),
  ('clothing',       'Para ponerse',        'Apparel',     '/images/shop-categories/wearables.jpg', 30)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE shop_sections ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can read shop_sections" ON shop_sections;
CREATE POLICY "Public can read shop_sections" ON shop_sections
  FOR SELECT TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Admins manage shop_sections" ON shop_sections;
CREATE POLICY "Admins manage shop_sections" ON shop_sections
  FOR ALL TO authenticated
  USING (
    EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role = 'admin')
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role = 'admin')
  );

-- product_categories.shop_group: the fixed CHECK list becomes a foreign key to shop_sections.
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    WHERE rel.relname = 'product_categories' AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%shop_group%'
  LOOP
    EXECUTE format('ALTER TABLE product_categories DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

-- Any section already referenced must exist before the foreign key goes on.
INSERT INTO shop_sections (id, name_es, name_en)
SELECT DISTINCT shop_group, shop_group, shop_group
FROM product_categories
WHERE shop_group IS NOT NULL
ON CONFLICT (id) DO NOTHING;

ALTER TABLE product_categories DROP CONSTRAINT IF EXISTS product_categories_shop_group_fkey;
ALTER TABLE product_categories
  ADD CONSTRAINT product_categories_shop_group_fkey
  FOREIGN KEY (shop_group) REFERENCES shop_sections (id)
  ON UPDATE CASCADE
  ON DELETE SET NULL;

COMMIT;

-- Verify:
-- SELECT s.id, s.name_es, COUNT(c.id) AS subcategories FROM shop_sections s
--   LEFT JOIN product_categories c ON c.shop_group = s.id GROUP BY s.id ORDER BY s.sort_order;
