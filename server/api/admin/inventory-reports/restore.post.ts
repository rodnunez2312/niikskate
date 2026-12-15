import { readBody } from 'h3'
import { requireAdmin } from '~/server/utils/requireAdmin'
import { reportsTableError } from '~/server/utils/inventoryReportsDb'

/** Admin-only: bring a report back from the trash. Body: { id }. */
export default defineEventHandler(async (event) => {
  const { adminClient } = await requireAdmin(event)
  const body = await readBody<{ id?: string }>(event)
  if (!body?.id) throw createError({ statusCode: 400, message: 'id is required' })
  const { data, error } = await adminClient
    .from('inventory_reports')
    .update({ deleted_at: null, deleted_by: null })
    .eq('id', body.id)
    .not('deleted_at', 'is', null)
    .select('id')
  if (error) throw reportsTableError(error)
  if (!data?.length) throw createError({ statusCode: 404, message: 'Report not found in the trash (it may have been deleted for good).' })
  // The report is back: its trash copy is no longer needed.
  await adminClient.from('inventory_report_backups').delete().eq('report_id', body.id)
  return { id: body.id }
})
