import type { WorkBook } from 'xlsx'

const CACHE_MS = 5 * 60 * 1000
const cache = new Map<string, { at: number; workbook: WorkBook }>()
const pending = new Map<string, Promise<WorkBook>>()

/**
 * The supplier Google Drive file (SUPPLIER_CATALOG_SHEET_ID) as a workbook. Shared by the
 * catalog and inventory endpoints; cached 5 minutes unless `refresh` is set.
 */
export function loadSupplierWorkbook(refresh = false): Promise<WorkBook> {
  return loadDriveWorkbook(String(useRuntimeConfig().supplierCatalogSheetId || ''), refresh, 'SUPPLIER_CATALOG_SHEET_ID')
}

/** The Deshuesadero handover file (inventory given to the shop on 30 Nov 2025). */
export function loadDeshuesaderoWorkbook(refresh = false): Promise<WorkBook> {
  return loadDriveWorkbook(String(useRuntimeConfig().deshuesaderoSheetId || ''), refresh, 'DESHUESADERO_SHEET_ID')
}

/** Any Drive spreadsheet shared as "Anyone with the link", cached 5 minutes per file. */
export async function loadDriveWorkbook(sheetId: string, refresh = false, envName = 'sheet id'): Promise<WorkBook> {
  const id = sheetId.trim()
  if (!id) throw createError({ statusCode: 500, message: `${envName} is not set` })
  const hit = cache.get(id)
  if (!refresh && hit && Date.now() - hit.at < CACHE_MS) return hit.workbook
  const running = pending.get(id)
  if (running) return running
  const job = download(id).finally(() => pending.delete(id))
  pending.set(id, job)
  return job
}

async function download(sheetId: string): Promise<WorkBook> {
  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/export?format=xlsx`
  const response = await fetch(url, { redirect: 'follow' })
  const contentType = response.headers.get('content-type') || ''
  if (!response.ok || contentType.includes('text/html')) {
    // Google answers a private file with its sign-in page (HTML), not an error code.
    throw createError({
      statusCode: 502,
      message: 'Could not download the Drive sheet. Check that the file is shared as "Anyone with the link".',
    })
  }
  const XLSX = await import('xlsx')
  const workbook = XLSX.read(new Uint8Array(await response.arrayBuffer()), { type: 'array', cellDates: true })
  cache.set(sheetId, { at: Date.now(), workbook })
  return workbook
}
