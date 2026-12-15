<script setup lang="ts">
/**
 * Admin: purchase history from every supplier tab of the Drive file, as one table, plus a
 * summary (stock left, investment, profit) and the movements the server logs between reads.
 */
import {
  inventoryTotals,
  itemFigures,
  type InventoryItem,
  type InventoryMovement,
  type InventoryResponse,
} from '~/utils/inventory'
import AdminInventoryReports from '~/components/admin/InventoryReports.vue'
import AdminMarkupSimulator from '~/components/admin/MarkupSimulator.vue'
import AdminOrderToShop from '~/components/admin/OrderToShop.vue'
import type { MarkupTarget } from '~/utils/markupSimulator'
import { catalogKey, matchesColumnQuery, matchesSupplierTypeFilter, supplierTypeGroups } from '~/utils/supplierCatalog'

definePageMeta({
  middleware: ['auth', 'member'],
  layout: 'member',
})

const router = useRouter()
const user = useSupabaseUser()
const client = useSupabaseClient()
const { language } = useI18n()
const es = computed(() => language.value === 'es')

const ready = ref(false)
const loading = ref(true)
const errorMessage = ref<string | null>(null)
const data = ref<InventoryResponse | null>(null)
const view = ref<'summary' | 'table' | 'reports'>('summary')

const items = computed(() => data.value?.items ?? [])
const products = computed(() => items.value.filter(item => !item.isShipping))

// ---------------------------------------------------------------- formatting
const locale = computed(() => (es.value ? 'es-MX' : 'en-US'))
const money = (value: number | null | undefined, digits = 0) =>
  value == null ? '—' : new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: digits }).format(value)
const count = (value: number) => new Intl.NumberFormat(locale.value).format(Math.round(value * 100) / 100)
const percent = (value: number | null) => (value == null || !Number.isFinite(value) ? '—' : `${Math.round(value * 100)}%`)
const ratio = (a: number, b: number) => (b ? a / b : null)
const date = (iso: string | null | undefined, withTime = false) =>
  iso
    ? new Date(iso).toLocaleString(locale.value, withTime
      ? { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }
      : { day: 'numeric', month: 'short', year: 'numeric' })
    : '—'

// ---------------------------------------------------------------- summary
const totals = computed(() => inventoryTotals(items.value))

const kpis = computed(() => {
  const t = totals.value
  return [
    {
      label: es.value ? 'Inversión total' : 'Total invested',
      value: money(t.invested),
      hint: es.value ? `incluye ${money(t.shipping)} de envíos` : `includes ${money(t.shipping)} shipping`,
    },
    {
      label: es.value ? 'Ventas' : 'Sales',
      value: money(t.revenue),
      hint: es.value ? `${count(t.piecesSold)} piezas vendidas` : `${count(t.piecesSold)} pieces sold`,
    },
    {
      label: es.value ? 'Ganancia real' : 'Real profit',
      value: money(t.realProfit),
      hint: es.value
        ? `${percent(ratio(t.realProfit, t.revenue))} margen · sin promos ni socios: ${money(t.profit)}`
        : `${percent(ratio(t.realProfit, t.revenue))} margin · before promos and partners: ${money(t.profit)}`,
    },
    {
      label: es.value ? 'Promos y socios' : 'Promos & partners',
      value: money(t.promoLoss + t.partnerProfit),
      hint: es.value
        ? `${count(t.promoPieces)} pzas en promo (${money(t.promoLoss)}) · ${count(t.partnerPieces)} de socios (${money(t.partnerProfit)})`
        : `${count(t.promoPieces)} promo pcs (${money(t.promoLoss)}) · ${count(t.partnerPieces)} partner pcs (${money(t.partnerProfit)})`,
    },
    {
      label: es.value ? 'Productos restantes' : 'Stock left',
      value: `${count(t.piecesInStock)} ${es.value ? 'pzas' : 'pcs'}`,
      hint: es.value
        ? `${t.linesInStock} productos · ${percent(ratio(t.piecesSold, t.piecesBought))} vendido`
        : `${t.linesInStock} products · ${percent(ratio(t.piecesSold, t.piecesBought))} sold through`,
    },
    {
      label: es.value ? 'Stock a costo' : 'Stock at cost',
      value: money(t.stockCost),
      hint: es.value ? 'dinero aún en producto' : 'money still in product',
    },
    {
      label: es.value ? 'Stock a precio de venta' : 'Stock at retail',
      value: money(t.stockRetail),
      hint: es.value
        ? `${money(t.stockRetail - t.stockCost)} de ganancia posible`
        : `${money(t.stockRetail - t.stockCost)} potential profit`,
    },
  ]
})

type SupplierSortKey = 'supplier' | 'invested' | 'piecesBought' | 'piecesSold' | 'piecesInStock' | 'revenue' | 'profit' | 'margin' | 'sellThrough' | 'stockCost'
const supplierSort = ref<SupplierSortKey>('invested')
const supplierDir = ref<1 | -1>(-1)

const supplierRows = computed(() => {
  const groups = new Map<string, InventoryItem[]>()
  for (const item of items.value) {
    const list = groups.get(item.supplier) || []
    list.push(item)
    groups.set(item.supplier, list)
  }
  const rows = [...groups.entries()].map(([supplier, list]) => {
    const t = inventoryTotals(list)
    return {
      supplier,
      orders: new Set(list.map(item => item.order).filter(Boolean)).size,
      ...t,
      profit: t.realProfit,
      margin: ratio(t.realProfit, t.revenue),
      sellThrough: ratio(t.piecesSold, t.piecesBought),
    }
  })
  const key = supplierSort.value
  return rows.sort((a, b) => {
    if (key === 'supplier') return a.supplier.localeCompare(b.supplier, 'es') * supplierDir.value
    return (((a[key] ?? -Infinity) as number) - ((b[key] ?? -Infinity) as number)) * supplierDir.value
  })
})

