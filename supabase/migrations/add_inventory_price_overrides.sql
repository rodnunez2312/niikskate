-- Sale prices set in the app (Inventario → Ganancia % → Aplicar) instead of the Drive Excel.
-- The Excel is read-only for the app: an override here replaces that line's "Total venta" and
-- "% Ganancia" in Inventario until it is removed. The Excel's own values at the time are kept
-- so the page can show both and go back to the Excel price.
-- Only the server (service role) reads or writes this table.
-- Run once in Supabase Dashboard → SQL Editor. Safe to re-run.

BEGIN;

CREATE TABLE IF NOT EXISTS inventory_price_overrides (
  -- Same key as inventory_items.key (tab + order + id + description + size).
  item_key TEXT PRIMARY KEY,
  price NUMERIC(10, 2) NOT NULL CHECK (price >= 0),
  -- Fraction, as in the Excel: 0.7 = sell at cost × 1.7.
  markup NUMERIC(8, 4),
  excel_price NUMERIC(10, 2),
  excel_markup NUMERIC(8, 4),
  set_by UUID REFERENCES profiles (id) ON DELETE SET NULL,
  set_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE inventory_price_overrides ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON inventory_price_overrides FROM anon, authenticated;

COMMIT;
