import type { WorkBook } from 'xlsx'

/** One purchase line from a supplier's "Pedidos" tab. Money is MXN. */
export interface InventoryItem {
  /** Stable across syncs: tab + order + id + description + size (+ #n for exact repeats). */
  key: string
  sheet: string
  row: number
  supplier: string
  order: string
  sku: string
  brand: string
  type: string
  description: string
  size: string
  pieces: number
  sold: number
  stock: number
  unitCost: number | null
  /** Shipping allocated to each piece ("Envio x unidad"). */
  shippingPerUnit: number
  /** What was paid for the line ("Precio Total"), shipping lines included. */
  invested: number
  price: number | null
  /** Target markup from "% Ganancia": 0.7 = sell at cost × 1.7. */
  markup: number | null
  /** "Comentario" column. */
  comments: string
  /** Column A ("Nota especial"): marks from a past stock count — Y/N, who held the piece (JOEL, ROD…). */
  notes: string
  /** "Promos": pieces given away in offers applied by hand. Already counted in Vendidos. */
  promoPieces: number
  /** "Total promo" / "Venta promo" as typed in the sheet (cost and sale value of the promo pieces). */
  promoCost: number | null
  promoRevenue: number | null
  /** "Descuento Socio": pieces a partner bought with their own money; their profit is not ours. */
  partnerPieces: number
  /** Shipping-only lines: count toward investment, not products. */
  isShipping: boolean
  /** From an optional "Fecha" column in the tab, ISO date. */
  sheetDate: string | null
  /** Set by the server from tracking: first time the app saw this line. */
  firstSeenAt?: string | null
  /** True for lines that already existed when tracking started (real date unknown). */
  baseline?: boolean
  /**
   * Set by the server when the price was changed in the app: `price` and `markup` then hold the
   * app's values and these keep the Excel's.
   */
  appPrice?: { at: string; excelPrice: number | null; excelMarkup: number | null } | null
}

export type InventoryMovementKind = 'added' | 'removed' | 'sold' | 'restock' | 'adjust' | 'price'

export interface InventoryMovement {
  id: number
  item_key: string
  kind: InventoryMovementKind
  qty: number | null
  detail: string | null
  supplier: string | null
  description: string | null
  size: string | null
  at: string
}

export interface InventoryResponse {
  items: InventoryItem[]
  movements: InventoryMovement[]
  /** False until supabase/migrations/add_inventory_tracking.sql has run. */
  tracking: boolean
  trackingSince: string | null
  fetchedAt: string
  /** Tabs read, in workbook order. */
  sheets: string[]
  /** What this read changed (movements logged now); null without tracking. */
  synced: InventorySyncResult | null
  /** False until supabase/migrations/add_inventory_price_overrides.sql has run. */
  appPrices: boolean
}

export interface InventorySyncResult {
  at: string
  /** First read ever: the sheet becomes the starting point, nothing is logged. */
  firstSync: boolean
  counts: Partial<Record<InventoryMovementKind, number>>
}

/** Supplier tabs start at this one; everything before it is catalog/admin data. */
export const FIRST_INVENTORY_SHEET = '360Paint.Pedidos'
/** Tabs after the first supplier tab that are not purchase history. */
const NOT_INVENTORY = new Set(['competition prices'])

const normalizeHeader = (value: unknown) =>
  String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase()

/** "$1,234.50", "1234.5" or a number → number; blank or text → null. */
export function parseMoney(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const cleaned = String(value ?? '').replace(/[$,\s]/g, '')
  if (!cleaned) return null
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : null
}

/** 0.7, "70%" or "70" → 0.7. */
function parsePercent(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const text = String(value ?? '').trim()
  if (!text) return null
  const n = Number(text.replace(/[%,\s]/g, ''))
  if (!Number.isFinite(n)) return null
  return text.includes('%') || n > 5 ? n / 100 : n
}

const keyPart = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase().replace(/\s+/g, ' ')