const SUPPLIER_COLUMNS = computed((): Array<{ id: SupplierSortKey; label: string }> => [
  { id: 'supplier', label: es.value ? 'Proveedor' : 'Supplier' },
  { id: 'invested', label: es.value ? 'Inversión' : 'Invested' },
  { id: 'piecesBought', label: es.value ? 'Compradas' : 'Bought' },
  { id: 'piecesSold', label: es.value ? 'Vendidas' : 'Sold' },
  { id: 'piecesInStock', label: 'Stock' },
  { id: 'stockCost', label: es.value ? 'Stock a costo' : 'Stock at cost' },
  { id: 'revenue', label: es.value ? 'Ventas' : 'Sales' },
  { id: 'profit', label: es.value ? 'Ganancia real' : 'Real profit' },
  { id: 'margin', label: es.value ? '% Margen' : '% Margin' },
  { id: 'sellThrough', label: es.value ? '% Vendido' : '% Sold' },
])

function sortSuppliers(key: SupplierSortKey) {
  if (supplierSort.value === key) supplierDir.value = supplierDir.value === 1 ? -1 : 1
  else {
    supplierSort.value = key
    supplierDir.value = key === 'supplier' ? 1 : -1
  }
}

// ---------------------------------------------------------------- movements
const MOVEMENT_STYLE: Record<string, { es: string; en: string; cls: string }> = {
  added: { es: 'Agregado', en: 'Added', cls: 'bg-emerald-500/15 text-emerald-300' },
  removed: { es: 'Eliminado', en: 'Removed', cls: 'bg-red-500/15 text-red-300' },
  sold: { es: 'Vendido', en: 'Sold', cls: 'bg-gold-400/15 text-gold-400' },
  restock: { es: 'Reabasto', en: 'Restock', cls: 'bg-sky-500/15 text-sky-300' },
  adjust: { es: 'Ajuste', en: 'Adjustment', cls: 'bg-gray-500/20 text-gray-300' },
  price: { es: 'Precio', en: 'Price', cls: 'bg-violet-500/15 text-violet-300' },
}
const movementKind = ref('')
const movements = computed(() =>
  (data.value?.movements ?? []).filter(m => !movementKind.value || m.kind === movementKind.value),
)
function movementQty(movement: InventoryMovement) {
  if (movement.qty == null) return ''
  const qty = Number(movement.qty)
  return `${qty > 0 && movement.kind !== 'sold' && movement.kind !== 'added' ? '+' : ''}${count(qty)} ${es.value ? 'pzas' : 'pcs'}`
}

const recentlyAdded = computed(() =>
  products.value
    .filter(item => item.firstSeenAt && !item.baseline)
    .sort((a, b) => (b.firstSeenAt! > a.firstSeenAt! ? 1 : -1))
    .slice(0, 10),
)

// ---------------------------------------------------------------- table
const search = ref('')
const stockFilter = ref<'' | 'in' | 'out'>('')
const showShipping = ref(false)
/** "Pasar pedido a tienda" dialog. */
const orderToShopOpen = ref(false)

/** Line open in the Ganancia % simulator. */
const simulated = ref<InventoryItem | null>(null)
const priceSaving = ref(false)
const priceError = ref<string | null>(null)
watch(simulated, () => { priceError.value = null })

const simulatedTarget = computed((): MarkupTarget | null => {
  const item = simulated.value
  if (!item) return null
  return {
    title: `${item.description || item.brand}${item.size ? ` · ${item.size}` : ''}`,
    subtitle: [item.supplier, item.brand, item.order].filter(Boolean).join(' · '),
    unitCost: item.unitCost,
    shipping: item.shippingPerUnit,
    price: item.price,
    markup: item.markup,
    stock: item.stock,
    pieces: item.pieces,
    source: item.appPrice ? 'app' : 'excel',
    excelPrice: item.appPrice?.excelPrice ?? null,
    excelMarkup: item.appPrice?.excelMarkup ?? null,
  }
})

/** Save (or with `clear`, remove) the app's price for the open line, then update that row. */
async function savePrice(body: { price?: number; markup?: number; clear?: boolean }) {
  const item = simulated.value
  if (!item) return
  priceSaving.value = true
  priceError.value = null
  try {
    const { data: session } = await client.auth.getSession()
    const token = session.session?.access_token
    if (!token) throw new Error(es.value ? 'Sesión expirada' : 'Session expired')
    await $fetch('/api/admin/inventory-price', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: { key: item.key, ...body, markup: body.markup == null ? null : body.markup / 100 },
    })
    if (body.clear) {
      if (item.appPrice) {
        item.price = item.appPrice.excelPrice
        item.markup = item.appPrice.excelMarkup
      }
      item.appPrice = null
    } else {
      item.appPrice = item.appPrice ?? { at: '', excelPrice: item.price, excelMarkup: item.markup }
      item.appPrice.at = new Date().toISOString()
      item.price = body.price ?? item.price
      item.markup = body.markup == null ? null : body.markup / 100
    }
    simulated.value = null
  } catch (e: any) {
    priceError.value = e?.data?.message || e?.message || (es.value ? 'No se pudo guardar el precio' : 'Could not save the price')
  } finally {
    priceSaving.value = false
  }
}
/** Same grouped "proveedor → tipo" filter as Catálogo. */
const supplierTypeFilter = ref('')
const supplierGroups = computed(() => supplierTypeGroups(products.value))

type TableKey = 'firstSeenAt' | 'supplier' | 'order' | 'sku' | 'brand' | 'type' | 'description' | 'size' | 'pieces' | 'unitCost'
  | 'stock' | 'sold' | 'markup' | 'price' | 'potentialProfit' | 'profit'
  | 'promoPieces' | 'promoCost' | 'promoRevenue' | 'partnerPieces' | 'realProfit' | 'comments' | 'notes'
