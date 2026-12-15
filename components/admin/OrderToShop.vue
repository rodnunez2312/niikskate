<script setup lang="ts">
/**
 * Inventario → Skateshop: pick a supplier and one of its pedidos (Sol.13…), review the lines and
 * create them as shop products in one go, with their wholesale cost (product_costs) and a link
 * back to the Inventario line (product_inventory_links) so a line is never added twice.
 */
import type { InventoryItem } from '~/utils/inventory'
import { composeProductDescription } from '~/utils/productDescriptionTemplate'
import { nextNumericProductId, formatNumericProductId } from '~/utils/productId'
import { shopCategoryLabel } from '~/utils/shopCatalog'

const props = defineProps<{ open: boolean; items: InventoryItem[] }>()
const emit = defineEmits<{ 'update:open': [value: boolean] }>()

const client = useSupabaseClient()
const user = useSupabaseUser()
const { language } = useI18n()
const es = computed(() => language.value === 'es')
const { categories, load: loadCategories } = useProductCategories()

const norm = (value: unknown) =>
  String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9.]+/g, ' ').trim()
/** "8,0 y 8,25" and "8.0, 8.25" give the same key. */
const sizeKey = (value: unknown) => norm(value).replace(/\by\b/g, '').replace(/[\s.,]/g, '').replace(/(mm|cms?|in)$/, '')
const words = (value: unknown) => new Set(norm(value).split(' ').filter(word => word && word !== 'x' && word !== 'y'))
const money = (value: number | null | undefined) =>
  value == null ? '—' : new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 2 }).format(value)

/** Excel "Tipo" → shop subcategory. Anything else is left for you to pick. */
const TYPE_TO_CATEGORY: Record<string, string> = {
  tabla: 'tablas', 'tabla completa': 'tablas', patineta: 'tablas', longboard: 'tablas', penny: 'tablas',
  llantas: 'llantas', lija: 'lijas', baleros: 'baleros', elevadores: 'elevadores', gomas: 'gomas', trucks: 'trucks',
  tornillos: 'hardware', herramienta: 'hardware', rieles: 'hardware', pivotes: 'hardware',
  casco: 'cascos', protecciones: 'protecciones', guantes: 'protecciones',
  gorra: 'gorras', beanie: 'gorras',
  playera: 'merch', tenis: 'merch', cinturon: 'merch', calcetines: 'merch', short: 'merch', pantalon: 'merch',
  sudadera: 'merch', rompevientos: 'merch', chanclas: 'merch', mochila: 'merch', cartera: 'merch',
  'lentes sol': 'merch', pulsera: 'merch', maleta: 'merch',
}

function guessCategory(item: InventoryItem) {
  const id = TYPE_TO_CATEGORY[norm(item.type)] || ''
  return categories.value.some(c => c.id === id) ? id : ''
}

/** "Tabla" + brand + description, as the shop names its products; brand left out when already in the description. */
function suggestName(item: InventoryItem) {
  const type = String(item.type || '').trim()
  const typeLabel = type ? type.charAt(0).toUpperCase() + type.slice(1).toLowerCase() : ''
  const brand = /^sin marca$/i.test(item.brand.trim()) ? '' : item.brand.trim()
  const description = item.description.trim()
  const parts = [
    norm(description).startsWith(norm(type)) ? '' : typeLabel,
    // "Casta Propaghanda" is left out when the description already says "Casta".
    brand && ![...words(brand)].some(word => word.length > 3 && words(description).has(word)) && !norm(description).includes(norm(brand)) ? brand : '',
    description,
  ]
  return parts.filter(Boolean).join(' ').replace(/\s+/g, ' ')
}

// ---------------------------------------------------------------- pick supplier and pedido
const lines = computed(() => props.items.filter(item => !item.isShipping && item.order))
const orderNumber = (order: string) => Number(order.match(/(\d+)\D*$/)?.[1] ?? 0)

const suppliers = computed(() => [...new Set(lines.value.map(item => item.supplier))].sort((a, b) => a.localeCompare(b, 'es')))
const supplier = ref('')
const order = ref('')

