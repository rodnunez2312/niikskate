import type { InventoryItem } from '~/utils/inventory'

/**
 * Inventory reports: compare the purchase history (Drive sheet) with what the skateshop
 * shows, and list every difference so each one gets a justification.
 */

export type ReportKind = 'shop_vs_inventory' | 'physical_count'

export type DiscrepancyKind =
  /** Inventory has stock, the shop has no product for it. */
  | 'missing_in_shop'
  /** Matched, but the shop product is hidden (not for sale). */
  | 'hidden_in_shop'
  /** Matched, the shop shows fewer pieces than the inventory: pieces unaccounted for. */
  | 'shop_less'
  /** Matched, the shop shows more pieces than the inventory says are left. */
  | 'shop_more'
  /** A shop product with no line in the inventory. */
  | 'not_in_inventory'
  /** Matched, same stock, different sale price. */
  | 'price'

/** Kinds where pieces may be lost: these need a justification before the report can close. */
export const LOSS_KINDS: DiscrepancyKind[] = ['missing_in_shop', 'shop_less']

export interface ShopProduct {
  id: string
  sku: string | null
  name: string
  brand: string | null
  size: string | null
  price: number | null
  stock_quantity: number
  is_active: boolean
}

export interface Discrepancy {
  kind: DiscrepancyKind
  inventory_keys: string[]
  product_id: string | null
  product_sku: string | null
  product_name: string | null
  description: string
  supplier: string | null
  brand: string | null
  size: string | null
  inventory_stock: number | null
  shop_stock: number | null
  /** Shop − inventory, in pieces. */
  difference: number | null
  unit_cost: number | null
  inventory_price: number | null
  shop_price: number | null
  /** Pieces unaccounted for × wholesale cost. */
  value_at_risk: number
  /** 0–1, how sure the name/size match is; null when nothing matched. */
  match_score: number | null
}

export interface ReportSummary {
  shopProducts: number
  inventoryProducts: number
  matched: number
  counts: Partial<Record<DiscrepancyKind, number>>
  missingPieces: number
  valueAtRisk: number
  /** Matches below this score are flagged for a second look. */
  weakMatches: number
}

export const WEAK_MATCH = 0.85
const MIN_MATCH = 0.6

const STOP = new Set(['de', 'la', 'el', 'los', 'las', 'y', 'con', 'en', 'x', 'modelo', 'marca', 'medida', 'tabla', 'sin', 'color'])

const norm = (value: unknown) =>
  String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9.]+/g, ' ').trim()
const tokens = (value: string) => new Set(norm(value).split(' ').filter(t => t && !STOP.has(t)))
const sizeKey = (value: unknown) => norm(value).replace(/\s/g, '').replace(/(mm|cms?|in)$/, '')

/** One product in the inventory: lines with the same brand, description and size, across orders. */
interface InventoryGroup {
  key: string
  lines: InventoryItem[]
  description: string
  supplier: string
  brand: string
  size: string
  stock: number
  unitCost: number | null
  price: number | null
  tokens: Set<string>
}

function groupInventory(items: InventoryItem[]): InventoryGroup[] {
  const groups = new Map<string, InventoryGroup>()
  for (const item of items) {
    if (item.isShipping) continue
    const key = [norm(item.brand), norm(item.description), sizeKey(item.size)].join('|')
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        lines: [],
        description: item.description || item.brand,
        supplier: item.supplier,
        brand: item.brand,
        size: item.size,
        stock: 0,
        unitCost: null,
        price: null,
        tokens: tokens(`${item.description} ${item.brand} ${item.type}`),
      }
      groups.set(key, group)
    }
    group.lines.push(item)
    group.stock += item.stock
    // Latest order wins for cost and price.
    if (item.unitCost != null) group.unitCost = item.unitCost
    if (item.price != null) group.price = item.price
  }
  return [...groups.values()]
}

