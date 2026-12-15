<script setup lang="ts">
import {
  composeProductDescription,
  extractUserAppendFromStoredDescription,
} from '~/utils/productDescriptionTemplate'
import { nextNumericProductId, normalizeNumericProductId } from '~/utils/productId'
import { SHOP_GROUPS, shopCategoryLabel, type ShopGroupId } from '~/utils/shopCatalog'
import AdminCategoryManager from '~/components/admin/CategoryManager.vue'
import AdminMarkupSimulator from '~/components/admin/MarkupSimulator.vue'
import type { MarkupTarget } from '~/utils/markupSimulator'

const props = defineProps<{
  products: any[]
  /** Admin "Proveedor" view: shows the secret supplier-cost columns after Precio. */
  supplierView?: boolean
}>()

/** `edit`: ID or name clicked — the page opens its full product dialog. */
const emit = defineEmits<{ refresh: []; edit: [product: any] }>()

const client = useSupabaseClient()
const { language } = useI18n()
const es = computed(() => language.value === 'es')

const { categories, load: loadCategories } = useProductCategories()
onMounted(() => loadCategories())

/** Filter value for products whose category was deleted. */
const NO_CATEGORY = '__none__'

function categoryName(id: string | null | undefined) {
  return shopCategoryLabel(id, es.value)
}

const COLUMNS = [
  { id: 'sku', es: 'ID', en: 'ID' },
  { id: 'name', es: 'Nombre', en: 'Name' },
  { id: 'images', es: 'Foto', en: 'Photo' },
  { id: 'brand', es: 'Marca', en: 'Brand' },
  { id: 'category', es: 'Categoría', en: 'Category' },
  { id: 'price', es: 'Precio', en: 'Price' },
  // Proveedor view only (admin): cost lives in product_costs, readable by admins only.
  { id: 'wholesale_cost', es: 'Costo mayoreo', en: 'Wholesale cost' },
  { id: 'markup', es: 'Ganancia %', en: 'Markup %' },
  { id: 'margin', es: '% Margen', en: '% Margin' },
  { id: 'stock_quantity', es: 'Stock', en: 'Stock' },
  { id: 'size', es: 'Medida', en: 'Size' },
  { id: 'proveedor', es: 'Proveedor', en: 'Supplier' },
  { id: 'description', es: 'Descripción', en: 'Description' },
  { id: 'comentarios', es: 'Notas', en: 'Notes' },
  { id: 'is_active', es: 'Visible', en: 'Visible' },
  { id: 'is_featured', es: 'Destacado', en: 'Featured' },
  { id: 'created_at', es: 'Subido', en: 'Added' },
] as const

/** Read-only columns: shown and sorted, never edited inline. */
const READ_ONLY = new Set<string>(['images', 'created_at', 'wholesale_cost', 'markup', 'margin'])

/** Shown only in the Proveedor view. */
const SUPPLIER_COLUMNS = new Set<string>(['wholesale_cost', 'markup', 'margin'])

// ---------- supplier costs (admin only; RLS on product_costs enforces it server-side) ----------
const costs = ref<Record<string, number | null>>({})
const costsState = ref<'idle' | 'loading' | 'ready' | 'missing' | 'denied'>('idle')

async function loadCosts() {
  costsState.value = 'loading'
  const { data, error: costError } = await client.from('product_costs').select('product_id, wholesale_cost')
  if (costError) {
    // 42P01 = table missing (migration not run); anything else = not allowed.
    costsState.value = costError.code === '42P01' || /does not exist|schema cache/i.test(costError.message) ? 'missing' : 'denied'
    return
  }
  const map: Record<string, number | null> = {}
  for (const row of data || []) map[row.product_id] = row.wholesale_cost == null ? null : Number(row.wholesale_cost)
  costs.value = map
  costsState.value = 'ready'
}

watch(() => props.supplierView, (on) => {
  if (on && costsState.value !== 'ready') void loadCosts()
}, { immediate: true })

function costOf(product: any): number | null {
  const value = costs.value[product.id]
  return value == null ? null : value
}

/** Markup over cost: (price − cost) / cost. */
function markupOf(product: any): number | null {
  const cost = costOf(product)
  const price = Number(product.price) || 0
  if (!cost || cost <= 0 || !price) return null
  return ((price - cost) / cost) * 100
}

/** Retail margin: share of the sale price that is profit, (price − cost) / price. */
function marginOf(product: any): number | null {
  const cost = costOf(product)
  const price = Number(product.price) || 0
  if (cost == null || !price) return null
  return ((price - cost) / price) * 100
}

function formatPercent(value: number | null) {
  return value == null ? '—' : `${value.toFixed(0)}%`
}

function percentClass(value: number | null) {
  if (value == null) return 'text-[#9ca3af]'
  if (value < 0) return 'text-[#b91c1c] font-bold'
  if (value < 25) return 'text-[#b45309] font-bold'
  return 'text-[#047857] font-bold'
}

async function saveCost(product: any, event: Event) {
  const rawValue = (event.target as HTMLInputElement).value.replace(/[^0-9.]/g, '')
  const next = rawValue === '' ? null : Number(rawValue)
  if (next != null && !Number.isFinite(next)) return
  if (next === costOf(product)) return
  const failure = await storeCost(product, next)
  if (failure) error.value = failure
}

/** Upsert one product's wholesale cost; returns an error message or null. */
async function storeCost(product: any, next: number | null): Promise<string | null> {
  savingId.value = product.id
  error.value = ''
  const { error: costError } = await client
    .from('product_costs')
    .upsert({ product_id: product.id, wholesale_cost: next, updated_at: new Date().toISOString() })
  savingId.value = ''
  if (costError) return costError.message
  costs.value = { ...costs.value, [product.id]: next }
  message.value = es.value ? 'Costo guardado' : 'Cost saved'
  return null
}

