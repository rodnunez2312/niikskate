import type { WorkBook } from 'xlsx'
import type { InventoryItem } from '~/utils/inventory'

/**
 * The Deshuesadero handover: on 30 Nov 2025 the whole inventory went to the Deshuesadero
 * shop to sell, tracked in its own Drive file (tab "Niik Stock"). It is the starting point
 * of the first report: what was handed over, and what was already missing before.
 */

export const HANDOVER_DATE = '2025-11-30'
const HANDOVER_TAB = 'Niik Stock'

export interface HandoverLine {
  name: string
  brand: string
  category: string
  supplier: string
  comments: string
  size: string
  order: string
  sku: string
  /** Pieces handed to Deshuesadero ("Stock Original"). */
  handed: number
  /** Pieces Deshuesadero still had in its file ("stock_quantity"). */
  stock: number
  /** Pieces Deshuesadero sold ("Vendidos"). */
  sold: number
  price: number | null
}

export interface HandoverSummary {
  date: string
  lines: number
  pieces: number
  stock: number
  sold: number
  /** Handed pieces at the sale price written in the handover file. */
  value: number
}

const norm = (value: unknown) =>
  String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase().replace(/\s+/g, ' ')
const sizeKey = (value: unknown) => norm(value).replace(/\s/g, '')
const count = (value: unknown) => Number(String(value ?? '').replace(/[$,\s]/g, '')) || 0
const price = (value: unknown) => {
  const n = Number(String(value ?? '').replace(/[$,\s]/g, ''))
  return Number.isFinite(n) && n > 0 ? n : null
}

export function parseHandoverWorkbook(XLSX: typeof import('xlsx'), workbook: WorkBook): HandoverLine[] {
  const sheet = workbook.Sheets[HANDOVER_TAB] ?? workbook.Sheets[workbook.SheetNames[0]!]
  if (!sheet) return []
  const rows = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, defval: '', raw: false })
  // The header row sits below a few title/blank rows.
  const headerAt = rows.findIndex(row => row.some(cell => String(cell).trim() === 'Pedido'))
  if (headerAt < 0) return []
  const header = rows[headerAt]!.map(cell => String(cell).trim())
  const at = (label: string) => header.indexOf(label)
  const col = {
    name: at('name'), brand: at('brand'), category: at('category'), supplier: at('Proovedor') >= 0 ? at('Proovedor') : at('Proveedor'),
    comments: at('Comentarios'), size: at('Size'), order: at('Pedido'), sku: at('id'),
    handed: at('Stock Original'), stock: at('stock_quantity'), sold: at('Vendidos'), price: at('price_mxn'),
  }
  const get = (row: string[], index: number) => (index >= 0 ? String(row[index] ?? '').trim() : '')
  return rows.slice(headerAt + 1)
    .filter(row => get(row, col.name))
    .map(row => ({
      name: get(row, col.name),
      brand: get(row, col.brand),
      category: get(row, col.category),
      supplier: get(row, col.supplier),
      comments: get(row, col.comments),
      size: get(row, col.size),
      order: get(row, col.order),
      sku: get(row, col.sku),
      handed: count(get(row, col.handed)),
      stock: count(get(row, col.stock)),
      sold: count(get(row, col.sold)),
      price: price(get(row, col.price)),
    }))
}

export function summarizeHandover(lines: HandoverLine[]): HandoverSummary {
  return {
    date: HANDOVER_DATE,
    lines: lines.length,
    pieces: lines.reduce((n, l) => n + l.handed, 0),
    stock: lines.reduce((n, l) => n + l.stock, 0),
    sold: lines.reduce((n, l) => n + l.sold, 0),
    value: lines.reduce((n, l) => n + l.handed * (l.price ?? 0), 0),
  }
}

export interface HandoverMatch {
  handed: number
  stock: number
  sold: number
}

/**
 * Matches inventory lines to the handover. Call `match` once per report row, in order:
 * an inventory line is found by its order + ID, else by description + size; a
 * description match is used once so two rows never count the same handed pieces.
 */
export function createHandoverMatcher(lines: HandoverLine[]) {
  const byId = new Map<string, HandoverMatch>()
  const byDescription = new Map<string, HandoverMatch>()
  const add = (map: Map<string, HandoverMatch>, key: string, line: HandoverLine) => {
    const entry = map.get(key) || { handed: 0, stock: 0, sold: 0 }
    entry.handed += line.handed
    entry.stock += line.stock
    entry.sold += line.sold
    map.set(key, entry)
  }
  for (const line of lines) {
    if (line.sku) add(byId, `${norm(line.order)}|${norm(line.sku)}`, line)
    add(byDescription, `${norm(line.name)}|${sizeKey(line.size)}`, line)
  }

  return function match(items: InventoryItem[]): HandoverMatch {
    const total: HandoverMatch = { handed: 0, stock: 0, sold: 0 }
    const plus = (m: HandoverMatch) => {
      total.handed += m.handed
      total.stock += m.stock
      total.sold += m.sold
    }
    for (const item of items) {
      const id = item.sku ? byId.get(`${norm(item.order)}|${norm(item.sku)}`) : undefined
      if (id) {
        plus(id)
        continue
      }
      const key = `${norm(item.description)}|${sizeKey(item.size)}`
      const found = byDescription.get(key)
      if (found) {
        plus(found)
        byDescription.delete(key)
      }
    }
    return total
  }
}
