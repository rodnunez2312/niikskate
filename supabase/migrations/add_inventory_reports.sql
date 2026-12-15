-- Inventory reports for /member/admin/skate-inventory (Reportes tab).
--
-- Each report compares two sources (first: the skateshop products vs the supplier
-- inventory sheet; later: a physical count uploaded as Excel) and stores every
-- difference found. Each difference gets a written justification, recorded with who
-- wrote it and when, so missing pieces are explained before the inventory moves
-- into the app.
--
-- Written only by server/api/admin/inventory-reports/* with the service role.
-- RLS is on with no policies: costs and justifications are admin-only.

CREATE TABLE IF NOT EXISTS inventory_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL CHECK (kind IN ('shop_vs_inventory', 'physical_count')),
  title TEXT NOT NULL,
  -- Totals for the history table (counts per kind, missing pieces, value at risk…).
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS inventory_report_items (
  id BIGSERIAL PRIMARY KEY,
  report_id UUID NOT NULL REFERENCES inventory_reports(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN (
    'missing_in_shop', 'hidden_in_shop', 'shop_less', 'shop_more', 'not_in_inventory', 'price',
    'count_less', 'count_more', 'not_counted', 'not_in_count'
  )),
  inventory_keys TEXT[] NOT NULL DEFAULT '{}',
  product_id UUID REFERENCES products(id) ON DELETE SET NULL,
  product_sku TEXT,
  product_name TEXT,
  description TEXT NOT NULL DEFAULT '',
  supplier TEXT,
  brand TEXT,
  size TEXT,
  inventory_stock NUMERIC,
  shop_stock NUMERIC,
  difference NUMERIC,
  unit_cost NUMERIC,
  inventory_price NUMERIC,
  shop_price NUMERIC,
  value_at_risk NUMERIC NOT NULL DEFAULT 0,
  match_score NUMERIC,
  justification TEXT,
  justified_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  justified_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS inventory_report_items_report_idx ON inventory_report_items (report_id);
CREATE INDEX IF NOT EXISTS inventory_reports_created_idx ON inventory_reports (created_at DESC);

ALTER TABLE inventory_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_report_items ENABLE ROW LEVEL SECURITY;