const HEADER_FIELDS: Record<string, string> = {
  proovedor: 'supplier',
  proveedor: 'supplier',
  pedido: 'order',
  id: 'sku',
  marca: 'brand',
  tipo: 'type',
  descripcion: 'description',
  talla: 'size',
  piezas: 'pieces',
  'precio mayoreo': 'unitCost',
  'precio total': 'invested',
  vendidos: 'sold',
  stock: 'stock',
  'total venta': 'price',
  'precio venta': 'priceBase',
  'envio x unidad': 'shippingPerUnit',
  comentario: 'comments',
  comentarios: 'comments',
  '% ganancia': 'markup',
  promos: 'promoPieces',
  'total promo': 'promoCost',
  'venta promo': 'promoRevenue',
  'descuento socio': 'partnerPieces',
  fecha: 'date',
  'fecha de compra': 'date',
}

function cellDate(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString()
  if (typeof value === 'number' && value > 30000 && value < 80000) {
    // Excel serial day → UTC date.
    return new Date(Math.round((value - 25569) * 86400000)).toISOString()
  }
  const text = String(value ?? '').trim()
  const m = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/)
  if (m) {
    const year = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3])
    const date = new Date(Date.UTC(year, Number(m[2]) - 1, Number(m[1]), 12))
    return Number.isNaN(date.getTime()) ? null : date.toISOString()
  }
  return null
}

/** Every purchase line from the supplier tabs ("360Paint.Pedidos" onward), as one list. */
export function parseInventoryWorkbook(XLSX: typeof import('xlsx'), workbook: WorkBook): { items: InventoryItem[]; sheets: string[] } {
  const start = workbook.SheetNames.indexOf(FIRST_INVENTORY_SHEET)
  if (start < 0) throw new Error(`The file has no "${FIRST_INVENTORY_SHEET}" tab`)
  const sheets: string[] = []
  const items: InventoryItem[] = []

  for (const sheet of workbook.SheetNames.slice(start)) {
    if (NOT_INVENTORY.has(sheet.trim().toLowerCase())) continue
    const ws = workbook.Sheets[sheet]
    if (!ws) continue
    // Raw values for numbers; formatted text for labels (sizes like 8.5 are often stored as dates).
    const raw = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '', raw: true })
    const text = XLSX.utils.sheet_to_json<string[]>(ws, { header: 1, defval: '', raw: false })
    const headerRow = raw.findIndex(row => row.some(cell => normalizeHeader(cell) === 'pedido'))
    if (headerRow < 0) continue
    sheets.push(sheet)

    const at: Record<string, number> = {}
    raw[headerRow]!.forEach((cell, index) => {
      const field = HEADER_FIELDS[normalizeHeader(cell)]
      if (field && at[field] === undefined) at[field] = index
    })
    // Column A has no header in most tabs: a Y/N stock flag or who holds the piece.
    const flagColumn = normalizeHeader(raw[headerRow]![0]) === 'proovedor' || at.supplier === 0 ? -1 : 0

    const lines: Array<{ rowIndex: number; r: unknown[]; t: string[] }> = []
    for (let i = headerRow + 1; i < raw.length; i++) {
      const r = raw[i]!
      const t = text[i] || []
      const label = (field: string) => (at[field] === undefined ? '' : String(t[at[field]!] ?? '').trim())
      if (!label('description') && !label('brand')) continue
      lines.push({ rowIndex: i, r, t })
    }

    // The supplier column has typos in some rows ("Proovedor", "lll"): use the tab's most common value.
    const counts = new Map<string, number>()
    for (const { t } of lines) {
      const value = at.supplier === undefined ? '' : String(t[at.supplier] ?? '').trim()
      if (value && normalizeHeader(value) !== 'proovedor') counts.set(value, (counts.get(value) || 0) + 1)
    }
    const supplier = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || sheet.replace(/\.pedidos$/i, '')

    const seen = new Map<string, number>()
    for (const { rowIndex, r, t } of lines) {
      const label = (field: string) => (at[field] === undefined ? '' : String(t[at[field]!] ?? '').trim())
      const num = (field: string) => (at[field] === undefined ? null : parseMoney(r[at[field]!]))
      const brand = label('brand')
      const type = label('type')
      const isShipping = [brand, type, label('description')].some(value => /^env[ií]o$/i.test(value))
      const pieces = num('pieces') ?? 0
      const sold = num('sold') ?? 0
      const stockCell = num('stock')
      const unitCost = num('unitCost')
      const invested = num('invested') ?? (unitCost != null ? unitCost * pieces : 0)

      const base = [sheet, label('order'), label('sku'), label('description'), label('size')].map(keyPart).join('|')
      const repeat = (seen.get(base) || 0) + 1
      seen.set(base, repeat)
      const flag = flagColumn === 0 ? String(t[0] ?? '').trim() : ''

      items.push({
        key: repeat > 1 ? `${base}#${repeat}` : base,
        sheet,
        row: rowIndex + 1,
        supplier,
        order: label('order'),
        sku: label('sku'),
        brand,
        type,
        description: label('description'),
        size: label('size'),
        pieces,
        sold,
        stock: isShipping ? 0 : stockCell ?? Math.max(pieces - sold, 0),
        unitCost,
        shippingPerUnit: num('shippingPerUnit') ?? 0,
        invested,
        price: num('price') ?? num('priceBase'),
        markup: parsePercent(at.markup === undefined ? '' : r[at.markup]),
        comments: label('comments'),
        notes: flag,
        promoPieces: isShipping ? 0 : num('promoPieces') ?? 0,
        promoCost: isShipping ? null : num('promoCost'),
        promoRevenue: isShipping ? null : num('promoRevenue'),
        partnerPieces: isShipping ? 0 : num('partnerPieces') ?? 0,
        isShipping,
        sheetDate: at.date === undefined ? null : cellDate(r[at.date]),
      })
    }
  }
  return { items, sheets }
}