const tableSort = ref<TableKey | null>(null)
const tableDir = ref<1 | -1>(1)

/** Same columns as Catálogo, with the sale price before cost and the sheet's sales figures before Comentarios/Notas. */
const TABLE_COLUMNS = computed((): Array<{ id: TableKey; label: string; numeric?: boolean; promo?: boolean }> => [
  { id: 'firstSeenAt', label: es.value ? 'Agregado' : 'Added' },
  { id: 'supplier', label: es.value ? 'Proveedor' : 'Supplier' },
  { id: 'order', label: es.value ? 'Pedido' : 'Order' },
  { id: 'sku', label: 'ID' },
  { id: 'brand', label: es.value ? 'Marca' : 'Brand' },
  { id: 'type', label: es.value ? 'Tipo' : 'Type' },
  { id: 'description', label: es.value ? 'Descripción' : 'Description' },
  { id: 'size', label: es.value ? 'Talla' : 'Size' },
  { id: 'pieces', label: es.value ? 'Piezas' : 'Pieces', numeric: true },
  { id: 'price', label: es.value ? 'Total venta' : 'Sale price', numeric: true },
  { id: 'markup', label: es.value ? 'Ganancia %' : 'Markup %', numeric: true },
  { id: 'unitCost', label: es.value ? 'Mayoreo' : 'Wholesale', numeric: true },
  { id: 'stock', label: 'Stock', numeric: true },
  { id: 'sold', label: es.value ? 'Vendidos' : 'Sold', numeric: true },
  { id: 'potentialProfit', label: es.value ? 'Ganancia' : 'Profit', numeric: true },
  { id: 'profit', label: es.value ? 'Ganancia neto' : 'Net profit', numeric: true },
  { id: 'promoPieces', label: 'Promos', numeric: true, promo: true },
  { id: 'promoCost', label: es.value ? 'Total promo' : 'Promo cost', numeric: true, promo: true },
  { id: 'promoRevenue', label: es.value ? 'Venta promo' : 'Promo value', numeric: true, promo: true },
  { id: 'partnerPieces', label: es.value ? 'Descuento socio' : 'Partner pcs', numeric: true, promo: true },
  { id: 'realProfit', label: es.value ? 'Ganancia real' : 'Real profit', numeric: true, promo: true },
  { id: 'comments', label: es.value ? 'Comentarios' : 'Comments' },
  { id: 'notes', label: es.value ? 'Nota especial' : 'Special note' },
])

/** Promo and partner columns: off by default, remembered per browser. */
const showPromos = ref(false)
onMounted(() => {
  showPromos.value = localStorage.getItem('niik-inventory-promos') === '1'
})
watch(showPromos, (value) => {
  localStorage.setItem('niik-inventory-promos', value ? '1' : '0')
  // A hidden column must not keep filtering the table.
  if (!value) for (const column of TABLE_COLUMNS.value) if (column.promo) delete columnFilters[column.id]
})
/** Columns hidden with the Columnas menu; remembered per browser. */
const hiddenColumns = ref<TableKey[]>([])
const columnsOpen = ref(false)
onMounted(() => {
  try {
    hiddenColumns.value = JSON.parse(localStorage.getItem('niik-inventory-hidden-columns') || '[]')
  } catch {
    hiddenColumns.value = []
  }
})
function toggleColumn(key: TableKey) {
  hiddenColumns.value = hiddenColumns.value.includes(key)
    ? hiddenColumns.value.filter(k => k !== key)
    : [...hiddenColumns.value, key]
  localStorage.setItem('niik-inventory-hidden-columns', JSON.stringify(hiddenColumns.value))
  // A hidden column must not keep filtering the table.
  if (hiddenColumns.value.includes(key)) delete columnFilters[key]
}
function showAllColumns() {
  hiddenColumns.value = []
  localStorage.setItem('niik-inventory-hidden-columns', '[]')
}
const VISIBLE_COLUMNS = computed(() =>
  TABLE_COLUMNS.value.filter(column => (!column.promo || showPromos.value) && !hiddenColumns.value.includes(column.id)),
)


/** One box per column under the header. Text: contains. Numbers: also ">5", "<=100", "=0". */
const columnFilters = reactive<Partial<Record<TableKey, string>>>({})
const activeColumnFilters = computed(() =>
  (Object.entries(columnFilters) as Array<[TableKey, string]>).filter(([, value]) => value?.trim()),
)

/** What a cell shows, as text, for matching and suggestions. */
function cellText(item: InventoryItem, key: TableKey): string {
  if (key === 'firstSeenAt') return addedLabel(item)
  const value = rowValue(item, key)
  return value == null ? '' : String(value)
}

function matchesColumn(item: InventoryItem, key: TableKey, query: string): boolean {
  if (!TABLE_COLUMNS.value.find(column => column.id === key)?.numeric) return matchesColumnQuery(query, cellText(item, key))
  let value = rowValue(item, key) as number | null
  if (value != null && key === 'markup') value = Math.round(value * 100)
  return matchesColumnQuery(query, cellText(item, key), value)
}

/** Suggestions for the text columns (distinct values, most common first). */
const SUGGEST: TableKey[] = ['supplier', 'order', 'brand', 'type', 'size']
const suggestions = computed(() => {
  const out: Partial<Record<TableKey, string[]>> = {}
  for (const key of SUGGEST) {
    const counts = new Map<string, number>()
    for (const item of items.value) {
      const value = cellText(item, key)
      if (value) counts.set(value, (counts.get(value) || 0) + 1)
    }
    out[key] = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'es')).map(([value]) => value).slice(0, 200)
  }
  return out
})

