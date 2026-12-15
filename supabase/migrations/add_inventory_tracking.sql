-- Skateshop inventory tracking for /member/admin/skate-inventory.
--
-- The purchase history lives in the supplier Google Sheet (one "*.Pedidos" tab per
-- supplier) and has no dates. Each time the admin page reads the sheet, the server
-- compares it with the last snapshot here: new lines get a first_seen_at timestamp,
-- and every change (added, removed, sold, restock, price) is logged in
-- inventory_movements.
--
-- Written only by server/api/admin/inventory.get.ts with the service role.
-- RLS is on with no policies, so the anon/auth keys cannot read wholesale costs.

CREATE TABLE IF NOT EXISTS inventory_items (
  key TEXT PRIMARY KEY,
  sheet TEXT NOT NULL,
  supplier TEXT,
  pedido TEXT,
  sku TEXT,
  brand TEXT,
  type TEXT,
  description TEXT,
  size TEXT,
  pieces NUMERIC NOT NULL DEFAULT 0,
  sold NUMERIC NOT NULL DEFAULT 0,
  stock NUMERIC NOT NULL DEFAULT 0,
  unit_cost NUMERIC,
  price NUMERIC,
  -- When the app first saw the line (or the tab's "Fecha" column, when it has one).
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at TIMESTAMPTZ,
  -- Already in the sheet when tracking started: the real purchase date is unknown.
  baseline BOOLEAN NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS inventory_movements (
  id BIGSERIAL PRIMARY KEY,
  item_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('added', 'removed', 'sold', 'restock', 'adjust', 'price')),
  qty NUMERIC,
  detail TEXT,
  -- Copied from the item so the log still reads well after a line is deleted.
  supplier TEXT,
  description TEXT,
  size TEXT,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS inventory_movements_at_idx ON inventory_movements (at DESC);
CREATE INDEX IF NOT EXISTS inventory_movements_item_idx ON inventory_movements (item_key);

ALTER TABLE inventory_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_movements ENABLE ROW LEVEL SECURITY;
