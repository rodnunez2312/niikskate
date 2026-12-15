/** Days a deleted report stays in the trash (with its backup) before it is deleted for good. */
export const TRASH_DAYS = 30

const isMissing = (error: { code?: string; message?: string }) =>
  error.code === '42P01' || error.code === '42703' || error.code === 'PGRST204' || error.code === 'PGRST205'
  || /does not exist|schema cache/i.test(error.message || '')

/** A missing table or column (migration not run) gets a clear message instead of a database error. */
export function reportsTableError(error: { code?: string; message?: string } | null) {
  if (!error) return null
  if (isMissing(error)) {
    const backups = /deleted_|history|backups/i.test(error.message || '')
    return createError({
      statusCode: 409,
      message: backups
        ? 'Run supabase/migrations/add_inventory_report_backups.sql in the Supabase SQL Editor to turn on edit history and the trash.'
        : 'Run supabase/migrations/add_inventory_reports.sql in the Supabase SQL Editor to turn on reports.',
    })
  }
  return createError({ statusCode: 500, message: error.message || 'Database error' })
}
