/** One row of the supplier catalog sheet (first tab). Prices are MXN. */
export interface SupplierCatalogItem {
  row: number
  supplier: string
  /** Pedido and id only when the tab has those columns. */
  order: string
  sku: string
  brand: string
  type: string
  description: string
  size: string
  pieces: number | null
  wholesale: number | null
  retail: number | null
  comments: string
  notes: string
}

export interface SupplierCatalogResponse {
  items: SupplierCatalogItem[]
  sheetName: string
  fetchedAt: string
}

/** "$1,234.50", "1234.5" or a number → number; blank or text → null. */
export function parseCatalogPrice(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const cleaned = String(value ?? '').replace(/[$,\s]/g, '')
  if (!cleaned) return null
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : null
}

/** Markup over wholesale, e.g. 0.5 for buying at 100 and selling at 150. */
export function catalogMarkup(item: Pick<SupplierCatalogItem, 'wholesale' | 'retail'>): number | null {
  if (!item.wholesale || item.retail == null) return null
  return (item.retail - item.wholesale) / item.wholesale
}

/** Groups "PLAYERA" with "Playera" and "catrina" with "Catrina" for filters. */
export function catalogKey(value: string): string {
  return value.trim().toLocaleLowerCase('es')
}

/**
 * Column filter box: text matches anywhere (case/accents ignored); for numeric columns
 * ">5", "<=100", "=0" or a bare number compare against `numeric`.
 */
export function matchesColumnQuery(query: string, text: string, numeric?: number | null): boolean {
  const q = query.trim()
  if (!q) return true
  if (numeric !== undefined) {
    const comparison = q.replace(/[$,\s%]/g, '').match(/^(>=|<=|>|<|=)?(-?\d+(?:\.\d+)?)$/)
    if (comparison) {
      if (numeric == null) return false
      const target = Number(comparison[2])
      switch (comparison[1]) {
        case '>': return numeric > target
        case '<': return numeric < target
        case '>=': return numeric >= target
        case '<=': return numeric <= target
        default: return Math.abs(numeric - target) < 0.005
      }
    }
  }
  const strip = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase('es')
  return strip(text).includes(strip(q))
}

export interface SupplierTypeGroup {
  key: string
  label: string
  count: number
  types: Array<{ key: string; label: string; count: number }>
}

/**
 * Suppliers with their product types, for the grouped "proveedor → tipo" filter.
 * Spellings that differ only by case or accents merge ("PLAYERA" = "Playera").
 */
export function supplierTypeGroups(items: Array<{ supplier: string; type: string }>): SupplierTypeGroup[] {
  const groups = new Map<string, { key: string; label: string; count: number; types: Map<string, { label: string; count: number }> }>()
  for (const item of items) {
    if (!item.supplier) continue
    const key = catalogKey(item.supplier)
    let group = groups.get(key)
    if (!group) groups.set(key, (group = { key, label: item.supplier, count: 0, types: new Map() }))
    group.count++
    if (!item.type) continue
    const typeKey = catalogKey(item.type)
    const entry = group.types.get(typeKey)
    if (entry) entry.count++
    else group.types.set(typeKey, { label: item.type, count: 1 })
  }
  return [...groups.values()]
    .sort((a, b) => a.label.localeCompare(b.label, 'es'))
    .map(group => ({
      ...group,
      types: [...group.types.entries()]
        .map(([key, entry]) => ({ key, ...entry }))
        .sort((a, b) => a.label.localeCompare(b.label, 'es')),
    }))
}

/** Value of that filter: '' (all), '<supplier key>' or '<supplier key>|<type key>'. */
export function matchesSupplierTypeFilter(filter: string, item: { supplier: string; type: string }): boolean {
  if (!filter) return true
  const [supplier, type] = filter.split('|')
  if (supplier && catalogKey(item.supplier) !== supplier) return false
  if (type && catalogKey(item.type) !== type) return false
  return true
}