// ---------- Ganancia % popup (same one as Inventario) ----------
const simulated = ref<any | null>(null)
const simSaving = ref(false)
const simError = ref<string | null>(null)
watch(simulated, () => { simError.value = null })

const simulatedTarget = computed((): MarkupTarget | null => {
  const product = simulated.value
  if (!product) return null
  const price = Number(product.price) || null
  const cost = costOf(product)
  return {
    title: `${product.name || ''}${product.size ? ` · ${product.size}` : ''}`,
    subtitle: [product.sku ? `#${product.sku}` : '', product.brand, product.proveedor].filter(Boolean).join(' · '),
    unitCost: cost,
    price,
    markup: cost && price ? price / cost - 1 : null,
    stock: Number(product.stock_quantity) || 0,
    source: 'shop',
  }
})

async function applySimulatedPrice(price: number) {
  const product = simulated.value
  if (!product) return
  simSaving.value = true
  await savePatch(product, { price })
  simSaving.value = false
  if (error.value) simError.value = error.value
  else simulated.value = null
}

async function saveSimulatedCost(cost: number | null) {
  const product = simulated.value
  if (!product) return
  simSaving.value = true
  simError.value = await storeCost(product, cost)
  simSaving.value = false
}

type ColumnId = (typeof COLUMNS)[number]['id']

const visible = ref<Record<ColumnId, boolean>>({
  sku: true,
  name: true,
  images: true,
  brand: true,
  category: true,
  price: true,
  wholesale_cost: true,
  markup: true,
  margin: true,
  stock_quantity: true,
  size: true,
  proveedor: true,
  description: true,
  comentarios: false,
  is_active: true,
  is_featured: true,
  created_at: true,
})

/** DD/MM/YY HH:MM, 24-hour, local time. */
function formatDate(value: number | string | null | undefined) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${pad(date.getFullYear() % 100)} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * Uploaded photos are stored as products/<Date.now()>-<random>.<ext>, so the newest
 * file name gives the last upload time. Pasted external URLs have no time (uploadedAt null).
 */
function photoInfo(product: any) {
  const urls: string[] = (product.images || []).filter(
    (url: unknown) => typeof url === 'string' && /^https?:\/\//i.test(url.trim()),
  )
  let uploadedAt: number | null = null
  for (const url of urls) {
    const match = url.match(/\/(\d{13})-[^/]*$/)
    const time = match ? Number(match[1]) : NaN
    if (Number.isFinite(time) && (uploadedAt == null || time > uploadedAt)) uploadedAt = time
  }
  return { count: urls.length, first: urls[0] || null, uploadedAt }
}

const columnsOpen = ref(false)
const filtersOpen = ref(true)
const query = ref('')
const category = ref('all')
// A filtered subcategory that gets deleted would leave an empty table: fall back to "all".
watch(categories, (list) => {
  if (category.value !== 'all' && category.value !== NO_CATEGORY && !list.some(c => c.id === category.value)) {
    category.value = 'all'
  }
})
const brand = ref('all')
/** Proveedor filter: a normalized key, so "Tio Kong" and "Tío Kong" are one supplier. */
const supplier = ref('all')
const NO_SUPPLIER = '__none__'
const searchOpen = ref(false)
const searchInput = ref<HTMLInputElement | null>(null)

function supplierKey(value: unknown) {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/\s+/g, ' ')
}

async function toggleSearch() {
  if (searchOpen.value && !query.value) {
    searchOpen.value = false
    return
  }
  searchOpen.value = true
  await nextTick()
  searchInput.value?.focus()
}

function closeSearch() {
  query.value = ''
  searchOpen.value = false
}
const priceMin = ref('')
const priceMax = ref('')
const message = ref('')
const error = ref('')
const savingId = ref('')

const draft = ref<null | Record<string, string | boolean>>(null)

type SortDir = 'asc' | 'desc'
const sortKey = ref<ColumnId | null>(null)
const sortDir = ref<SortDir>('asc')

/** Click cycles: first direction → the other → original order. Checkbox columns start with the ticked rows. */
function toggleSort(id: ColumnId) {
  const firstDir: SortDir = id === 'is_active' || id === 'is_featured' ? 'desc' : 'asc'
  if (sortKey.value !== id) {
    sortKey.value = id
    sortDir.value = firstDir
  } else if (sortDir.value === firstDir) {
    sortDir.value = firstDir === 'asc' ? 'desc' : 'asc'
  } else {
    sortKey.value = null
  }
}

function sortValue(product: any, id: ColumnId): string | number {
  switch (id) {
    case 'sku': {
      const n = Number(product.sku)
      return Number.isFinite(n) ? n : String(product.sku || '')
    }
    case 'price':
    case 'stock_quantity':
      return Number(product[id]) || 0
    // Missing values sort below every real number.
    case 'wholesale_cost':
      return costOf(product) ?? -Infinity
    case 'markup':
      return markupOf(product) ?? -Infinity
    case 'margin':
      return marginOf(product) ?? -Infinity
    case 'is_active':
    case 'is_featured':
      return product[id] ? 1 : 0
    case 'images': {
      // No photo first, then photos of unknown date, then oldest → newest upload.
      const info = photoInfo(product)
      return info.count ? (info.uploadedAt ?? 1) : 0
    }
    case 'created_at':
      return new Date(product.created_at || 0).getTime() || 0
    case 'category':
      return categoryName(product.category).toLowerCase()
    case 'description':
      return notesOf(product).toLowerCase()
    default:
      return String(product[id] ?? '').toLowerCase()
  }
}

