import { readBody } from 'h3'
import { requireAdmin } from '~/server/utils/requireAdmin'
import { loadSupplierWorkbook } from '~/server/utils/supplierWorkbook'
import { reportsTableError } from '~/server/utils/inventoryReportsDb'
import { parseInventoryWorkbook } from '~/utils/inventory'
import { compareShopWithInventory, type ShopProduct } from '~/utils/inventoryReport'

/**
 * Admin-only: run a new report and save it with every difference found.
 * Body: { kind: 'shop_vs_inventory' }. Reads a fresh copy of the Drive sheet.
 */
export default defineEventHandler(async (event) => {
  const { adminClient, adminId } = await requireAdmin(event)
  const body = await readBody<{ kind?: string }>(event)
  if (body?.kind !== 'shop_vs_inventory') {
    throw createError({ statusCode: 400, message: 'Unknown report kind' })
  }

  const XLSX = await import('xlsx')
  const workbook = await loadSupplierWorkbook(true)
  const { items } = parseInventoryWorkbook(XLSX, workbook)

  const products: ShopProduct[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await adminClient
      .from('products')
      .select('id,sku,name,brand,size,price,stock_quantity,is_active')
      .order('id')
      .range(from, from + 999)
    if (error) throw createError({ statusCode: 500, message: error.message })
    products.push(...((data ?? []) as ShopProduct[]))
    if (!data || data.length < 1000) break
  }

  const { discrepancies, summary } = compareShopWithInventory(products, items)
  const now = new Date()
  const title = `Tienda vs Inventario · ${now.toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'America/Mexico_City' })}`

  const { data: report, error } = await adminClient
    .from('inventory_reports')
    .insert({ kind: 'shop_vs_inventory', title, summary, created_by: adminId })
    .select('id')
    .single()
  if (error) throw reportsTableError(error)

  for (let i = 0; i < discrepancies.length; i += 500) {
    const { error: itemsError } = await adminClient
      .from('inventory_report_items')
      .insert(discrepancies.slice(i, i + 500).map(d => ({ ...d, report_id: report.id })))
    if (itemsError) {
      // Do not leave a half-saved report in the history.
      await adminClient.from('inventory_reports').delete().eq('id', report.id)
      throw reportsTableError(itemsError)
    }
  }
  return { id: report.id as string }
})
