import { getRouterParam } from 'h3'
import { requireAdmin } from '~/server/utils/requireAdmin'
import { TRASH_DAYS, reportsTableError } from '~/server/utils/inventoryReportsDb'

/**
 * Admin-only: move a report to the trash. A full JSON copy (report, differences,
 * justifications and their edit history) is saved first; the report can be restored
 * for 30 days and is deleted for good after that.
 */
export default defineEventHandler(async (event) => {
  const { adminClient, adminId } = await requireAdmin(event)
  const id = getRouterParam(event, 'id')!
  const { data: report, error } = await adminClient
    .from('inventory_reports')
    .select('*')
    .eq('id', id)
    .maybeSingle()
  if (error) throw reportsTableError(error)
  if (!report) throw createError({ statusCode: 404, message: 'Report not found' })
  if (report.deleted_at) return { id, deletedAt: report.deleted_at as string }

  const items: unknown[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error: itemsError } = await adminClient
      .from('inventory_report_items').select('*').eq('report_id', id).order('id').range(from, from + 999)
    if (itemsError) throw reportsTableError(itemsError)
    items.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  const { data: history, error: historyError } = await adminClient
    .from('inventory_report_item_history').select('*').eq('report_id', id).order('id')
  if (historyError) throw reportsTableError(historyError)

  const now = new Date()
  const expires = new Date(now.getTime() + TRASH_DAYS * 24 * 60 * 60 * 1000)
  // The backup must exist before the report leaves the history.
  const { error: backupError } = await adminClient.from('inventory_report_backups').insert({
    report_id: id,
    title: report.title,
    snapshot: { report, items, history: history ?? [], deletedAt: now.toISOString(), deletedBy: adminId },
    created_by: adminId,
    created_at: now.toISOString(),
    expires_at: expires.toISOString(),
  })
  if (backupError) throw reportsTableError(backupError)

  const { error: deleteError } = await adminClient
    .from('inventory_reports')
    .update({ deleted_at: now.toISOString(), deleted_by: adminId })
    .eq('id', id)
  if (deleteError) throw reportsTableError(deleteError)
  return { id, deletedAt: now.toISOString(), purgeAt: expires.toISOString() }
})