function rowValue(item: InventoryItem, key: TableKey): string | number | null {
  if (key === 'profit' || key === 'potentialProfit' || key === 'realProfit') return item.isShipping ? null : itemFigures(item)[key]
  if ((key === 'promoPieces' || key === 'partnerPieces') && !item[key]) return null
  if (item.isShipping && ['pieces', 'unitCost', 'stock', 'sold', 'markup', 'price'].includes(key)) {
    // Shipping lines: only the amount paid, shown under Mayoreo.
    return key === 'unitCost' ? item.invested : null
  }
  return (item[key] as string | number | null | undefined) ?? null
}

/** What a cell shows. */
function display(item: InventoryItem, key: TableKey): string {
  const value = rowValue(item, key)
  if (key === 'firstSeenAt') return addedLabel(item)
  if (value == null || value === '') return ['comments', 'notes'].includes(key) ? '' : '—'
  if (key === 'unitCost') return money(value as number, 2)
  if (['price', 'potentialProfit', 'profit', 'realProfit', 'promoCost', 'promoRevenue'].includes(key)) return money(value as number)
  if (key === 'markup') return percent(value as number)
  if (typeof value === 'number') return count(value)
  return String(value)
}

function cellClass(item: InventoryItem, key: TableKey) {
  const value = rowValue(item, key)
  switch (key) {
    case 'firstSeenAt': return ['text-xs whitespace-nowrap', item.baseline ? 'text-gray-600' : 'text-gray-300']
    case 'order':
    case 'sku': return 'font-mono text-xs text-gray-400 whitespace-nowrap'
    case 'description': return ['min-w-[12rem]', item.isShipping ? '' : 'text-white']
    case 'type': return 'text-gray-400 whitespace-nowrap'
    case 'supplier':
    case 'brand': return 'text-gray-300 min-w-[6rem]'
    case 'comments':
    case 'notes': return 'text-xs text-gray-500 min-w-[8rem]'
    case 'unitCost': return 'text-right font-mono whitespace-nowrap text-amber-200'
    case 'price': return 'text-right font-mono whitespace-nowrap text-gold-400'
    case 'stock': return ['text-right font-mono', (value as number) > 0 ? 'text-white font-bold' : 'text-gray-600']
    case 'promoPieces':
    case 'promoCost':
    case 'promoRevenue':
    case 'partnerPieces': return 'text-right font-mono whitespace-nowrap text-violet-300 bg-violet-500/5'
    case 'realProfit': return ['text-right font-mono whitespace-nowrap font-bold bg-violet-500/5', (value as number ?? 0) >= 0 ? 'text-emerald-300' : 'text-red-300']
    case 'potentialProfit':
    case 'profit': return ['text-right font-mono whitespace-nowrap', (value as number ?? 0) >= 0 ? 'text-emerald-300' : 'text-red-300']
    case 'pieces':
    case 'sold':
    case 'markup': return 'text-right font-mono text-gray-300'
    default: return 'text-gray-300 whitespace-nowrap'
  }
}

const tableRows = computed(() => {
  const words = catalogKey(search.value).split(/\s+/).filter(Boolean)
  const rows = items.value.filter((item) => {
    if (item.isShipping && !showShipping.value) return false
    for (const [key, value] of activeColumnFilters.value) {
      if (!matchesColumn(item, key, value)) return false
    }
    if (!matchesSupplierTypeFilter(supplierTypeFilter.value, item)) return false
    if (stockFilter.value === 'in' && item.stock <= 0) return false
    if (stockFilter.value === 'out' && item.stock > 0) return false
    if (!words.length) return true
    const haystack = catalogKey([item.supplier, item.order, item.sku, item.brand, item.type, item.description, item.size, item.comments, item.notes].join(' '))
    return words.every(word => haystack.includes(word))
  })
  const key = tableSort.value
  if (!key) return rows
  return [...rows].sort((a, b) => {
    const x = rowValue(a, key)
    const y = rowValue(b, key)
    if (x == null || x === '') return y == null || y === '' ? 0 : 1
    if (y == null || y === '') return -1
    const order = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'es', { numeric: true })
    return order * tableDir.value
  })
})

const tableTotals = computed(() => inventoryTotals(tableRows.value))

function sortTable(key: TableKey) {
  if (tableSort.value !== key) {
    tableSort.value = key
    tableDir.value = 1
  } else if (tableDir.value === 1) {
    tableDir.value = -1
  } else {
    tableSort.value = null
  }
}

function clearFilters() {
  search.value = ''
  stockFilter.value = ''
  supplierTypeFilter.value = ''
  for (const key of Object.keys(columnFilters) as TableKey[]) delete columnFilters[key]
}

function addedLabel(item: InventoryItem) {
  if (!item.firstSeenAt) return '—'
  const short = new Date(item.firstSeenAt).toLocaleDateString(locale.value, { day: 'numeric', month: 'short', year: '2-digit' })
  return item.baseline ? (es.value ? `antes ${short}` : `before ${short}`) : short
}

// ---------------------------------------------------------------- sync
const syncMessage = ref<{ text: string; changed: boolean } | null>(null)

