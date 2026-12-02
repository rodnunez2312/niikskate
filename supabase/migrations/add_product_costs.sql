-- Supplier (wholesale) cost per product — ADMIN ONLY.
-- Kept in its own table on purpose: `products` is readable by everyone (the public shop
-- reads it without logging in), so a cost stored there could be read by anyone with the
-- site's public key. Here Row Level Security only lets admins read or write, and the
-- public (anon) role has no privileges on the table at all.
-- (The old, unused products.cost column is left empty; do not store costs there.)
-- Run once in Supabase Dashboard → SQL Editor. Safe to re-run.

BEGIN;

CREATE TABLE IF NOT EXISTS product_costs (
  product_id UUID PRIMARY KEY REFERENCES products (id) ON DELETE CASCADE,
  wholesale_cost NUMERIC(10, 2) CHECK (wholesale_cost IS NULL OR wholesale_cost >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE product_costs ENABLE ROW LEVEL SECURITY;
-- FORCE also applies RLS to the table owner role used by some dashboards/tools.
ALTER TABLE product_costs FORCE ROW LEVEL SECURITY;

-- Public visitors: no access of any kind.
REVOKE ALL ON product_costs FROM anon;

DROP POLICY IF EXISTS "Admins manage product_costs" ON product_costs;
CREATE POLICY "Admins manage product_costs" ON product_costs
  FOR ALL TO authenticated
  USING (
    EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role = 'admin')
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM profiles p WHERE p.id = auth.uid() AND p.role = 'admin')
  );

COMMIT;

-- Verify (as anon this must return an error or nothing):
-- SELECT * FROM product_costs LIMIT 5;
