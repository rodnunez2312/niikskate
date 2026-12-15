import { readBody } from 'h3'
import { requireAdmin } from '~/server/utils/requireAdmin'
import { loadSupplierWorkbook } from '~/server/utils/supplierWorkbook'
import { parseInventoryWorkbook } from '~/utils/inventory'

const money = (value: number | null | undefined) => (value == null ? '—' : `$${Number(value).toLocaleString('es-MX')}`)
const pct = (value: number | null | undefined) => (value == null ? '—' : `${Math.round(Number(value) * 100)}%`)

/**
 * Admin-only: set (or with `clear`, remove) the app's own sale price for one Inventario line.
 * Body: { key, price, markup } or { key, clear: true }. The Drive Excel is not changed.
 * Each change is logged in inventory_movements as a 'price' movement.
 */
export default defineEventHandler(async (event) => {
  const { adminId, adminClient } = await requireAdmin(event)
  const body = await readBody<{ key?: string; price?: number; markup?: number | null; clear?: boolean }>(event)
  const key = String(body?.key || '')
  if (!key) throw createError({ statusCode: 400, message: 'key is required' })

  const price = Number(body?.price)
  const markup = body?.markup == null ? null : Number(body.markup)
  if (!body?.clear && (!Number.isFinite(price) || price < 0 || (markup != null && !Number.isFinite(markup)))) {
    throw createError({ statusCode: 400, message: 'A valid price is required' })
  }

  const XLSX = await import('xlsx')
  const item = parseInventoryWorkbook(XLSX, await loadSupplierWorkbook()).items.find(line => line.key === key)
  if (!item || item.isShipping) throw createError({ statusCode: 404, message: 'That line is not in the Excel anymore' })

  const table = adminClient.from('inventory_price_overrides')
  const { data: before, error: readError } = await table.select('price, markup').eq('item_key', key).maybeSingle()
  if (readError) {
    const missing = readError.code === '42P01' || readError.code === 'PGRST205' || /does not exist|schema cache/i.test(readError.message)
    throw createError({
      statusCode: missing ? 503 : 500,
      message: missing ? 'Run supabase/migrations/add_inventory_price_overrides.sql in the Supabase SQL Editor' : readError.message,
    })
  }

  const fromPrice = before ? Number(before.price) : item.price
  const fromMarkup = before ? (before.markup == null ? null : Number(before.markup)) : item.markup
  let detail: string
  if (body.clear) {
    if (!before) return { ok: true, override: null }
    const { error } = await adminClient.from('inventory_price_overrides').delete().eq('item_key', key)
    if (error) throw error
    detail = `Precio de la app quitado: vuelve al Excel ${money(item.price)} (${pct(item.markup)}); estaba en ${money(fromPrice)} (${pct(fromMarkup)})`
  } else {
    const row = {
      item_key: key,
      price,
      markup,
      excel_price: item.price,
      excel_markup: item.markup,
      set_by: adminId,
      set_at: new Date().toISOString(),
    }
    const { error } = await adminClient.from('inventory_price_overrides').upsert(row)
    if (error) throw error
    detail = `Precio en la app: ${money(fromPrice)} (${pct(fromMarkup)}) → ${money(price)} (${pct(markup)})`
  }

  // The log is a record, not part of the change: a failure here does not undo the price.
  await adminClient.from('inventory_movements').insert({
    item_key: key,
    kind: 'price',
    qty: null,
    detail,
    supplier: item.supplier || null,
    description: item.description || null,
    size: item.size || null,
  })

  return { ok: true }
})