const orders = computed(() => {
  const counts = new Map<string, number>()
  for (const item of lines.value) if (item.supplier === supplier.value) counts.set(item.order, (counts.get(item.order) || 0) + 1)
  // Newest (highest number) first: Sol.13, Sol.12, …
  return [...counts.entries()].sort((a, b) => orderNumber(b[0]) - orderNumber(a[0]) || b[0].localeCompare(a[0])).map(([id, n]) => ({ id, n }))
})

watch(supplier, () => { order.value = orders.value[0]?.id || '' })

// ---------------------------------------------------------------- shop state
interface ShopRow { id: string; sku: string; name: string; size: string | null }
const shopProducts = ref<ShopRow[]>([])
/** item_key → sku of the product made from it; null map = links table not created yet. */
const links = ref<Map<string, string> | null>(new Map())
const loadingShop = ref(false)

async function loadShop() {
  loadingShop.value = true
  const [{ data: products }, { data: linked, error: linkError }] = await Promise.all([
    client.from('products').select('id, sku, name, size'),
    client.from('product_inventory_links').select('item_key, products(sku)'),
  ])
  shopProducts.value = (products ?? []) as ShopRow[]
  links.value = linkError
    ? null
    : new Map(((linked ?? []) as any[]).map(row => [row.item_key as string, String(row.products?.sku ?? '')]))
  loadingShop.value = false
}

/**
 * A shop product that looks like this line (same size): maybe added by hand before.
 * One-word descriptions must end the name; longer ones only need all their words in it.
 */
function lookalike(item: InventoryItem): ShopRow | null {
  const description = norm(item.description)
  if (!description) return null
  const needed = words(item.description)
  return shopProducts.value.find((product) => {
    const name = norm(product.name)
    const have = words(product.name)
    const sameName = needed.size > 1
      ? [...needed].every(word => have.has(word))
      : name === description || name.endsWith(` ${description}`)
    return sameName && (!item.size || !product.size || sizeKey(item.size) === sizeKey(product.size))
  }) ?? null
}

// ---------------------------------------------------------------- rows to review
/** "PAQ 12 JUEGOS", "PAQUETE 15 PARES", "Paq. de 6": pieces in one bought package. */
const PACK = /\bpaq(?:uete)?\.?\s*(?:de\s*)?(\d{1,3})\b[^,;]*/i
function packSize(item: InventoryItem) {
  const n = Number(item.description.match(PACK)?.[1] ?? 1)
  return n > 1 ? n : 1
}

/** Per-piece price keeping the Excel's markup, rounded up to 10. */
function piecePrice(item: InventoryItem, units: number) {
  if (units <= 1) return item.price
  if (item.unitCost && item.markup != null) return Math.ceil((item.unitCost / units) * (1 + item.markup) / 10) * 10
  return item.price ? Math.ceil(item.price / units / 10) * 10 : null
}

/** Cost of one piece sold in the shop. */
function costPer(d: { item: InventoryItem; units: number }) {
  return d.item.unitCost == null ? null : Math.round((d.item.unitCost / Math.max(1, d.units)) * 100) / 100
}

/** Package size changed: stock and the suggested price follow it. */
function setUnits(d: Draft, raw: unknown) {
  const units = Math.max(1, Math.round(Number(raw) || 1))
  d.units = units
  d.stock = d.item.stock * units
  d.price = piecePrice(d.item, units)
}

interface Draft {
  item: InventoryItem
  /** Pieces in one Excel unit (a pack of 12 sells as 12 shop pieces). */
  units: number
  selected: boolean
  name: string
  category: string
  brand: string
  size: string
  price: number | null
  stock: number
  linkedSku: string | null
  maybe: ShopRow | null
}
const drafts = ref<Draft[]>([])
const visible = ref(true)

watch([order, shopProducts, links, categories], () => {
  drafts.value = lines.value
    .filter(item => item.supplier === supplier.value && item.order === order.value)
    .map((item) => {
      const linkedSku = links.value?.get(item.key) ?? null
      const maybe = linkedSku ? null : lookalike(item)
      const units = packSize(item)
      return {
        item,
        units,
        // Lines already in the shop, possibly in the shop, or with nothing left start unticked.
        selected: !linkedSku && !maybe && item.stock > 0,
        // A pack sells by the piece: "… LLAVE ALLEN PAQ 12 JUEGOS" → "… LLAVE ALLEN".
        name: units > 1 ? suggestName(item).replace(PACK, '').trim() : suggestName(item),
        category: guessCategory(item),
        brand: /^sin marca$/i.test(item.brand.trim()) ? '' : item.brand.trim(),
        size: item.size,
        price: piecePrice(item, units),
        stock: item.stock * units,
        linkedSku,
        maybe,
      }
    })
})

