import { requireAdmin } from '~/server/utils/requireAdmin'
import { TRASH_DAYS, reportsTableError } from '~/server/utils/inventoryReportsDb'

const DAY = 24 * 60 * 60 * 1000

/**
 * Admin-only: report history, newest first, with how many differences are still
 * unjustified. Reports in the trash come back with `deleted_at` and `purge_at`; those
 * past their 30 days are deleted for good here, with their backups.
 */
export default defineEventHandler(async (event) => {
  const { adminClient } = await requireAdmin(event)

  const cutoff = new Date(Date.now() - TRASH_DAYS * DAY).toISOString()
  const { error: purgeError } = await adminClient.from('inventory_reports').delete().lt('deleted_at', cutoff)
  if (purgeError) throw reportsTableError(purgeError)
  await adminClient.from('inventory_report_backups').delete().lt('expires_at', new Date().toISOString())

  const { data: reports, error } = await adminClient
    .from('inventory_reports')
    .select('id,kind,title,summary,created_at,created_by,deleted_at,creator:profiles!created_by(full_name),deleter:profiles!deleted_by(full_name)')
    .order('created_at', { ascending: false })
    .limit(100)
  if (error) throw reportsTableError(error)

  const ids = (reports ?? []).map(r => r.id as string)
  const pending = new Map<string, { total: number; justified: number; lossPending: number }>()
  if (ids.length) {
    // PostgREST caps a response at 1000 rows: page through the items.
    for (let from = 0; ; from += 1000) {
      const { data, error: itemsError } = await adminClient
        .from('inventory_report_items')
        .select('report_id,kind,justification')
        .in('report_id', ids)
        .order('id')
        .range(from, from + 999)
      if (itemsError) throw reportsTableError(itemsError)
      for (const row of data ?? []) {
        const entry = pending.get(row.report_id) || { total: 0, justified: 0, lossPending: 0 }
        entry.total++
        if (row.justification?.trim()) entry.justified++
        else if (row.kind === 'missing_in_shop' || row.kind === 'shop_less' || row.kind === 'count_less' || row.kind === 'not_counted') entry.lossPending++
        pending.set(row.report_id, entry)
      }
      if (!data || data.length < 1000) break
    }
  }

  return (reports ?? []).map(report => ({
    ...report,
    purge_at: report.deleted_at ? new Date(new Date(report.deleted_at as string).getTime() + TRASH_DAYS * DAY).toISOString() : null,
    progress: pending.get(report.id as string) || { total: 0, justified: 0, lossPending: 0 },
  }))
})