/** "9 agregados · 2 vendidos" from what the last sync logged. */
function describeSync(result: NonNullable<InventoryResponse['synced']>): { text: string; changed: boolean } {
  const time = date(result.at, true)
  if (result.firstSync) {
    return {
      changed: true,
      text: es.value
        ? `Sincronizado ${time}: primera lectura, desde aquí se registran los cambios.`
        : `Synced ${time}: first read, changes are tracked from here on.`,
    }
  }
  const LABELS: Record<string, [string, string, string, string]> = {
    added: ['agregado', 'agregados', 'added', 'added'],
    removed: ['eliminado', 'eliminados', 'removed', 'removed'],
    sold: ['venta', 'ventas', 'sale', 'sales'],
    restock: ['reabasto', 'reabastos', 'restock', 'restocks'],
    adjust: ['ajuste', 'ajustes', 'adjustment', 'adjustments'],
    price: ['cambio de precio', 'cambios de precio', 'price change', 'price changes'],
  }
  const parts = Object.entries(result.counts)
    .filter(([, n]) => n)
    .map(([kind, n]) => {
      const [one, many, oneEn, manyEn] = LABELS[kind] || [kind, kind, kind, kind]
      return `${n} ${es.value ? (n === 1 ? one : many) : (n === 1 ? oneEn : manyEn)}`
    })
  if (!parts.length) {
    return { changed: false, text: es.value ? `Sincronizado ${time}: sin cambios en el Excel.` : `Synced ${time}: no changes in the sheet.` }
  }
  return { changed: true, text: `${es.value ? 'Sincronizado' : 'Synced'} ${time}: ${parts.join(' · ')}.` }
}

async function syncNow() {
  syncMessage.value = null
  await load(true)
  if (errorMessage.value) return
  syncMessage.value = data.value?.synced
    ? describeSync(data.value.synced)
    : { changed: false, text: es.value ? 'Excel leído de nuevo. Los cambios no se registran hasta correr la migración de Supabase.' : 'Sheet re-read. Changes are not logged until the Supabase migration runs.' }
}

// ---------------------------------------------------------------- load
async function load(refresh = false) {
  loading.value = true
  errorMessage.value = null
  try {
    const { data: session } = await client.auth.getSession()
    const token = session.session?.access_token
    if (!token) throw new Error(es.value ? 'Sesión expirada' : 'Session expired')
    data.value = await $fetch<InventoryResponse>('/api/admin/inventory', {
      headers: { Authorization: `Bearer ${token}` },
      query: refresh ? { refresh: '1' } : undefined,
    })
  } catch (e: any) {
    errorMessage.value = e?.data?.message || e?.message || (es.value ? 'No se pudo cargar el inventario' : 'Could not load the inventory')
  } finally {
    loading.value = false
  }
}

onMounted(async () => {
  if (!user.value) {
    await router.push('/auth/login?redirect=/member/admin/skate-inventory')
    return
  }
  const { data: profile } = await client.from('profiles').select('role').eq('id', user.value.id).single()
  if ((profile as { role?: string } | null)?.role !== 'admin') {
    await router.push('/member/staff/dashboard')
    return
  }
  ready.value = true
  await load()
})
</script>