const chosen = computed(() => drafts.value.filter(d => d.selected && !d.linkedSku))
const problems = computed(() => {
  const out: string[] = []
  for (const d of chosen.value) {
    if (!d.name.trim()) out.push(es.value ? `Falta el nombre (${d.item.description || d.item.sku})` : `Missing name (${d.item.description || d.item.sku})`)
    if (!d.price || d.price <= 0) out.push(es.value ? `Falta el precio: ${d.name}` : `Missing price: ${d.name}`)
    if (!d.category) out.push(es.value ? `Falta la categoría: ${d.name}` : `Missing category: ${d.name}`)
  }
  return out
})

function markup(d: Draft) {
  const cost = costPer(d)
  return cost && d.price ? `${Math.round((d.price / cost - 1) * 100)}%` : '—'
}

// ---------------------------------------------------------------- open / close
const saving = ref(false)
const error = ref<string | null>(null)
const result = ref<{ count: number; first: string; last: string; linksSaved: boolean; costsSaved: boolean } | null>(null)

watch(() => props.open, async (open) => {
  if (!open) return
  error.value = null
  result.value = null
  await Promise.all([loadCategories(), loadShop()])
}, { immediate: true })

function close() {
  emit('update:open', false)
}

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape' && props.open && !saving.value) close()
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

