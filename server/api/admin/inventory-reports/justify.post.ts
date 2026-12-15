import { readBody } from 'h3'
import { requireAdmin } from '~/server/utils/requireAdmin'
import { reportsTableError } from '~/server/utils/inventoryReportsDb'

/**
 * Admin-only: save one justification for one or more differences of a report.
 * Body: { reportId, itemIds: number[], justification, restore? }. Empty text deletes it.
 * The previous text of every changed row is saved to the edit history first, so a
 * change or deletion can always be undone.
 */
export default defineEventHandler(async (event) => {
  const { adminClient, adminId } = await requireAdmin(event)
  const body = await readBody<{ reportId?: string; itemIds?: number[]; justification?: string; restore?: boolean }>(event)
  const ids = (body?.itemIds ?? []).filter(id => Number.isInteger(id))
  if (!body?.reportId || !ids.length) throw createError({ statusCode: 400, message: 'reportId and itemIds are required' })

  const text = String(body.justification ?? '').trim().slice(0, 2000)

  const { data: report, error: reportError } = await adminClient
    .from('inventory_reports')
    .select('id,deleted_at')
    .eq('id', body.reportId)
    .maybeSingle()
  if (reportError) throw reportsTableError(reportError)
  if (!report) throw createError({ statusCode: 404, message: 'Report not found' })
  if (report.deleted_at) throw createError({ statusCode: 409, message: 'This report is in the trash: restore it to edit it.' })

  const { data: current, error: readError } = await adminClient
    .from('inventory_report_items')
    .select('id,justification')
    .eq('report_id', body.reportId)
    .in('id', ids)
  if (readError) throw reportsTableError(readError)

  const changed = (current ?? []).filter(row => (row.justification ?? '').trim() !== text)
  if (!changed.length) return { items: [], history: [] }

  // Backup first: if the history cannot be written, nothing is changed.
  const now = new Date().toISOString()
  const historyRows = changed.map(row => ({
    report_id: body.reportId,
    item_id: row.id,
    action: body.restore ? 'restore' : !text ? 'delete' : row.justification?.trim() ? 'edit' : 'set',
    old_text: row.justification ?? null,
    new_text: text || null,
    changed_by: adminId,
    changed_at: now,
  }))
  const { data: history, error: historyError } = await adminClient
    .from('inventory_report_item_history')
    .insert(historyRows)
    .select('id,item_id,action,old_text,new_text,changed_at,changer:profiles!changed_by(full_name)')
  if (historyError) throw reportsTableError(historyError)

  const patch = text
    ? { justification: text, justified_by: adminId, justified_at: now }
    : { justification: null, justified_by: null, justified_at: null }
  const { data, error } = await adminClient
    .from('inventory_report_items')
    .update(patch)
    .eq('report_id', body.reportId)
    .in('id', changed.map(row => row.id))
    .select('id,justification,justified_at,justifier:profiles!justified_by(full_name)')
  if (error) throw reportsTableError(error)
  return { items: data ?? [], history: history ?? [] }
})
