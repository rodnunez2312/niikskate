import { getQuery } from 'h3'
import type { SupabaseClient } from '@supabase/supabase-js'
import { requireAdmin } from '~/server/utils/requireAdmin'
import { loadSupplierWorkbook } from '~/server/utils/supplierWorkbook'
import {
  parseInventoryWorkbook,
  type InventoryItem,
  type InventoryMovement,
  type InventoryMovementKind,
  type InventoryResponse,
  type InventorySyncResult,
} from '~/utils/inventory'

interface StoredItem {
  key: string
  pieces: number
  sold: number
  price: number | null
  first_seen_at: string
  removed_at: string | null
  baseline: boolean
  supplier: string | null
  description: string | null
  size: string | null
}

type NewMovement = Omit<InventoryMovement, 'id' | 'at'> & { at?: string }

/** One sync at a time, so two open tabs cannot log the same change twice. */
let syncing: Promise<unknown> = Promise.resolve()

/** A missing table (migration not run) shows the page without tracking instead of failing. */
const isMissingTable = (error: { code?: string; message?: string } | null) =>
  Boolean(error && (error.code === '42P01' || error.code === 'PGRST205' || /does not exist|schema cache/i.test(error.message || '')))

async function loadStored(db: SupabaseClient): Promise<StoredItem[] | null> {
  const rows: StoredItem[] = []
  // PostgREST returns at most 1000 rows per request.
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from('inventory_items')
      .select('key,pieces,sold,price,first_seen_at,removed_at,baseline,supplier,description,size')
      .range(from, from + 999)
    if (isMissingTable(error)) return null
    if (error) throw error
    rows.push(...((data ?? []) as StoredItem[]))
    if (!data || data.length < 1000) return rows
  }
}

const toRow = (item: InventoryItem, now: string) => ({
  key: item.key,
  sheet: item.sheet,
  supplier: item.supplier,
  pedido: item.order,
  sku: item.sku,
  brand: item.brand,
  type: item.type,
  description: item.description,
  size: item.size,
  pieces: item.pieces,
  sold: item.sold,
  stock: item.stock,
  unit_cost: item.unitCost,
  price: item.price,
  last_seen_at: now,
  removed_at: null,
})

const money = (value: number | null) => (value == null ? '—' : `$${Number(value).toLocaleString('es-MX')}`)

/** Compare the sheet with the last snapshot, log the differences and save the new snapshot. */
async function sync(db: SupabaseClient, items: InventoryItem[]): Promise<InventorySyncResult | null> {
  const stored = await loadStored(db)
  if (!stored) return null

  const now = new Date().toISOString()
  const byKey = new Map(stored.map(row => [row.key, row]))
  const firstSync = stored.length === 0
  const movements: NewMovement[] = []
  const upserts: Array<Record<string, unknown>> = []
  const label = (item: InventoryItem) => ({ supplier: item.supplier, description: item.description || item.brand, size: item.size || null })
  const log = (item: InventoryItem, kind: InventoryMovementKind, qty: number | null, detail: string | null = null) =>
    movements.push({ item_key: item.key, kind, qty, detail, ...label(item) })

  for (const item of items) {
    const previous = byKey.get(item.key)
    const row: Record<string, unknown> = toRow(item, now)
    if (!previous) {
      row.first_seen_at = item.sheetDate || now
      row.baseline = firstSync && !item.sheetDate
      if (!firstSync) log(item, 'added', item.pieces, item.order || null)
    } else {
      // Every row in one upsert must carry the same columns, or PostgREST nulls the missing ones.
      row.first_seen_at = previous.first_seen_at
      row.baseline = previous.baseline
      // A "Fecha" typed into the sheet later replaces the unknown start date.
      if (item.sheetDate && previous.baseline) {
        row.first_seen_at = item.sheetDate
        row.baseline = false
      }
      if (previous.removed_at) log(item, 'added', item.pieces, 'restaurado')
      const soldDiff = item.sold - Number(previous.sold)
      const piecesDiff = item.pieces - Number(previous.pieces)
      if (soldDiff > 0) log(item, 'sold', soldDiff)
      if (soldDiff < 0) log(item, 'adjust', soldDiff, 'vendidos')
      if (piecesDiff > 0) log(item, 'restock', piecesDiff)
      if (piecesDiff < 0) log(item, 'adjust', piecesDiff, 'piezas')
      const oldPrice = previous.price == null ? null : Number(previous.price)
      if (oldPrice !== item.price && !(oldPrice == null && item.price == null)) {
        log(item, 'price', null, `${money(oldPrice)} → ${money(item.price)}`)
      }
    }
    upserts.push(row)
  }

  // Never mark the whole history removed because one download came back short.
  const seen = new Set(items.map(item => item.key))
  const active = stored.filter(row => !row.removed_at)
  const missing = active.filter(row => !seen.has(row.key))
  const removals = items.length >= active.length * 0.5 ? missing : []
  for (const row of removals) {
    movements.push({ item_key: row.key, kind: 'removed', qty: null, detail: null, supplier: row.supplier, description: row.description, size: row.size })
  }

  for (let i = 0; i < upserts.length; i += 500) {
    const { error } = await db.from('inventory_items').upsert(upserts.slice(i, i + 500), { onConflict: 'key' })
    if (error) throw error
  }
  if (removals.length) {
    const { error } = await db.from('inventory_items').update({ removed_at: now }).in('key', removals.map(row => row.key))
    if (error) throw error
  }
  for (let i = 0; i < movements.length; i += 500) {
    const { error } = await db.from('inventory_movements').insert(movements.slice(i, i + 500).map(m => ({ ...m, at: now })))
    if (error) throw error
  }
  const counts: InventorySyncResult['counts'] = {}
  for (const movement of movements) counts[movement.kind] = (counts[movement.kind] || 0) + 1
  return { at: now, firstSync, counts }
}

