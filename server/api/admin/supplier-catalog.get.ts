import { getQuery } from 'h3'
import { requireAdmin } from '~/server/utils/requireAdmin'
import { loadSupplierWorkbook } from '~/server/utils/supplierWorkbook'
import { parseCatalogPrice, type SupplierCatalogItem, type SupplierCatalogResponse } from '~/utils/supplierCatalog'

/** Header text in the sheet → field. Matching ignores case and accents. */
const HEADERS: Record<string, keyof SupplierCatalogItem | 'retailBase'> = {
  proveedor: 'supplier',
  proovedor: 'supplier',
  pedido: 'order',
  id: 'sku',
  piezas: 'pieces',
  notas: 'notes',
  marca: 'brand',
  tipo: 'type',
  descripcion: 'description',
  talla: 'size',
  'precio mayoreo': 'wholesale',
  'precio venta2': 'retail',
  'precio venta': 'retailBase',
  comentarios: 'comments',
}

const normalize = (value: unknown) =>
  String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase()

/**
 * Admin-only: the full supplier catalog (wholesale prices) from the first tab of the
 * Google Drive file in SUPPLIER_CATALOG_SHEET_ID. The file is cached 5 minutes; ?refresh=1 skips the cache.
 */
export default defineEventHandler(async (event): Promise<SupplierCatalogResponse> => {
  await requireAdmin(event)

  const XLSX = await import('xlsx')
  const workbook = await loadSupplierWorkbook(getQuery(event).refresh === '1')
  const sheetName = workbook.SheetNames[0]
  const sheet = workbook.Sheets[sheetName!]!
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' })
  // Formatted text for labels: sizes like 8.5 are often stored as dates in the sheet.
  const labels = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, defval: '', raw: false })

  const header = (rows[0] || []).map(normalize)
  const column = (key: string) => header.indexOf(key)
  // Several spellings can name one field ("Proveedor" / "Proovedor"): keep the one found.
  const at: Record<string, number> = {}
  for (const [label, field] of Object.entries(HEADERS)) {
    if ((at[field] ?? -1) < 0) at[field] = column(label)
  }
  if (at.description < 0 || at.wholesale < 0) {
    throw createError({ statusCode: 502, message: 'The first tab is missing the Descripcion or Precio Mayoreo column' })
  }

  const items: SupplierCatalogItem[] = []
  rows.slice(1).forEach((row, index) => {
    const get = (field: string) => (at[field] >= 0 ? row[at[field]] : '')
    const label = (field: string) => (at[field] >= 0 ? String(labels[index + 1]?.[at[field]] ?? '').trim() : '')
    const description = label('description')
    const brand = label('brand')
    if (!description && !brand) return
    items.push({
      row: index + 2,
      supplier: label('supplier'),
      order: label('order'),
      sku: label('sku'),
      brand,
      type: label('type'),
      description,
      size: label('size'),
      pieces: parseCatalogPrice(get('pieces')),
      wholesale: parseCatalogPrice(get('wholesale')),
      retail: parseCatalogPrice(get('retail')) ?? parseCatalogPrice(get('retailBase')),
      // Some supplier blocks hold a margin number in this column; only keep written notes.
      comments: typeof get('comments') === 'string' ? label('comments') : '',
      notes: label('notes'),
    })
  })

  return { items, sheetName: sheetName || '', fetchedAt: new Date().toISOString() }
})
