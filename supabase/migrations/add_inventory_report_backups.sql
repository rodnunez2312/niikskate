-- Edit history and 30-day trash for inventory reports (/member/admin/skate-inventory → Reportes).
-- Run after add_inventory_reports.sql.
--
-- * Every justification change (write, edit, delete, restore) keeps the previous text in
--   inventory_report_item_history, so nothing written is lost.
-- * Deleting a report moves it to the trash (deleted_at) and saves a full JSON copy in
--   inventory_report_backups. It can be restored for 30 days; after that the server
--   deletes the report and its copy for good.
--
-- Written only by server/api/admin/inventory-reports/* with the service role.
-- RLS is on with no policies: admin-only.

ALTER TABLE inventory_reports
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by UUID REFERENCES profiles(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS inventory_report_item_history (
  id BIGSERIAL PRIMARY KEY,
  report_id UUID NOT NULL REFERENCES inventory_reports(id) ON DELETE CASCADE,
  item_id BIGINT NOT NULL REFERENCES inventory_report_items(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('set', 'edit', 'delete', 'restore')),
  old_text TEXT,
  new_text TEXT,
  changed_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- No foreign key to the report: the copy must outlive it until it expires.
CREATE TABLE IF NOT EXISTS inventory_report_backups (
  id BIGSERIAL PRIMARY KEY,
  report_id UUID NOT NULL,
  title TEXT NOT NULL,
  snapshot JSONB NOT NULL,
  created_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + INTERVAL '30 days'
);

CREATE INDEX IF NOT EXISTS inventory_report_item_history_report_idx ON inventory_report_item_history (report_id, item_id);
CREATE INDEX IF NOT EXISTS inventory_report_backups_report_idx ON inventory_report_backups (report_id);
CREATE INDEX IF NOT EXISTS inventory_reports_deleted_idx ON inventory_reports (deleted_at) WHERE deleted_at IS NOT NULL;

ALTER TABLE inventory_report_item_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_report_backups ENABLE ROW LEVEL SECURITY;