function compareValues(a: string | number, b: string | number) {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b), 'es', { numeric: true, sensitivity: 'base' })
}

/** Category manager dialog (main categories + subcategories). */
const showCategories = ref(false)

const categoryCounts = computed(() => {
  const counts: Record<string, number> = {}
  for (const product of props.products) {
    if (product.category) counts[product.category] = (counts[product.category] || 0) + 1
  }
  return counts
})

const uncategorizedCount = computed(() => props.products.filter(p => !p.category).length)

/** The panel lists categories under their shop section (main category). */
const categorySections = computed(() => {
  const sections: { id: ShopGroupId | null; label: string; items: typeof categories.value }[] = SHOP_GROUPS.map(g => ({
    id: g.id,
    label: es.value ? g.label.es : g.label.en,
    items: categories.value.filter(c => c.shop_group === g.id),
  }))
  const loose = categories.value.filter(c => !c.shop_group)
  if (loose.length) sections.push({ id: null, label: es.value ? 'Solo en "Todo"' : 'Only under "All"', items: loose })
  return sections
})

/** Row dropdown extras: create a category for this product, or open the manager. */
const NEW_CATEGORY = '__new__'
const MANAGE_CATEGORIES = '__manage__'
const assignTarget = ref<null | { id: string; name: string; category: string | null }>(null)
let assignProduct: any = null

function openCategoryManager(product: any = null) {
  assignProduct = product
  assignTarget.value = product ? { id: product.id, name: product.name, category: product.category || null } : null
  showCategories.value = true
}

function onRowCategoryChange(product: any, event: Event) {
  const select = event.target as HTMLSelectElement
  if (select.value === NEW_CATEGORY || select.value === MANAGE_CATEGORIES) {
    const creating = select.value === NEW_CATEGORY
    select.value = product.category || ''
    openCategoryManager(creating ? product : null)
    return
  }
  void savePatch(product, { category: select.value })
}

/** The manager created a subcategory from a row's "+ Nueva categoría…": assign it to that product. */
async function onCategoryCreated(id: string) {
  if (assignProduct) await savePatch(assignProduct, { category: id })
  assignProduct = null
  assignTarget.value = null
}

watch(showCategories, (isOpen) => {
  if (!isOpen) {
    assignProduct = null
    assignTarget.value = null
  }
})

if (import.meta.client) {
  try {
    // v2: new columns (Foto, Subido) and Proveedor on by default.
    const stored = JSON.parse(localStorage.getItem('niik-shop-table-columns-v2') || '')
    for (const column of COLUMNS) {
      if (typeof stored[column.id] === 'boolean') visible.value[column.id] = stored[column.id]
    }
  } catch {
    /* keep defaults */
  }
}

watch(visible, (value) => {
  if (import.meta.client) localStorage.setItem('niik-shop-table-columns-v2', JSON.stringify(value))
}, { deep: true })

const shownColumns = computed(() =>
  COLUMNS.filter(column => visible.value[column.id] && (props.supplierView || !SUPPLIER_COLUMNS.has(column.id))),
)

/** The Columnas panel only offers the supplier columns while in the Proveedor view. */
const pickableColumns = computed(() => COLUMNS.filter(column => props.supplierView || !SUPPLIER_COLUMNS.has(column.id)))

function columnClass(id: ColumnId) {
  const centered = id === 'sku' || id === 'price' || id === 'stock_quantity' || id === 'size'
  const align = centered ? 'text-center' : ''
  // Name gets the room; the free-text columns stay narrow so every column fits.
  if (id === 'name') return 'min-w-[22ch]'
  if (id === 'description' || id === 'comentarios') return 'w-[12ch] min-w-[10ch]'
  if (id === 'proveedor') return 'w-[10ch] min-w-[8ch]'
  if (id === 'size') return 'w-[8ch] max-w-[8ch] text-center'
  if (id === 'images' || id === 'created_at') return 'w-px whitespace-nowrap'
  if (SUPPLIER_COLUMNS.has(id)) return 'w-px whitespace-nowrap text-center bg-[#fff7e6]'
  if (id === 'is_active' || id === 'is_featured') return 'w-px whitespace-nowrap text-center'
  if (id === 'sku' || id === 'brand' || id === 'category' || id === 'price' || id === 'stock_quantity') {
    return ['w-px whitespace-nowrap', align].filter(Boolean).join(' ')
  }
  return align
}

function fieldClass(id: ColumnId) {
  if (id === 'name') return 'w-full bg-transparent px-1 py-0.5 text-xs text-gray-900'
  if (id === 'size') return 'w-full max-w-[8ch] bg-transparent px-1 py-0.5 text-center text-xs text-gray-900'
  if (id === 'sku' || id === 'price' || id === 'stock_quantity') {
    return 'w-auto min-w-[2.5rem] bg-transparent px-1 py-0.5 text-center text-xs text-gray-900 [field-sizing:content]'
  }
  if (id === 'brand') return 'w-auto min-w-[2.5rem] bg-transparent px-1 py-0.5 text-xs text-gray-900 [field-sizing:content]'
  return 'w-full min-w-[5rem] bg-transparent px-1 py-0.5 text-xs text-gray-900'
}

/** Suppliers in the products, labelled with their most used spelling, A–Z. */
const suppliers = computed(() => {
  const groups = new Map<string, Map<string, number>>()
  for (const product of props.products) {
    const name = String(product.proveedor || '').trim()
    const key = supplierKey(name)
    if (!key) continue
    const spellings = groups.get(key) || new Map<string, number>()
    spellings.set(name, (spellings.get(name) || 0) + 1)
    groups.set(key, spellings)
  }
  return [...groups.entries()]
    .map(([key, spellings]) => {
      const sorted = [...spellings.entries()].sort((a, b) => b[1] - a[1])
      return { key, label: sorted[0]![0], count: sorted.reduce((sum, [, n]) => sum + n, 0) }
    })
    .sort((a, b) => a.label.localeCompare(b.label, 'es'))
})