function score(product: ShopProduct, group: InventoryGroup): number {
  const a = tokens(`${product.name} ${product.brand ?? ''}`)
  if (!a.size || !group.tokens.size) return 0
  let shared = 0
  for (const t of a) if (group.tokens.has(t)) shared++
  let s = shared / Math.min(a.size, group.tokens.size)
  if (product.size && group.size) s += sizeKey(product.size) === sizeKey(group.size) ? 0.25 : -0.15
  if (norm(product.brand) && norm(product.brand) === norm(group.brand)) s += 0.15
  return s
}

/** Shop vs inventory: one discrepancy per difference, and the totals for the history table. */
export function compareShopWithInventory(products: ShopProduct[], items: InventoryItem[]) {
  const groups = groupInventory(items)

  // Best pairs first, each product and each inventory group used once.
  const pairs: Array<{ product: ShopProduct; group: InventoryGroup; s: number }> = []
  for (const product of products) {
    for (const group of groups) {
      const s = score(product, group)
      if (s >= MIN_MATCH) pairs.push({ product, group, s })
    }
  }
  pairs.sort((a, b) => b.s - a.s)
  const usedProducts = new Set<string>()
  const usedGroups = new Set<string>()
  const matches: typeof pairs = []
  for (const pair of pairs) {
    if (usedProducts.has(pair.product.id) || usedGroups.has(pair.group.key)) continue
    usedProducts.add(pair.product.id)
    usedGroups.add(pair.group.key)
    matches.push(pair)
  }

  const out: Discrepancy[] = []
  const base = (group: InventoryGroup | null, product: ShopProduct | null, s: number | null) => ({
    inventory_keys: group ? group.lines.map(line => line.key) : [],
    product_id: product?.id ?? null,
    product_sku: product?.sku ?? null,
    product_name: product?.name ?? null,
    description: group?.description || product?.name || '',
    supplier: group?.supplier ?? null,
    brand: group?.brand || product?.brand || null,
    size: group?.size || product?.size || null,
    inventory_stock: group ? group.stock : null,
    shop_stock: product ? product.stock_quantity : null,
    difference: group && product ? product.stock_quantity - group.stock : null,
    unit_cost: group?.unitCost ?? null,
    inventory_price: group?.price ?? null,
    shop_price: product?.price ?? null,
    match_score: s == null ? null : Math.min(1, Math.round(s * 100) / 100),
    value_at_risk: 0,
  })

  for (const { product, group, s } of matches) {
    const diff = product.stock_quantity - group.stock
    const cost = group.unitCost ?? 0
    if (!product.is_active && group.stock > 0) {
      out.push({ ...base(group, product, s), kind: 'hidden_in_shop' })
    }
    if (diff < 0) {
      out.push({ ...base(group, product, s), kind: 'shop_less', value_at_risk: -diff * cost })
    } else if (diff > 0) {
      out.push({ ...base(group, product, s), kind: 'shop_more' })
    } else if (group.price != null && product.price != null && Math.abs(group.price - product.price) >= 1) {
      out.push({ ...base(group, product, s), kind: 'price' })
    }
  }
  for (const group of groups) {
    if (usedGroups.has(group.key) || group.stock <= 0) continue
    out.push({ ...base(group, null, null), kind: 'missing_in_shop', value_at_risk: group.stock * (group.unitCost ?? 0) })
  }
  for (const product of products) {
    if (usedProducts.has(product.id)) continue
    out.push({ ...base(null, product, null), kind: 'not_in_inventory' })
  }

  const counts: ReportSummary['counts'] = {}
  for (const d of out) counts[d.kind] = (counts[d.kind] || 0) + 1
  const lossy = out.filter(d => LOSS_KINDS.includes(d.kind))
  const summary: ReportSummary = {
    shopProducts: products.length,
    inventoryProducts: groups.filter(g => g.stock > 0).length,
    matched: matches.length,
    counts,
    missingPieces: lossy.reduce((n, d) => n + (d.kind === 'missing_in_shop' ? d.inventory_stock ?? 0 : -(d.difference ?? 0)), 0),
    valueAtRisk: lossy.reduce((n, d) => n + d.value_at_risk, 0),
    weakMatches: matches.filter(m => m.s < WEAK_MATCH).length,
  }
  return { discrepancies: out, summary }
}
