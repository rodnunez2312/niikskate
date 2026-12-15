import { getRouterParam } from 'h3'
import { requireAdmin } from '~/server/utils/requireAdmin'
import { reportsTableError } from '~/server/utils/inventoryReportsDb'
import { loadDeshuesaderoWorkbook, loadSupplierWorkbook } from '~/server/utils/supplierWorkbook'
import { parseInventoryWorkbook, type InventoryItem } from '~/utils/inventory'
import { createHandoverMatcher, parseHandoverWorkbook, summarizeHandover, type HandoverLine, type HandoverSummary } from '~/utils/deshuesadero'

interface StoredItem {
  id: number
  inventory_keys: string[] | null
  [field: string]: unknown
}

const unique = (values: string[]) => [...new Set(values.map(v => v.trim()).filter(Boolean))]

/**
 * Admin-only: one report with all its differences and their justifications. Each row also
 * gets, from the current Drive files, its orders, comments and special notes, and how many
 * pieces were handed to Deshuesadero (null when that file cannot be read).
 */
export default defineEventHandler(async (event) => {
  const { adminClient } = await requireAdmin(event)
  const id = getRouterParam(event, 'id')
  const { data: report, error } = await adminClient
    .from('inventory_reports')
    .select('id,kind,title,summary,created_at,deleted_at,creator:profiles!created_by(full_name)')
    .eq('id', id!)
    .maybeSingle()
  if (error) throw reportsTableError(error)
  if (!report) throw createError({ statusCode: 404, message: 'Report not found' })

  const items: StoredItem[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error: itemsError } = await adminClient
      .from('inventory_report_items')
      .select('*,justifier:profiles!justified_by(full_name)')
      .eq('report_id', id!)
      .order('id')
      .range(from, from + 999)
    if (itemsError) throw reportsTableError(itemsError)
    items.push(...((data ?? []) as StoredItem[]))
    if (!data || data.length < 1000) break
  }

  // Edit history of the justifications, newest first, attached to each row below.
  const historyByItem = new Map<number, unknown[]>()
  const { data: history, error: historyError } = await adminClient
    .from('inventory_report_item_history')
    .select('id,item_id,action,old_text,new_text,changed_at,changer:profiles!changed_by(full_name)')
    .eq('report_id', id!)
    .order('id', { ascending: false })
  if (historyError) throw reportsTableError(historyError)
  for (const row of history ?? []) {
    const list = historyByItem.get(row.item_id as number) ?? []
    list.push(row)
    historyByItem.set(row.item_id as number, list)
  }

  const XLSX = await import('xlsx')
  const warnings: string[] = []

  let byKey = new Map<string, InventoryItem>()
  let inventory: { pieces: number; value: number } | null = null
  try {
    const parsed = parseInventoryWorkbook(XLSX, await loadSupplierWorkbook())
    byKey = new Map(parsed.items.map(item => [item.key, item]))
    const stocked = parsed.items.filter(item => !item.isShipping && item.stock > 0)
    inventory = {
      pieces: stocked.reduce((n, item) => n + item.stock, 0),
      value: stocked.reduce((n, item) => n + item.stock * (item.unitCost ?? 0), 0),
    }
  } catch (e: any) {
    warnings.push(`Inventario: ${e?.message || 'no se pudo leer el Excel'}`)
  }

  let match: ReturnType<typeof createHandoverMatcher> | null = null
  let handover: HandoverSummary | null = null
  let handoverLines: HandoverLine[] = []
  try {
    const lines = parseHandoverWorkbook(XLSX, await loadDeshuesaderoWorkbook())
    handoverLines = lines
    if (lines.length) {
      match = createHandoverMatcher(lines)
      handover = summarizeHandover(lines)
    } else {
      warnings.push('Deshuesadero: la pestaña "Niik Stock" no tiene líneas')
    }
  } catch (e: any) {
    warnings.push(`Deshuesadero: ${e?.message || 'no se pudo leer el archivo'}`)
  }

  // One product can appear in two rows (e.g. hidden and missing pieces): match it once.
  const matched = new Map<string, ReturnType<NonNullable<typeof match>>>()
  const enriched = items.map((item) => {
    const lines = (item.inventory_keys ?? []).map(key => byKey.get(key)).filter((line): line is InventoryItem => Boolean(line))
    const groupKey = (item.inventory_keys ?? []).join('\n')
    let found = matched.get(groupKey) ?? null
    if (!found && match && lines.length) {
      found = match(lines)
      matched.set(groupKey, found)
    }
    return {
      ...item,
      history: historyByItem.get(item.id) ?? [],
      orders: unique(lines.map(line => line.order)).join(', ') || null,
      skus: unique(lines.map(line => line.sku)).join(', ') || null,
      comments: unique(lines.map(line => line.comments)).join(' · ') || null,
      notes: unique(lines.map(line => line.notes)).join(' · ') || null,
      // Only rows with inventory lines can have been handed over.
      handed: match ? (lines.length ? found!.handed : null) : null,
      handover_stock: found?.stock ?? null,
      handover_sold: found?.sold ?? null,
    }
  })

  return { report, items: enriched, context: { handover, handoverLines, inventory, warnings } }
})