const noSupplierCount = computed(() => props.products.filter(p => !supplierKey(p.proveedor)).length)

const brands = computed(() => {
  const names = new Set<string>()
  for (const product of props.products) {
    const name = String(product.brand || '').trim()
    if (name) names.add(name)
  }
  return [...names].sort((a, b) => a.localeCompare(b, 'es'))
})

const rows = computed(() => {
  const q = query.value.trim().toLowerCase()
  const min = priceMin.value === '' ? null : Number(priceMin.value)
  const max = priceMax.value === '' ? null : Number(priceMax.value)
  const list = props.products.filter((product) => {
    if (category.value === NO_CATEGORY) {
      if (product.category) return false
    } else if (category.value !== 'all' && product.category !== category.value) return false
    if (brand.value !== 'all' && String(product.brand || '') !== brand.value) return false
    if (supplier.value === NO_SUPPLIER) {
      if (supplierKey(product.proveedor)) return false
    } else if (supplier.value !== 'all' && supplierKey(product.proveedor) !== supplier.value) return false
    const price = Number(product.price) || 0
    if (min != null && Number.isFinite(min) && price < min) return false
    if (max != null && Number.isFinite(max) && price > max) return false
    if (!q) return true
    return [product.sku, product.name, product.brand, product.proveedor, product.comentarios, product.description]
      .join(' ')
      .toLowerCase()
      .includes(q)
  })
  const key = sortKey.value
  if (!key) return list
  const dir = sortDir.value === 'asc' ? 1 : -1
  return [...list].sort((a, b) => dir * compareValues(sortValue(a, key), sortValue(b, key)))
})

function sortTitle(id: ColumnId) {
  if (id === 'is_active' || id === 'is_featured') {
    return es.value ? 'Ordenar: marcados primero / al final' : 'Sort: ticked first / last'
  }
  if (id === 'images') return es.value ? 'Ordenar: sin foto primero / foto más reciente primero' : 'Sort: no photo first / newest photo first'
  return es.value ? 'Ordenar' : 'Sort'
}

/** Count of ticked rows among those shown, for the Visible / Destacado headers. */
function tickedCount(id: 'is_active' | 'is_featured') {
  return rows.value.filter((p: any) => p[id]).length
}

function notesOf(product: any) {
  return extractUserAppendFromStoredDescription(product.description)
}

function cellValue(product: any, column: ColumnId) {
  if (column === 'description') return notesOf(product)
  if (column === 'price' || column === 'stock_quantity') return product[column] ?? 0
  if (column === 'is_active' || column === 'is_featured') return Boolean(product[column])
  if (column === 'created_at') return formatDate(product.created_at)
  if (column === 'wholesale_cost') return costOf(product) ?? ''
  if (column === 'markup') return formatPercent(markupOf(product))
  if (column === 'margin') return formatPercent(marginOf(product))
  if (column === 'images') {
    const info = photoInfo(product)
    if (!info.count) return es.value ? 'Sin foto' : 'No photo'
    const when = formatDate(info.uploadedAt)
    return `${info.count} ${es.value ? 'foto(s)' : 'photo(s)'}${when ? ` · ${when}` : ''}`
  }
  return product[column] ?? ''
}

async function savePatch(product: any, patch: Record<string, unknown>) {
  savingId.value = product.id
  error.value = ''
  if ('category' in patch && !patch.category) patch.category = null
  const next = { ...product, ...patch }
  if (patch.sku != null) {
    const sku = normalizeNumericProductId(String(patch.sku))
    const clash = props.products.some(row => row.id !== product.id && String(row.sku) === sku)
    if (!sku || clash) {
      error.value = es.value ? 'Ese ID ya existe o está vacío.' : 'That ID is empty or already used.'
      savingId.value = ''
      return
    }
    patch.sku = sku
    next.sku = sku
  }
  if ('name' in patch || 'brand' in patch || 'category' in patch || 'size' in patch || 'description' in patch) {
    const extra = 'description' in patch ? String(patch.description || '') : notesOf(product)
    patch.description = composeProductDescription({
      name: String(next.name || ''),
      brand: next.brand || null,
      category: next.category,
      categoryName: shopCategoryLabel(next.category, true),
      size: next.size || null,
    }, extra)
  }
  const { error: updateError } = await client
    .from('products')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', product.id)
  savingId.value = ''
  if (updateError) {
    error.value = updateError.message
    return
  }
  Object.assign(product, patch)
  message.value = es.value ? 'Guardado' : 'Saved'
}

function onText(product: any, column: ColumnId, event: Event) {
  const value = (event.target as HTMLInputElement | HTMLTextAreaElement).value
  const current = String(cellValue(product, column) ?? '')
  if (value === current) return
  const patch: Record<string, unknown> = {}
  if (column === 'price' || column === 'stock_quantity') {
    const raw = value.replace(/[^0-9.]/g, '')
    patch[column] = Number(raw) || 0
  } else if (column === 'name' || column === 'description') patch[column] = value.slice(0, 50)
  else if (column === 'size') patch[column] = value.slice(0, 10)
  else patch[column] = value
  void savePatch(product, patch)
}