/** Money made and spent on a line, from the sheet's own numbers. */
export function itemFigures(item: InventoryItem) {
  const unitCost = item.unitCost ?? 0
  const price = item.price ?? 0
  const revenue = item.sold * price
  const soldCost = item.sold * (unitCost + item.shippingPerUnit)
  const profit = revenue - soldCost
  // Both kinds of pieces are inside Vendidos; never take off more pieces than were sold.
  const promo = Math.min(item.promoPieces, item.sold)
  const partner = Math.min(item.partnerPieces, item.sold - promo)
  /** Sale value of promo pieces: counted as sold, but no money came in. */
  const promoLoss = promo * price
  /** What partner pieces would have earned: their money, their profit. */
  const partnerProfit = partner * (price - unitCost - item.shippingPerUnit)
  return {
    revenue,
    soldCost,
    profit,
    promoLoss,
    partnerProfit,
    /** Net profit after promos and partner purchases. */
    realProfit: profit - promoLoss - partnerProfit,
    /** If every piece bought sells at the listed price. */
    potentialProfit: item.pieces * (price - unitCost - item.shippingPerUnit),
    stockCost: item.stock * unitCost,
    stockRetail: item.stock * price,
  }
}

export interface InventoryTotals {
  invested: number
  shipping: number
  piecesBought: number
  piecesSold: number
  piecesInStock: number
  linesInStock: number
  revenue: number
  soldCost: number
  profit: number
  stockCost: number
  stockRetail: number
  promoPieces: number
  partnerPieces: number
  promoLoss: number
  partnerProfit: number
  realProfit: number
}

export function inventoryTotals(items: InventoryItem[]): InventoryTotals {
  const totals: InventoryTotals = {
    invested: 0, shipping: 0, piecesBought: 0, piecesSold: 0, piecesInStock: 0, linesInStock: 0,
    revenue: 0, soldCost: 0, profit: 0, stockCost: 0, stockRetail: 0,
    promoPieces: 0, partnerPieces: 0, promoLoss: 0, partnerProfit: 0, realProfit: 0,
  }
  for (const item of items) {
    totals.invested += item.invested
    if (item.isShipping) {
      totals.shipping += item.invested
      continue
    }
    const figures = itemFigures(item)
    totals.piecesBought += item.pieces
    totals.piecesSold += item.sold
    totals.piecesInStock += item.stock
    if (item.stock > 0) totals.linesInStock++
    totals.revenue += figures.revenue
    totals.soldCost += figures.soldCost
    totals.profit += figures.profit
    totals.stockCost += figures.stockCost
    totals.stockRetail += figures.stockRetail
    totals.promoPieces += item.promoPieces
    totals.partnerPieces += item.partnerPieces
    totals.promoLoss += figures.promoLoss
    totals.partnerProfit += figures.partnerProfit
    totals.realProfit += figures.realProfit
  }
  return totals
}