/**
 * Admin-only: every purchase line from the supplier tabs ("360Paint.Pedidos" onward) in one
 * list, with when each line first appeared and the latest movements. Reading the sheet also
 * records what changed since the last read. ?refresh=1 skips the 5-minute file cache.
 */
export default defineEventHandler(async (event): Promise<InventoryResponse> => {
  const { adminClient } = await requireAdmin(event)
  const XLSX = await import('xlsx')
  const workbook = await loadSupplierWorkbook(getQuery(event).refresh === '1')

  let parsed: ReturnType<typeof parseInventoryWorkbook>
  try {
    parsed = parseInventoryWorkbook(XLSX, workbook)
  } catch (e: any) {
    throw createError({ statusCode: 502, message: e?.message || 'Could not read the supplier tabs' })
  }
  const { items, sheets } = parsed

  const run = syncing.then(() => sync(adminClient, items))
  syncing = run.catch(() => {})
  const tracked = await run

  let movements: InventoryMovement[] = []
  let trackingSince: string | null = null
  if (tracked) {
    const [firstSeen, { data: recent, error: recentError }, { data: oldest }] = await Promise.all([
      loadStored(adminClient),
      adminClient.from('inventory_movements').select('*').order('at', { ascending: false }).order('id', { ascending: false }).limit(200),
      adminClient.from('inventory_items').select('first_seen_at').eq('baseline', true).order('first_seen_at').limit(1),
    ])
    if (recentError) throw recentError
    const seenByKey = new Map((firstSeen ?? []).map(row => [row.key, row]))
    for (const item of items) {
      const row = seenByKey.get(item.key)
      item.firstSeenAt = row?.first_seen_at ?? null
      item.baseline = Boolean(row?.baseline)
    }
    movements = (recent ?? []) as InventoryMovement[]
    trackingSince = (oldest?.[0]?.first_seen_at as string) ?? null
  }

  // Prices set in the app replace the Excel's, after the sync so the snapshot keeps the Excel values.
  const appPrices = await applyAppPrices(adminClient, items)

  return {
    items,
    movements,
    tracking: Boolean(tracked),
    trackingSince,
    fetchedAt: new Date().toISOString(),
    sheets,
    synced: tracked || null,
    appPrices,
  }
})

/** Overlay inventory_price_overrides on the lines; false when the table does not exist yet. */
async function applyAppPrices(db: SupabaseClient, items: InventoryItem[]): Promise<boolean> {
  const { data, error } = await db.from('inventory_price_overrides').select('item_key, price, markup, set_at')
  if (isMissingTable(error)) return false
  if (error) throw error
  const byKey = new Map((data ?? []).map(row => [row.item_key as string, row]))
  for (const item of items) {
    const row = byKey.get(item.key)
    if (!row || item.isShipping) continue
    item.appPrice = { at: row.set_at, excelPrice: item.price, excelMarkup: item.markup }
    item.price = Number(row.price)
    item.markup = row.markup == null ? null : Number(row.markup)
  }
  return true
}