function addDraft() {
  draft.value = {
    sku: nextNumericProductId(props.products.map(product => String(product.sku || ''))),
    name: '',
    brand: '',
    category: categories.value[0]?.id || '',
    price: '',
    stock_quantity: '0',
    size: '',
    proveedor: '',
    description: '',
    comentarios: '',
    is_active: true,
    is_featured: false,
  }
  error.value = ''
}

async function saveDraft() {
  if (!draft.value) return
  const name = String(draft.value.name || '').trim()
  const price = Number(draft.value.price)
  const sku = normalizeNumericProductId(String(draft.value.sku || ''))
  if (!name || !price || !sku) {
    error.value = es.value ? 'La fila nueva necesita ID, nombre y precio.' : 'A new row needs an ID, name, and price.'
    return
  }
  savingId.value = 'draft'
  error.value = ''
  const categoryId = String(draft.value.category || '') || null
  const payload = {
    sku,
    name,
    brand: String(draft.value.brand || '').trim() || null,
    category: categoryId,
    price,
    stock_quantity: Number(draft.value.stock_quantity) || 0,
    size: String(draft.value.size || '').trim() || null,
    proveedor: String(draft.value.proveedor || '').trim() || null,
    comentarios: String(draft.value.comentarios || ''),
    description: composeProductDescription({
      name,
      brand: String(draft.value.brand || '') || null,
      category: categoryId,
      categoryName: shopCategoryLabel(categoryId, true),
      size: String(draft.value.size || '') || null,
    }, String(draft.value.description || '')),
    is_active: Boolean(draft.value.is_active),
    is_featured: Boolean(draft.value.is_featured),
    is_service: categoryId === 'ramps',
    requires_quote: categoryId === 'ramps',
    images: [],
    min_stock_level: 0,
    max_stock_level: 9999,
  }
  const { error: insertError } = await client.from('products').insert(payload)
  savingId.value = ''
  if (insertError) {
    error.value = insertError.message
    return
  }
  draft.value = null
  message.value = es.value ? 'Fila agregada' : 'Row added'
  emit('refresh')
}

async function removeRow(product: any) {
  const ok = confirm(es.value ? `¿Eliminar "${product.name}"?` : `Delete "${product.name}"?`)
  if (!ok) return
  const { error: deleteError } = await client.from('products').delete().eq('id', product.id)
  if (deleteError) {
    error.value = deleteError.message
    return
  }
  emit('refresh')
}