// ---------------------------------------------------------------- save
async function addToShop() {
  if (!chosen.value.length || problems.value.length) return
  const count = chosen.value.length
  const ok = confirm(es.value
    ? `¿Crear ${count} producto(s) del pedido ${order.value} en la tienda${visible.value ? ' y hacerlos visibles al público' : ' (ocultos)'}?`
    : `Create ${count} product(s) from order ${order.value} in the shop${visible.value ? ' and show them to the public' : ' (hidden)'}?`)
  if (!ok) return

  saving.value = true
  error.value = null
  try {
    // Fresh IDs right before inserting, so two tabs cannot hand out the same number.
    const { data: skuRows, error: skuError } = await client.from('products').select('sku')
    if (skuError) throw skuError
    let next = Number(nextNumericProductId(((skuRows ?? []) as Array<{ sku: string }>).map(row => row.sku)))
    const now = new Date().toISOString()

    const payload = chosen.value.map((d) => {
      const name = d.name.trim()
      const brand = d.brand.trim() || null
      const size = d.size.trim() || null
      return {
        sku: formatNumericProductId(next++),
        name,
        brand,
        size,
        category: d.category,
        price: Number(d.price),
        stock_quantity: Math.max(0, Math.round(d.stock)),
        proveedor: d.item.supplier || null,
        comentarios: `Pedido ${d.item.order}${d.item.sku ? ` · ID ${d.item.sku}` : ''}${d.units > 1 ? ` · paquete de ${d.units} a ${money(d.item.unitCost)}` : ''}`,
        description: composeProductDescription({ name, brand, category: d.category as any, categoryName: shopCategoryLabel(d.category, true), size }),
        is_active: visible.value,
        is_featured: false,
        is_service: false,
        requires_quote: false,
        images: [],
        min_stock_level: 0,
        max_stock_level: 9999,
        updated_at: now,
      }
    })

    const { data: created, error: insertError } = await client.from('products').insert(payload).select('id, sku')
    if (insertError) throw insertError
    const rows = (created ?? []) as Array<{ id: string; sku: string }>
    const idBySku = new Map(rows.map(row => [row.sku, row.id]))
    const pairs = chosen.value.map((d, i) => ({ d, id: idBySku.get(payload[i]!.sku)! })).filter(pair => pair.id)

    // Products are in; cost and link failures are reported, not undone.
    const { error: costError } = await client.from('product_costs').upsert(
      pairs.filter(({ d }) => d.item.unitCost != null).map(({ d, id }) => ({ product_id: id, wholesale_cost: costPer(d), updated_at: now })),
    )
    let linksSaved = false
    if (links.value) {
      const { error: linkError } = await client.from('product_inventory_links').insert(
        pairs.map(({ d, id }) => ({ item_key: d.item.key, product_id: id, pedido: d.item.order, created_by: user.value?.id ?? null })),
      )
      linksSaved = !linkError
    }

    result.value = { count: rows.length, first: payload[0]!.sku, last: payload[payload.length - 1]!.sku, linksSaved, costsSaved: !costError }
    await loadShop()
  } catch (e: any) {
    error.value = e?.message || (es.value ? 'No se pudieron crear los productos' : 'Could not create the products')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="fixed inset-0 z-[90] flex items-end sm:items-center justify-center bg-black/70 p-2 sm:p-4" @click.self="!saving && close()">
      <div
        role="dialog"
        aria-modal="true"
        :aria-label="es ? 'Pasar pedido a la tienda' : 'Move an order to the shop'"
        class="flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-gray-700 bg-gray-950 text-white shadow-2xl"
      >
        <div class="flex items-start justify-between gap-3 border-b border-gray-800 px-5 py-4">
          <div>
            <p class="text-[11px] font-bold uppercase tracking-wide text-gold-400">{{ es ? 'Inventario → Skateshop' : 'Inventory → Skateshop' }}</p>
            <h2 class="text-lg font-bold">{{ es ? 'Pasar pedido a la tienda' : 'Move an order to the shop' }}</h2>
          </div>
          <button type="button" class="text-gray-400 hover:text-white" :aria-label="es ? 'Cerrar' : 'Close'" :disabled="saving" @click="close">
            <svg class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>

        <div class="flex flex-wrap items-end gap-3 border-b border-gray-800 px-5 py-3">
          <label class="text-xs text-gray-400">
            {{ es ? 'Proveedor' : 'Supplier' }}
            <select v-model="supplier" class="mt-1 block min-w-[12rem] rounded-xl border border-gray-700 bg-gray-900 px-3 py-2 text-sm text-white">
              <option value="" disabled>{{ es ? 'Elige un proveedor' : 'Pick a supplier' }}</option>
              <option v-for="name in suppliers" :key="name" :value="name">{{ name }}</option>
            </select>
          </label>
          <label class="text-xs text-gray-400">
            {{ es ? 'Pedido' : 'Order' }}
            <select v-model="order" :disabled="!supplier" class="mt-1 block min-w-[10rem] rounded-xl border border-gray-700 bg-gray-900 px-3 py-2 text-sm text-white disabled:opacity-50">
              <option v-for="(o, i) in orders" :key="o.id" :value="o.id">{{ o.id }} · {{ o.n }} {{ es ? 'líneas' : 'lines' }}{{ i === 0 ? (es ? ' (último)' : ' (latest)') : '' }}</option>
            </select>
          </label>
          <p class="pb-2 text-xs text-gray-500">
            {{ es
              ? '¿No ves el pedido nuevo? Agrégalo al Excel y pulsa "Sincronizar con Drive".'
              : "Don't see the new order? Add it to the sheet and press \"Sync with Drive\"." }}
          </p>
        </div>

        <div v-if="links === null" class="mx-5 mt-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          {{ es
            ? 'Corre supabase/migrations/add_inventory_shop_links.sql en Supabase para que la app recuerde qué líneas ya pasaron a la tienda (y no se dupliquen).'
            : 'Run supabase/migrations/add_inventory_shop_links.sql in Supabase so the app remembers which lines are already in the shop (no duplicates).' }}
        </div>

        <div class="min-h-0 flex-1 overflow-auto px-5 py-3">
          <p v-if="!supplier" class="py-10 text-center text-sm text-gray-500">{{ es ? 'Elige un proveedor y un pedido.' : 'Pick a supplier and an order.' }}</p>
          <p v-else-if="loadingShop" class="py-10 text-center text-sm text-gray-500">{{ es ? 'Cargando…' : 'Loading…' }}</p>
          <table v-else class="w-full text-[13px]">
            <thead class="sticky top-0 bg-gray-950 text-left text-[11px] uppercase tracking-wide text-gray-500">
              <tr>
                <th class="px-1 py-2">
                  <span class="sr-only">{{ es ? 'Incluir' : 'Include' }}</span>
                </th>
                <th class="px-1 py-2">{{ es ? 'Nombre en tienda' : 'Shop name' }}</th>
                <th class="px-1 py-2">{{ es ? 'Categoría' : 'Category' }}</th>
                <th class="px-1 py-2">{{ es ? 'Marca' : 'Brand' }}</th>
                <th class="px-1 py-2">{{ es ? 'Talla' : 'Size' }}</th>
                <th class="px-1 py-2 text-right" :title="es ? 'Piezas que trae cada unidad comprada (un paquete de 12 = 12)' : 'Pieces in each unit bought (a pack of 12 = 12)'">{{ es ? 'Pzas x paq.' : 'Pcs/pack' }}</th>
                <th class="px-1 py-2 text-right">{{ es ? 'Mayoreo x pza' : 'Cost/pc' }}</th>
                <th class="px-1 py-2 text-right">{{ es ? 'Precio' : 'Price' }}</th>
                <th class="px-1 py-2 text-right">{{ es ? 'Ganancia' : 'Markup' }}</th>
                <th class="px-1 py-2 text-right">Stock</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="d in drafts" :key="d.item.key" class="border-t border-gray-900 align-top" :class="d.linkedSku ? 'opacity-50' : ''">
                <td class="px-1 py-2">
                  <input v-model="d.selected" type="checkbox" class="mt-1.5 accent-gold-400" :disabled="Boolean(d.linkedSku)" :aria-label="d.name">
                </td>
                <td class="px-1 py-2">
                  <input v-model="d.name" :disabled="Boolean(d.linkedSku)" class="w-full min-w-[16rem] rounded-lg border border-gray-800 bg-gray-900 px-2 py-1 text-white">
                  <p class="mt-0.5 text-[11px] text-gray-500">
                    {{ d.item.sku || '—' }} · {{ d.item.type }} · {{ d.item.pieces }} {{ es ? 'compradas' : 'bought' }}
                    <span v-if="d.linkedSku" class="ml-1 rounded bg-emerald-500/15 px-1 font-bold text-emerald-300">{{ es ? 'Ya en tienda' : 'In shop' }} #{{ d.linkedSku }}</span>
                    <span v-else-if="d.maybe" class="ml-1 rounded bg-amber-500/15 px-1 font-bold text-amber-300" :title="d.maybe.name">{{ es ? '¿Ya en tienda?' : 'Already in shop?' }} #{{ d.maybe.sku }}</span>
                    <span v-else-if="d.item.stock <= 0" class="ml-1 rounded bg-gray-800 px-1 font-bold text-gray-400">{{ es ? 'Sin stock' : 'No stock' }}</span>
                  </p>
                </td>
                <td class="px-1 py-2">
                  <select v-model="d.category" :disabled="Boolean(d.linkedSku)" class="rounded-lg border bg-gray-900 px-2 py-1 text-white" :class="d.selected && !d.category ? 'border-amber-400' : 'border-gray-800'">
                    <option value="">{{ es ? '— Elegir —' : '— Pick —' }}</option>
                    <option v-for="c in categories" :key="c.id" :value="c.id">{{ es ? c.name_es : c.name_en }}</option>
                  </select>
                </td>
                <td class="px-1 py-2"><input v-model="d.brand" :disabled="Boolean(d.linkedSku)" class="w-28 rounded-lg border border-gray-800 bg-gray-900 px-2 py-1 text-white"></td>
                <td class="px-1 py-2"><input v-model="d.size" :disabled="Boolean(d.linkedSku)" maxlength="10" class="w-20 rounded-lg border border-gray-800 bg-gray-900 px-2 py-1 text-white"></td>
                <td class="px-1 py-2 text-right">
                  <input
                    :value="d.units"
                    type="number"
                    min="1"
                    step="1"
                    :disabled="Boolean(d.linkedSku)"
                    :aria-label="es ? 'Piezas por paquete' : 'Pieces per pack'"
                    class="w-16 rounded-lg border bg-gray-900 px-2 py-1 text-right font-mono text-white"
                    :class="d.units > 1 ? 'border-sky-400' : 'border-gray-800'"
                    @change="setUnits(d, ($event.target as HTMLInputElement).value)"
                  >
                </td>
                <td class="px-1 py-2 text-right font-mono text-amber-200">
                  {{ money(costPer(d)) }}
                  <p v-if="d.units > 1" class="text-[10px] text-gray-500">{{ money(d.item.unitCost) }} ÷ {{ d.units }}</p>
                </td>
                <td class="px-1 py-2 text-right">
                  <input v-model.number="d.price" type="number" min="0" :disabled="Boolean(d.linkedSku)" class="w-24 rounded-lg border bg-gray-900 px-2 py-1 text-right font-mono text-gold-400" :class="d.selected && !d.price ? 'border-amber-400' : 'border-gray-800'">
                </td>
                <td class="px-1 py-2 text-right font-mono text-gray-300">{{ markup(d) }}</td>
                <td class="px-1 py-2 text-right">
                  <input v-model.number="d.stock" type="number" min="0" :disabled="Boolean(d.linkedSku)" class="w-16 rounded-lg border border-gray-800 bg-gray-900 px-2 py-1 text-right font-mono text-white">
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="space-y-2 border-t border-gray-800 px-5 py-4">
          <div v-if="result" role="status" class="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">
            {{ es
              ? `Listo: ${result.count} producto(s) creados en la tienda (#${result.first}–#${result.last}). Agrégales fotos en Skateshop.`
              : `Done: ${result.count} product(s) created in the shop (#${result.first}–#${result.last}). Add photos in Skateshop.` }}
            <span v-if="!result.costsSaved"> {{ es ? 'El precio de mayoreo no se guardó.' : 'The wholesale price was not saved.' }}</span>
            <span v-if="!result.linksSaved"> {{ es ? 'No se guardó el vínculo con el Inventario (corre la migración).' : 'The link to Inventario was not saved (run the migration).' }}</span>
            <NuxtLink to="/member/admin/skate-products" class="ml-1 font-bold underline">{{ es ? 'Ver en Skateshop' : 'Open Skateshop' }}</NuxtLink>
          </div>
          <p v-if="error" class="rounded-xl border border-red-400/40 bg-red-400/10 px-3 py-2 text-sm text-red-200">{{ error }}</p>
          <ul v-if="problems.length" class="text-xs text-amber-200">
            <li v-for="p in problems.slice(0, 4)" :key="p">· {{ p }}</li>
            <li v-if="problems.length > 4">· {{ es ? `y ${problems.length - 4} más` : `and ${problems.length - 4} more` }}</li>
          </ul>
          <div class="flex flex-wrap items-center justify-between gap-3">
            <label class="flex items-center gap-2 text-sm text-gray-300">
              <input v-model="visible" type="checkbox" class="accent-gold-400">
              {{ es ? 'Visible al público en /skateshop' : 'Visible to the public on /skateshop' }}
            </label>
            <button
              type="button"
              class="rounded-xl bg-gold-400 px-5 py-3 text-sm font-black text-black hover:bg-gold-300 disabled:cursor-not-allowed disabled:opacity-40"
              :disabled="saving || !chosen.length || problems.length > 0"
              @click="addToShop"
            >
              {{ saving
                ? (es ? 'Creando…' : 'Creating…')
                : (es ? `Pasar ${chosen.length} producto(s) a la tienda` : `Move ${chosen.length} product(s) to the shop`) }}
            </button>
          </div>
          <p class="text-[11px] text-gray-500">
            {{ es
              ? 'Se crean con el precio, stock, proveedor y precio de mayoreo del Inventario, y "Pedido / ID" en Comentarios. Si compraste en paquete, pon las piezas por paquete: el costo se divide y el stock se multiplica. Las fotos se agregan después en Skateshop. El Excel de Drive no cambia.'
              : 'Created with the Inventario price, stock, supplier and wholesale cost, and "Pedido / ID" in Comentarios. Add photos later in Skateshop. The Drive sheet does not change.' }}
          </p>
        </div>
      </div>
    </div>
  </Teleport>
</template>