<template>
  <div v-if="ready" class="min-h-screen bg-black pb-16">
    <MemberStaffPageHeader
      :title="es ? 'Inventario' : 'Inventory'"
      :subtitle="es ? 'Historial de compras de todos los proveedores' : 'Purchase history from every supplier'"
    >
      <template #actions>
        <button
          type="button"
          class="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-gray-700 text-sm font-bold text-white hover:border-gold-400 disabled:opacity-60"
          :disabled="!data"
          @click="orderToShopOpen = true"
        >
          <svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" d="M3 9l1.5-5h15L21 9M3 9h18M3 9v11h18V9M9 13h6" />
          </svg>
          {{ es ? 'Pasar pedido a tienda' : 'Move order to shop' }}
        </button>
        <button
          type="button"
          class="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gold-400 text-sm font-bold text-black hover:bg-gold-300 disabled:opacity-60"
          :disabled="loading"
          :title="es ? 'Descarga el Excel de Google Drive y registra lo que cambió' : 'Downloads the Google Drive sheet and logs what changed'"
          @click="syncNow"
        >
          <svg class="h-4 w-4" :class="loading ? 'animate-spin' : ''" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h5M20 20v-5h-5M5.6 15a7 7 0 0 0 12.2 2.4M18.4 9A7 7 0 0 0 6.2 6.6" />
          </svg>
          {{ loading ? (es ? 'Sincronizando…' : 'Syncing…') : (es ? 'Sincronizar con Drive' : 'Sync with Drive') }}
        </button>
      </template>
      <div class="flex gap-2">
        <button
          v-for="tab in [{ id: 'summary', es: 'Resumen', en: 'Summary' }, { id: 'table', es: 'Tabla', en: 'Table' }, { id: 'reports', es: 'Reportes', en: 'Reports' }]"
          :key="tab.id"
          type="button"
          class="px-3.5 py-1.5 rounded-full text-xs font-bold uppercase tracking-wide border transition-colors"
          :class="view === tab.id ? 'bg-gold-400 text-black border-gold-400' : 'border-gray-700 text-gray-300 hover:text-white'"
          @click="view = tab.id as 'summary' | 'table' | 'reports'"
        >
          {{ es ? tab.es : tab.en }}
        </button>
      </div>
    </MemberStaffPageHeader>

    <div class="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
      <p v-if="errorMessage" class="text-sm text-red-400">{{ errorMessage }}</p>

      <div
        v-if="syncMessage"
        role="status"
        class="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-sm"
        :class="syncMessage.changed ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200' : 'border-gray-800 bg-gray-950 text-gray-400'"
      >
        <span>{{ syncMessage.text }}</span>
        <button type="button" class="text-xs font-semibold opacity-70 hover:opacity-100" @click="syncMessage = null">
          {{ es ? 'Cerrar' : 'Dismiss' }}
        </button>
      </div>
      <p v-else-if="data?.synced" class="text-xs text-gray-600">
        {{ es ? 'Última sincronización con Drive' : 'Last synced with Drive' }}: {{ date(data.synced.at, true) }}
      </p>

      <div
        v-if="data && !data.tracking"
        class="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200"
      >
        {{ es
          ? 'El registro de fechas y movimientos está apagado: corre supabase/migrations/add_inventory_tracking.sql en el SQL Editor de Supabase.'
          : 'Dates and movements are off: run supabase/migrations/add_inventory_tracking.sql in the Supabase SQL Editor.' }}
      </div>

      <AdminInventoryReports v-if="view === 'reports'" />

      <div v-else-if="loading && !data" class="flex justify-center py-16">
        <div class="w-8 h-8 border-2 border-gold-400 border-t-transparent rounded-full animate-spin" />
      </div>

      <template v-else-if="data && view === 'summary'">
        <div class="grid grid-cols-2 lg:grid-cols-3 gap-3">
          <div v-for="kpi in kpis" :key="kpi.label" class="rounded-2xl border border-gray-800 bg-gray-950 px-4 py-3.5">
            <p class="text-[11px] font-bold uppercase tracking-wide text-gray-500">{{ kpi.label }}</p>
            <p class="mt-1 text-xl sm:text-2xl font-black text-white">{{ kpi.value }}</p>
            <p class="mt-0.5 text-xs text-gray-500">{{ kpi.hint }}</p>
          </div>
        </div>

        <section class="space-y-2">
          <h2 class="text-sm font-black uppercase tracking-wide text-gold-400">{{ es ? 'Por proveedor' : 'By supplier' }}</h2>
          <div class="overflow-x-auto rounded-2xl border border-gray-800">
            <table class="w-full text-sm">
              <thead class="bg-gray-950">
                <tr>
                  <th
                    v-for="(column, i) in SUPPLIER_COLUMNS"
                    :key="column.id"
                    class="px-3 py-2.5 border-b border-gray-800 whitespace-nowrap"
                    :class="i === 0 ? 'text-left' : 'text-right'"
                  >
                    <button type="button" class="text-[11px] font-bold uppercase tracking-wide text-gray-400 hover:text-white" @click="sortSuppliers(column.id)">
                      {{ column.label }}
                      <span v-if="supplierSort === column.id" aria-hidden="true">{{ supplierDir === 1 ? '↑' : '↓' }}</span>
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="row in supplierRows"
                  :key="row.supplier"
                  class="border-b border-gray-900 last:border-0 hover:bg-gray-900/60 cursor-pointer"
                  @click="clearFilters(); supplierTypeFilter = catalogKey(row.supplier); view = 'table'"
                >
                  <td class="px-3 py-2 text-white whitespace-nowrap">
                    {{ row.supplier }}
                    <span class="text-xs text-gray-600">· {{ row.orders }} {{ es ? (row.orders === 1 ? 'pedido' : 'pedidos') : (row.orders === 1 ? 'order' : 'orders') }}</span>
                  </td>
                  <td class="px-3 py-2 text-right font-mono text-amber-200 whitespace-nowrap">{{ money(row.invested) }}</td>
                  <td class="px-3 py-2 text-right font-mono text-gray-300">{{ count(row.piecesBought) }}</td>
                  <td class="px-3 py-2 text-right font-mono text-gray-300">{{ count(row.piecesSold) }}</td>
                  <td class="px-3 py-2 text-right font-mono" :class="row.piecesInStock ? 'text-white' : 'text-gray-600'">{{ count(row.piecesInStock) }}</td>
                  <td class="px-3 py-2 text-right font-mono text-gray-300 whitespace-nowrap">{{ money(row.stockCost) }}</td>
                  <td class="px-3 py-2 text-right font-mono text-gray-300 whitespace-nowrap">{{ money(row.revenue) }}</td>
                  <td class="px-3 py-2 text-right font-mono whitespace-nowrap" :class="row.profit >= 0 ? 'text-emerald-300' : 'text-red-300'">{{ money(row.profit) }}</td>
                  <td class="px-3 py-2 text-right font-mono text-gray-400">{{ percent(row.margin) }}</td>
                  <td class="px-3 py-2 text-right font-mono text-gray-400">{{ percent(row.sellThrough) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="text-xs text-gray-600">
            {{ es
              ? 'Ganancia real = vendidas × (precio − costo − envío por pieza), menos las piezas en promo y la ganancia de las piezas de socios. Margen = ganancia real ÷ ventas. Toca un proveedor para ver sus productos.'
              : 'Real profit = sold × (price − cost − shipping per piece), minus promo pieces and the profit on partner pieces. Margin = real profit ÷ sales. Tap a supplier to see its products.' }}
          </p>
        </section>

        <div class="grid lg:grid-cols-2 gap-6">
          <section class="space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h2 class="text-sm font-black uppercase tracking-wide text-gold-400">{{ es ? 'Últimos movimientos' : 'Latest movements' }}</h2>
              <select v-model="movementKind" class="px-2.5 py-1.5 rounded-lg bg-gray-900 border border-gray-700 text-xs text-white">
                <option value="">{{ es ? 'Todos' : 'All' }}</option>
                <option v-for="(style, kind) in MOVEMENT_STYLE" :key="kind" :value="kind">{{ es ? style.es : style.en }}</option>
              </select>
            </div>
            <p v-if="!data.tracking" class="text-sm text-gray-500 py-8 text-center border border-dashed border-gray-800 rounded-2xl">
              {{ es ? 'Aparecerán aquí cuando el registro esté activo.' : 'They show here once tracking is on.' }}
            </p>
            <p v-else-if="!movements.length" class="text-sm text-gray-500 py-8 px-4 text-center border border-dashed border-gray-800 rounded-2xl">
              {{ es
                ? `Sin cambios desde el ${date(data.trackingSince, true)}. Cuando agregues, vendas o borres productos en el Excel, aparecerán aquí.`
                : `No changes since ${date(data.trackingSince, true)}. Products you add, sell or delete in the sheet will show here.` }}
            </p>
            <ul v-else class="rounded-2xl border border-gray-800 divide-y divide-gray-900 max-h-[32rem] overflow-y-auto">
              <li v-for="movement in movements" :key="movement.id" class="flex items-start gap-3 px-3 py-2.5">
                <span class="mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide" :class="MOVEMENT_STYLE[movement.kind]?.cls">
                  {{ es ? MOVEMENT_STYLE[movement.kind]?.es : MOVEMENT_STYLE[movement.kind]?.en }}
                </span>
                <div class="min-w-0 flex-1">
                  <p class="text-sm text-white truncate">
                    {{ movement.description || '—' }}<span v-if="movement.size" class="text-gray-500"> · {{ movement.size }}</span>
                  </p>
                  <p class="text-xs text-gray-500 truncate">
                    {{ movement.supplier }}
                    <span v-if="movementQty(movement)"> · {{ movementQty(movement) }}</span>
                    <span v-if="movement.detail"> · {{ movement.detail }}</span>
                  </p>
                </div>
                <span class="shrink-0 text-[11px] text-gray-500 whitespace-nowrap">{{ date(movement.at, true) }}</span>
              </li>
            </ul>
          </section>

          <section class="space-y-2">
            <h2 class="text-sm font-black uppercase tracking-wide text-gold-400">{{ es ? 'Agregados recientemente' : 'Recently added' }}</h2>
            <p v-if="!recentlyAdded.length" class="text-sm text-gray-500 py-8 px-4 text-center border border-dashed border-gray-800 rounded-2xl">
              {{ data.tracking
                ? (es
                  ? `Todo lo que ya estaba en el Excel quedó registrado el ${date(data.trackingSince)}. Lo que agregues de aquí en adelante tendrá su fecha exacta.`
                  : `Everything already in the sheet was logged on ${date(data.trackingSince)}. Anything added from now on gets its exact date.`)
                : (es ? 'Aparecerán aquí cuando el registro esté activo.' : 'They show here once tracking is on.') }}
            </p>
            <ul v-else class="rounded-2xl border border-gray-800 divide-y divide-gray-900">
              <li v-for="item in recentlyAdded" :key="item.key" class="flex items-center gap-3 px-3 py-2.5">
                <div class="min-w-0 flex-1">
                  <p class="text-sm text-white truncate">{{ item.description || item.brand }}<span v-if="item.size" class="text-gray-500"> · {{ item.size }}</span></p>
                  <p class="text-xs text-gray-500 truncate">{{ item.supplier }} · {{ item.order }} · {{ count(item.pieces) }} {{ es ? 'pzas' : 'pcs' }}</p>
                </div>
                <span class="shrink-0 text-[11px] text-gray-500 whitespace-nowrap">{{ date(item.firstSeenAt, true) }}</span>
              </li>
            </ul>
          </section>
        </div>
      </template>

      <template v-else-if="data && view === 'table'">
        <div class="flex flex-wrap items-center gap-2">
          <input
            v-model="search"
            type="search"
            :placeholder="es ? 'Buscar producto, pedido, ID, talla…' : 'Search product, order, ID, size…'"
            class="flex-1 min-w-[14rem] px-3 py-2 rounded-xl bg-gray-900 border border-gray-700 text-sm text-white placeholder-gray-500"
          />
          <select v-model="supplierTypeFilter" class="px-3 py-2 rounded-xl bg-gray-900 border border-gray-700 text-sm text-white max-w-[16rem]">
            <option value="">{{ es ? 'Todos los proveedores' : 'All suppliers' }}</option>
            <optgroup v-for="group in supplierGroups" :key="group.key" :label="group.label">
              <option :value="group.key">{{ es ? 'Todo' : 'All' }} {{ group.label }} ({{ group.count }})</option>
              <option v-for="t in group.types" :key="t.key" :value="`${group.key}|${t.key}`">
                {{ t.label }} ({{ t.count }})
              </option>
            </optgroup>
          </select>
          <select v-model="stockFilter" class="px-3 py-2 rounded-xl bg-gray-900 border border-gray-700 text-sm text-white">
            <option value="">{{ es ? 'Con y sin stock' : 'Any stock' }}</option>
            <option value="in">{{ es ? 'Con stock' : 'In stock' }}</option>
            <option value="out">{{ es ? 'Agotados' : 'Sold out' }}</option>
          </select>
          <button
            type="button"
            class="px-3 py-2 rounded-xl border text-xs font-bold uppercase tracking-wide transition-colors"
            :class="showPromos ? 'border-violet-400 bg-violet-500/15 text-violet-200' : 'border-gray-700 text-gray-400 hover:text-white'"
            :aria-pressed="showPromos"
            @click="showPromos = !showPromos"
          >
            {{ es ? 'Promos y socios' : 'Promos & partners' }}
          </button>
          <div class="relative">
            <button
              type="button"
              class="px-3 py-2 rounded-xl border text-xs font-bold uppercase tracking-wide transition-colors"
              :class="hiddenColumns.length ? 'border-gold-400 text-gold-400' : 'border-gray-700 text-gray-400 hover:text-white'"
              :aria-expanded="columnsOpen"
              @click="columnsOpen = !columnsOpen"
            >
              {{ es ? 'Columnas' : 'Columns' }}<span v-if="hiddenColumns.length"> ({{ es ? 'ocultas' : 'hidden' }} {{ hiddenColumns.length }})</span>
            </button>
            <div
              v-if="columnsOpen"
              class="absolute right-0 z-20 mt-2 w-60 rounded-xl border border-gray-700 bg-gray-950 p-2 shadow-2xl"
            >
              <label
                v-for="column in TABLE_COLUMNS.filter(c => !c.promo || showPromos)"
                :key="column.id"
                class="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-gray-200 hover:bg-gray-900"
              >
                <input
                  type="checkbox"
                  class="rounded border-gray-600 bg-gray-900"
                  :checked="!hiddenColumns.includes(column.id)"
                  @change="toggleColumn(column.id)"
                />
                {{ column.label }}
              </label>
              <div class="mt-1 flex justify-between border-t border-gray-800 px-2 pt-2">
                <button type="button" class="text-xs font-semibold text-gray-400 hover:text-white" @click="showAllColumns">
                  {{ es ? 'Mostrar todas' : 'Show all' }}
                </button>
                <button type="button" class="text-xs font-semibold text-gray-400 hover:text-white" @click="columnsOpen = false">
                  {{ es ? 'Listo' : 'Done' }}
                </button>
              </div>
            </div>
          </div>
          <label class="flex items-center gap-1.5 text-xs text-gray-400">
            <input v-model="showShipping" type="checkbox" class="rounded border-gray-600 bg-gray-900" />
            {{ es ? 'Mostrar envíos' : 'Show shipping' }}
          </label>
          <button
            v-if="search || stockFilter || supplierTypeFilter || activeColumnFilters.length"
            type="button"
            class="px-3 py-2 rounded-xl text-sm font-semibold text-gray-400 hover:text-white"
            @click="clearFilters"
          >
            {{ es ? 'Limpiar' : 'Clear' }}
          </button>
        </div>

        <p class="text-xs text-gray-500">
          {{ tableRows.length }} {{ es ? 'líneas' : 'lines' }} ·
          {{ count(tableTotals.piecesInStock) }} {{ es ? 'piezas en stock' : 'pieces in stock' }} ·
          {{ es ? 'inversión' : 'invested' }} {{ money(tableTotals.invested) }} ·
          {{ es ? 'ganancia neto' : 'net profit' }} {{ money(tableTotals.profit) }} ·
          {{ es ? 'ganancia real' : 'real profit' }} {{ money(tableTotals.realProfit) }}
          <span v-if="data.sheets.length"> · {{ data.sheets.length }} {{ es ? 'pestañas' : 'tabs' }}</span>
        </p>

        <datalist v-for="key in SUGGEST" :id="`inventory-suggest-${key}`" :key="key">
          <option v-for="value in suggestions[key]" :key="value" :value="value" />
        </datalist>

        <div class="overflow-x-auto rounded-2xl border border-gray-800">
          <table class="w-full text-[13px] leading-snug">
            <thead class="bg-gray-950 text-left">
              <tr>
                <th
                  v-for="column in VISIBLE_COLUMNS"
                  :key="column.id"
                  class="px-2 py-2 border-b border-gray-800 whitespace-nowrap"
                  :class="column.numeric ? 'text-right' : ''"
                  :aria-sort="tableSort === column.id ? (tableDir === 1 ? 'ascending' : 'descending') : undefined"
                >
                  <button type="button" class="text-[11px] font-bold uppercase tracking-wide text-gray-400 hover:text-white" @click="sortTable(column.id)">
                    {{ column.label }}
                    <span v-if="tableSort === column.id" aria-hidden="true">{{ tableDir === 1 ? '↑' : '↓' }}</span>
                  </button>
                </th>
              </tr>
              <tr>
                <th v-for="column in VISIBLE_COLUMNS" :key="`filter-${column.id}`" class="px-1 pb-2 border-b border-gray-800 font-normal">
                  <input
                    v-model="columnFilters[column.id]"
                    type="search"
                    :list="SUGGEST.includes(column.id) ? `inventory-suggest-${column.id}` : undefined"
                    :placeholder="column.numeric ? (column.id === 'markup' ? '>40' : '>0') : (es ? 'Filtrar' : 'Filter')"
                    :aria-label="`${es ? 'Filtrar' : 'Filter'} ${column.label}`"
                    class="w-full min-w-[3.5rem] px-1.5 py-1 rounded-lg bg-gray-900 border text-xs text-white placeholder-gray-600"
                    :class="[column.numeric ? 'text-right' : '', columnFilters[column.id]?.trim() ? 'border-gold-400' : 'border-gray-800']"
                  />
                </th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="item in tableRows"
                :key="item.key"
                class="border-b border-gray-900 last:border-0 hover:bg-gray-900/60"
                :class="item.isShipping ? 'text-gray-500' : ''"
              >
                <td v-for="column in VISIBLE_COLUMNS" :key="column.id" class="px-2 py-1.5" :class="cellClass(item, column.id)">
                  <button
                    v-if="column.id === 'markup' && !item.isShipping"
                    type="button"
                    class="rounded-md px-1.5 py-0.5 underline decoration-dotted underline-offset-4 hover:bg-gold-400/15 hover:text-gold-400"
                    :title="es ? 'Simular otro % de ganancia' : 'Try another markup'"
                    @click="simulated = item"
                  >
                    {{ display(item, column.id) }}
                  </button>
                  <template v-else>
                    <span
                      v-if="column.id === 'price' && item.appPrice"
                      class="mr-1 rounded bg-gold-400/15 px-1 py-px align-middle font-sans text-[10px] font-bold uppercase text-gold-400"
                      :title="es
                        ? `Precio puesto en la app. En el Excel: ${money(item.appPrice.excelPrice)}`
                        : `Price set in the app. In the sheet: ${money(item.appPrice.excelPrice)}`"
                    >app</span>{{ display(item, column.id) }}
                  </template>
                </td>
              </tr>
              <tr v-if="!tableRows.length">
                <td :colspan="VISIBLE_COLUMNS.length" class="px-3 py-10 text-center text-sm text-gray-500">
                  {{ es ? 'Ninguna línea coincide con los filtros.' : 'No lines match the filters.' }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </div>
    <AdminOrderToShop v-model:open="orderToShopOpen" :items="items" />
    <AdminMarkupSimulator
      :target="simulatedTarget"
      :saving="priceSaving"
      :error="priceError"
      @close="simulated = null"
      @apply="savePrice({ price: $event.price, markup: $event.markup })"
      @revert="savePrice({ clear: true })"
    />
  </div>
</template>