function csvCell(value: unknown) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`
}

function exportCsv() {
  const columns = shownColumns.value
  const header = columns.map(column => csvCell(es.value ? column.es : column.en)).join(',')
  const body = rows.value.map(product =>
    columns.map(column => csvCell(cellValue(product, column.id))).join(','),
  )
  const blob = new Blob([[header, ...body].join('\n')], { type: 'text/csv;charset=utf-8' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = `skateshop-${new Date().toISOString().slice(0, 10)}.csv`
  link.click()
  URL.revokeObjectURL(link.href)
}

</script>

<template>
  <section class="space-y-3">
    <div class="flex flex-wrap items-center gap-2">
      <button type="button" class="px-3 py-2 rounded-xl border border-gray-700 text-sm" @click="filtersOpen = !filtersOpen">
        {{ es ? 'Filtros' : 'Filters' }}
      </button>
      <button type="button" class="px-3 py-2 rounded-xl border border-gray-700 text-sm" @click="columnsOpen = !columnsOpen">
        {{ es ? 'Columnas' : 'Columns' }}
      </button>
      <button
        type="button"
        class="px-3 py-2 rounded-xl border text-sm"
        :class="showCategories ? 'border-acid text-acid' : 'border-gray-700'"
        @click="openCategoryManager()"
      >
        {{ es ? 'Categorías' : 'Categories' }}
      </button>
      <button type="button" class="px-3 py-2 rounded-xl border border-gray-700 text-sm" @click="exportCsv">
        {{ es ? 'Exportar CSV' : 'Export CSV' }}
      </button>
      <button type="button" class="px-3 py-2 rounded-xl bg-acid text-charcoal text-sm font-bold" @click="addDraft">
        {{ es ? '+ Fila' : '+ Row' }}
      </button>
      <span class="text-xs text-gray-500">{{ rows.length }} / {{ products.length }}</span>
      <span v-if="message" class="text-xs text-acid">{{ message }}</span>
    </div>

    <button
      v-if="uncategorizedCount"
      type="button"
      class="flex w-full items-center gap-2 rounded-xl border border-amber-400/60 bg-amber-400/10 px-3 py-2 text-left text-sm text-amber-200 hover:bg-amber-400/20"
      @click="category = category === NO_CATEGORY ? 'all' : NO_CATEGORY"
    >
      <span aria-hidden="true">⚠</span>
      <span class="flex-1">
        {{ es
          ? `${uncategorizedCount} producto(s) sin categoría — asígnales una para que aparezcan en su sección de la tienda.`
          : `${uncategorizedCount} product(s) without a category — assign one so they show in their shop section.` }}
      </span>
      <span class="text-xs font-bold underline underline-offset-4">
        {{ category === NO_CATEGORY ? (es ? 'Ver todos' : 'Show all') : (es ? 'Ver solo esos' : 'Show only those') }}
      </span>
    </button>

    <AdminCategoryManager
      v-model:open="showCategories"
      :counts="categoryCounts"
      :assign-to="assignTarget"
      @created="onCategoryCreated"
      @changed="emit('refresh')"
    />

    <div
      v-if="supplierView"
      class="rounded-xl border px-3 py-2 text-xs"
      :class="costsState === 'ready' ? 'border-acid/40 bg-acid/5 text-acid' : 'border-amber-400/60 bg-amber-400/10 text-amber-200'"
    >
      <template v-if="costsState === 'ready'">
        {{ es
          ? '🔒 Vista Proveedor: solo administradores pueden ver estos costos. Ganancia % = (precio − costo) ÷ costo · % Margen = (precio − costo) ÷ precio. Toca la Ganancia % para simular y aplicar otro precio.'
          : '🔒 Supplier view: only admins can see these costs. Markup % = (price − cost) ÷ cost · % Margin = (price − cost) ÷ price. Tap the Markup % to try and apply another price.' }}
      </template>
      <template v-else-if="costsState === 'missing'">
        {{ es
          ? 'Para guardar costos de proveedor, corre supabase/migrations/add_product_costs.sql en el SQL Editor de Supabase.'
          : 'To store supplier costs, run supabase/migrations/add_product_costs.sql in the Supabase SQL Editor.' }}
      </template>
      <template v-else-if="costsState === 'denied'">
        {{ es ? 'No tienes permiso para ver costos de proveedor.' : 'You are not allowed to see supplier costs.' }}
      </template>
      <template v-else>{{ es ? 'Cargando costos…' : 'Loading costs…' }}</template>
    </div>

    <div v-if="filtersOpen" class="flex flex-wrap items-center gap-2">
      <select
        v-model="supplier"
        :aria-label="es ? 'Proveedor' : 'Supplier'"
        class="min-w-[10rem] flex-1 px-3 py-2 rounded-xl bg-gray-900 border text-sm"
        :class="supplier !== 'all' ? 'border-acid text-acid' : 'border-gray-700'"
      >
        <option value="all">{{ es ? 'Todos los proveedores' : 'All suppliers' }}</option>
        <option v-for="option in suppliers" :key="option.key" :value="option.key">{{ option.label }} ({{ option.count }})</option>
        <option v-if="noSupplierCount" :value="NO_SUPPLIER">{{ es ? 'Sin proveedor' : 'No supplier' }} ({{ noSupplierCount }})</option>
      </select>
      <select v-model="category" :aria-label="es ? 'Categoría' : 'Category'" class="min-w-[10rem] flex-1 px-3 py-2 rounded-xl bg-gray-900 border border-gray-700 text-sm">
        <option value="all">{{ es ? 'Todas las categorías' : 'All categories' }}</option>
        <option v-for="option in categories" :key="option.id" :value="option.id">{{ es ? option.name_es : option.name_en }}</option>
        <option :value="NO_CATEGORY">⚠ {{ es ? 'Sin categoría' : 'No category' }} ({{ uncategorizedCount }})</option>
      </select>
      <select v-model="brand" :aria-label="es ? 'Marca' : 'Brand'" class="min-w-[10rem] flex-1 px-3 py-2 rounded-xl bg-gray-900 border border-gray-700 text-sm">
        <option value="all">{{ es ? 'Todas las marcas' : 'All brands' }}</option>
        <option v-for="name in brands" :key="name" :value="name">{{ name }}</option>
      </select>
      <input v-model="priceMin" type="number" min="0" :aria-label="es ? 'Precio mínimo' : 'Min price'" class="w-28 px-3 py-2 rounded-xl bg-gray-900 border border-gray-700 text-sm" :placeholder="es ? 'Precio mín' : 'Min price'">
      <input v-model="priceMax" type="number" min="0" :aria-label="es ? 'Precio máximo' : 'Max price'" class="w-28 px-3 py-2 rounded-xl bg-gray-900 border border-gray-700 text-sm" :placeholder="es ? 'Precio máx' : 'Max price'">
      <div class="flex items-center gap-1">
        <input
          v-if="searchOpen || query"
          ref="searchInput"
          v-model="query"
          type="search"
          :aria-label="es ? 'Buscar' : 'Search'"
          class="w-52 px-3 py-2 rounded-xl bg-gray-900 border border-acid text-sm"
          :placeholder="es ? 'Buscar nombre, ID, marca…' : 'Search name, ID, brand…'"
          @keydown.esc="closeSearch"
        >
        <button
          type="button"
          class="flex h-10 w-10 items-center justify-center rounded-xl border text-sm"
          :class="query ? 'border-acid text-acid' : 'border-gray-700 text-gray-300 hover:text-white'"
          :aria-label="es ? 'Buscar' : 'Search'"
          :aria-expanded="searchOpen || Boolean(query)"
          @click="toggleSearch"
        >
          <svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="11" cy="11" r="7" /><path stroke-linecap="round" d="M20 20l-3.5-3.5" />
          </svg>
        </button>
      </div>
    </div>

    <div v-if="columnsOpen" class="flex flex-wrap gap-3 rounded-xl border border-gray-800 bg-gray-900 px-3 py-3">
      <label v-for="column in pickableColumns" :key="column.id" class="flex items-center gap-2 text-xs text-gray-300">
        <input v-model="visible[column.id]" type="checkbox" class="accent-acid">
        {{ es ? column.es : column.en }}
      </label>
    </div>

    <p v-if="error" class="text-sm text-amber-200">{{ error }}</p>

    <div class="overflow-x-auto rounded-2xl border border-gray-200 bg-white text-gray-900 [color-scheme:light]">
      <table class="min-w-[960px] w-full text-sm border-collapse text-gray-900">
        <thead class="bg-gray-100 text-left text-[10px] uppercase tracking-wide text-gray-900">
          <tr>
            <th
              v-for="column in shownColumns"
              :key="column.id"
              class="px-1 py-1 font-bold border-b border-gray-200"
              :class="columnClass(column.id)"
              :aria-sort="sortKey === column.id ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'"
            >
              <button
                type="button"
                class="inline-flex items-center gap-1 uppercase tracking-wide hover:text-[#4b5563]"
                :title="sortTitle(column.id)"
                @click="toggleSort(column.id)"
              >
                {{ es ? column.es : column.en }}
                <span
                  v-if="column.id === 'is_active' || column.id === 'is_featured'"
                  class="font-normal normal-case text-[#6b7280]"
                >({{ tickedCount(column.id) }})</span>
                <span class="w-2 text-[9px]" :class="sortKey === column.id ? 'text-[#111827]' : 'text-[#9ca3af]'" aria-hidden="true">
                  {{ sortKey === column.id ? (sortDir === 'asc' ? '▲' : '▼') : '↕' }}
                </span>
              </button>
            </th>
            <th class="px-2 py-1 border-b border-gray-200" />
          </tr>
        </thead>
        <tbody>
          <tr v-if="draft" class="bg-gray-100">
            <td v-for="column in shownColumns" :key="column.id" class="px-1 py-0.5 border-b border-gray-200 align-middle" :class="columnClass(column.id)">
              <select
                v-if="column.id === 'category'"
                v-model="draft.category"
                class="w-max px-2 py-1 rounded-lg bg-white border border-gray-300 text-gray-900 text-xs"
              >
                <option value="">{{ es ? '— Sin categoría —' : '— No category —' }}</option>
                <option v-for="option in categories" :key="option.id" :value="option.id">{{ es ? option.name_es : option.name_en }}</option>
              </select>
              <span v-else-if="READ_ONLY.has(column.id)" class="text-xs text-gray-400">—</span>
              <input
                v-else-if="column.id === 'is_active' || column.id === 'is_featured'"
                v-model="draft[column.id]"
                type="checkbox"
                class="accent-acid"
              >
              <span v-else class="inline-flex items-center justify-center gap-0.5 text-xs text-gray-900">
                <span v-if="column.id === 'price'" aria-hidden="true">$</span>
                <input
                  v-model="draft[column.id]"
                  :type="column.id === 'stock_quantity' ? 'number' : 'text'"
                  :class="column.id === 'name'
                    ? 'w-full max-w-[50ch] px-2 py-1 rounded-lg bg-white border border-gray-300 text-gray-900 text-xs'
                    : column.id === 'size'
                      ? 'w-full max-w-[10ch] px-2 py-1 rounded-lg bg-white border border-gray-300 text-center text-gray-900 text-xs'
                      : column.id === 'sku' || column.id === 'price' || column.id === 'stock_quantity'
                      ? 'w-auto min-w-[2.5rem] px-2 py-1 rounded-lg bg-white border border-gray-300 text-center text-gray-900 text-xs [field-sizing:content]'
                      : column.id === 'brand'
                        ? 'w-auto min-w-[2.5rem] px-2 py-1 rounded-lg bg-white border border-gray-300 text-gray-900 text-xs [field-sizing:content]'
                        : 'w-full min-w-[6rem] px-2 py-1 rounded-lg bg-white border border-gray-300 text-gray-900 text-xs'"
                  :maxlength="column.id === 'name' || column.id === 'description' ? 50 : column.id === 'size' ? 10 : undefined"
                >
              </span>
            </td>
            <td class="px-2 py-1 border-b border-gray-200 whitespace-nowrap">
              <button type="button" class="text-xs font-bold text-acid mr-2" :disabled="savingId === 'draft'" @click="saveDraft">
                {{ es ? 'Guardar' : 'Save' }}
              </button>
              <button type="button" class="text-xs text-gray-400" @click="draft = null">{{ es ? 'Cancelar' : 'Cancel' }}</button>
            </td>
          </tr>
          <tr
            v-for="product in rows"
            :key="product.id"
            :class="product.category
              ? 'odd:bg-white even:bg-gray-100 hover:bg-gray-200/70'
              : 'bg-amber-100 hover:bg-amber-200/80 shadow-[inset_4px_0_0_theme(colors.amber.500)]'"
            :title="product.category ? undefined : (es ? 'Sin categoría: requiere atención' : 'No category: needs attention')"
          >
            <td v-for="column in shownColumns" :key="column.id" class="px-1 py-0.5 border-b border-gray-200 align-middle" :class="columnClass(column.id)">
              <select
                v-if="column.id === 'category'"
                class="w-[7.5rem] max-w-[7.5rem] px-1 py-0.5 text-xs"
                :class="product.category
                  ? 'bg-transparent text-gray-900'
                  : 'rounded-md border border-amber-500 bg-amber-50 font-bold text-amber-900'"
                :value="product.category || ''"
                @change="onRowCategoryChange(product, $event)"
              >
                <option value="">{{ es ? '⚠ Sin categoría' : '⚠ No category' }}</option>
                <optgroup v-for="section in categorySections" :key="section.id || 'none'" :label="section.label">
                  <option v-for="option in section.items" :key="option.id" :value="option.id">{{ es ? option.name_es : option.name_en }}</option>
                </optgroup>
                <option :value="NEW_CATEGORY">{{ es ? '＋ Nueva categoría…' : '＋ New category…' }}</option>
                <option :value="MANAGE_CATEGORIES">{{ es ? '⚙ Editar / borrar categorías…' : '⚙ Edit / delete categories…' }}</option>
              </select>
              <span
                v-else-if="column.id === 'images'"
                class="inline-flex items-center gap-1 text-[10px] leading-tight"
              >
                <template v-if="photoInfo(product).count">
                  <!-- Upload time shows only while hovering the thumbnail itself. -->
                  <a
                    :href="photoInfo(product).first || undefined"
                    target="_blank"
                    rel="noopener"
                    class="group/photo relative shrink-0"
                    :aria-label="`${es ? 'Foto subida' : 'Photo uploaded'} ${formatDate(photoInfo(product).uploadedAt) || '—'}`"
                  >
                    <img
                      :src="photoInfo(product).first || undefined"
                      alt=""
                      loading="lazy"
                      class="h-6 w-6 rounded object-cover border border-gray-200 bg-white"
                    >
                    <!-- Beside the thumbnail, not above it: the table's scroll box would clip row 1. -->
                    <span
                      class="pointer-events-none absolute left-full top-1/2 z-20 ml-1.5 hidden -translate-y-1/2 whitespace-nowrap rounded-md bg-[#151515] px-2 py-1 text-[10px] font-bold text-white shadow-lg group-hover/photo:block"
                    >
                      {{ formatDate(photoInfo(product).uploadedAt) || (es ? 'Fecha desconocida' : 'Date unknown') }}
                    </span>
                  </a>
                  <!-- Fixed hex colour: the staff theme lightens text-gray-* for dark backgrounds. -->
                  <span class="font-bold text-[#047857]">✓{{ photoInfo(product).count }}</span>
                </template>
                <span v-else class="rounded bg-red-50 px-1 py-0.5 font-bold text-[#b91c1c]">
                  ✗ {{ es ? 'Sin foto' : 'No photo' }}
                </span>
              </span>
              <span v-else-if="column.id === 'wholesale_cost'" class="inline-flex items-center justify-center gap-0.5 text-xs text-gray-900">
                <span aria-hidden="true">$</span>
                <input
                  class="w-auto min-w-[3rem] bg-transparent px-1 py-0.5 text-center text-xs text-gray-900 [field-sizing:content] placeholder:text-[#9ca3af]"
                  type="text"
                  inputmode="decimal"
                  :placeholder="es ? 'costo' : 'cost'"
                  :disabled="costsState !== 'ready'"
                  :value="cellValue(product, column.id)"
                  @blur="saveCost(product, $event)"
                >
              </span>
              <button
                v-else-if="column.id === 'markup'"
                type="button"
                class="rounded px-1.5 py-0.5 text-xs tabular-nums underline decoration-dotted underline-offset-4 hover:bg-[#fde68a]"
                :class="percentClass(markupOf(product))"
                :disabled="costsState !== 'ready'"
                :title="es ? 'Simular otro % de ganancia' : 'Try another markup'"
                @click="simulated = product"
              >
                {{ markupOf(product) == null ? (es ? 'calcular' : 'set') : cellValue(product, column.id) }}
              </button>
              <span
                v-else-if="column.id === 'margin'"
                class="text-xs tabular-nums"
                :class="percentClass(marginOf(product))"
              >
                {{ cellValue(product, column.id) }}
              </span>
              <span v-else-if="column.id === 'created_at'" class="text-[11px] tabular-nums text-[#374151]">
                {{ formatDate(product.created_at) || '—' }}
              </span>
              <input
                v-else-if="column.id === 'is_active' || column.id === 'is_featured'"
                type="checkbox"
                class="accent-acid"
                :checked="Boolean(product[column.id])"
                @change="savePatch(product, { [column.id]: ($event.target as HTMLInputElement).checked })"
              >
              <textarea
                v-else-if="column.id === 'description' || column.id === 'comentarios'"
                class="w-full bg-transparent px-1 py-0.5 text-xs text-gray-900 resize-y"
                rows="1"
                maxlength="50"
                :value="cellValue(product, column.id)"
                @blur="onText(product, column.id, $event)"
              />
              <span v-else-if="column.id === 'price'" class="inline-flex items-center justify-center gap-0.5 text-xs text-gray-900">
                <span aria-hidden="true">$</span>
                <input
                  class="w-auto min-w-[2.5rem] bg-transparent px-1 py-0.5 text-center text-xs text-gray-900 [field-sizing:content]"
                  type="text"
                  inputmode="decimal"
                  :value="cellValue(product, column.id)"
                  @blur="onText(product, column.id, $event)"
                >
              </span>
              <!-- ID and name open the full edit dialog (same one as "+ Producto"). -->
              <button
                v-else-if="column.id === 'sku' || column.id === 'name'"
                type="button"
                class="w-full px-1 py-0.5 text-xs text-gray-900 underline-offset-2 hover:underline hover:text-[#047857]"
                :class="column.id === 'sku' ? 'text-center tabular-nums' : 'text-left'"
                :title="es ? 'Editar producto' : 'Edit product'"
                @click="emit('edit', product)"
              >
                {{ cellValue(product, column.id) || (es ? '(sin nombre)' : '(no name)') }}
              </button>
              <input
                v-else
                :class="fieldClass(column.id)"
                :type="column.id === 'stock_quantity' ? 'number' : 'text'"
                :maxlength="column.id === 'size' ? 10 : undefined"
                :value="cellValue(product, column.id)"
                @blur="onText(product, column.id, $event)"
              >
            </td>
            <td class="px-2 py-1 border-b border-gray-200 whitespace-nowrap">
              <button type="button" class="text-[11px] text-red-700" @click="removeRow(product)">{{ es ? 'Borrar' : 'Delete' }}</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <AdminMarkupSimulator
      :target="simulatedTarget"
      :saving="simSaving"
      :error="simError"
      cost-editable
      @close="simulated = null"
      @apply="applySimulatedPrice($event.price)"
      @save-cost="saveSimulatedCost"
    />

    <p class="text-[11px] text-gray-500">
      {{ es
        ? 'Los cambios se guardan al salir de la celda. El CSV exporta las filas filtradas y las columnas visibles.'
        : 'Edits save when you leave the cell. CSV exports the filtered rows and the visible columns.' }}
    </p>
  </section>
</template>
