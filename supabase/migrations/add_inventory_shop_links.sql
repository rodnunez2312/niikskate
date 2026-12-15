-- Which Inventario line became which Skateshop product (Inventario → "Pasar pedido a tienda").
-- Keeps a line from being added to the shop twice and records where each product came from.
-- Admins read and write it from the browser, like product_costs.
-- Run once in Supabase Dashboard → SQL Editor. Safe to re-run.

BEGIN;

CREATE TABLE IF NOT EXISTS product_inventory_links (
  -- Same key as inventory_items.key (tab + order + id + description + size).
  item_key TEXT PRIMARY KEY,
  product_id UUID NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  pedido TEXT,
  created_by UUID REFERENCES profiles (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS product_inventory_links_product_idx ON product_inventory_links (product_id);

ALTER TABLE product_inventory_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_inventory_links FORCE ROW LEVEL SECURITY;
REVOKE ALL ON product_inventory_links FROM anon;

DROP POLICY IF EXISTS "Admins manage product_inventory_links" ON product_inventory_links;
CREATE POLICY "Admins manage product_inventory_links" ON product_inventory_links
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role = 'admin'))
  WITH CHECK (EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role = 'admin'));

COMMIT;
