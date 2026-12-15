<script setup lang="ts">
/** Admin: every product our suppliers offer at wholesale (not stock), read live from the Google Sheet. */
import {
  catalogKey,
  matchesColumnQuery,
  matchesSupplierTypeFilter,
  supplierTypeGroups,
  type SupplierCatalogItem,
  type SupplierCatalogResponse,
} from '~/utils/supplierCatalog'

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
const items = ref<SupplierCatalogItem[]>([])
const fetchedAt = ref<string | null>(null)

const search = ref('')
/** One filter: '' (all), '<supplier>' or '<supplier>|<type>', keys from catalogKey. */
const filter = ref('')
type SortKey = 'supplier' | 'order' | 'sku' | 'brand' | 'type' | 'description' | 'size' | 'pieces' | 'wholesale' | 'comments' | 'notes'
const sortKey = ref<SortKey | null>(null)
const sortDir = ref<1 | -1>(1)

const money = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 2 })
const formatMoney = (value: number | null) => (value == null ? '—' : money.format(value))

const supplierGroups = computed(() => supplierTypeGroups(items.value))

const filtered = computed(() => {
  const words = catalogKey(search.value).split(/\s+/).filter(Boolean)
  const rows = items.value.filter((item) => {
    if (!matchesSupplierTypeFilter(filter.value, item)) return false
    for (const [key, query] of activeColumnFilters.value) {
      if (!matchesColumn(item, key, query)) return false
    }
    if (!words.length) return true
    const haystack = catalogKey([item.supplier, item.order, item.sku, item.brand, item.type, item.description, item.size, item.comments, item.notes].join(' '))
    return words.every(word => haystack.includes(word))
  })
  const key = sortKey.value
  if (!key) return rows
  const value = (item: SupplierCatalogItem) => item[key]
  return [...rows].sort((a, b) => {
    const x = value(a)
    const y = value(b)
    // Blanks always go last, whichever the direction.
    if (x == null || x === '') return y == null || y === '' ? 0 : 1
    if (y == null || y === '') return -1
    const order = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'es')
    return order * sortDir.value
  })
})

const supplierCount = computed(() => new Set(filtered.value.map(item => catalogKey(item.supplier)).filter(Boolean)).size)

const ALL_COLUMNS = computed((): Array<{ id: SortKey; label: string; numeric?: boolean; optional?: boolean }> => [
  { id: 'supplier', label: es.value ? 'Proveedor' : 'Supplier' },
  { id: 'order', label: es.value ? 'Pedido' : 'Order', optional: true },
  { id: 'sku', label: 'ID', optional: true },
  { id: 'brand', label: es.value ? 'Marca' : 'Brand' },
  { id: 'type', label: es.value ? 'Tipo' : 'Type' },
  { id: 'description', label: es.value ? 'Descripción' : 'Description' },
  { id: 'size', label: es.value ? 'Talla' : 'Size' },
  { id: 'pieces', label: es.value ? 'Piezas' : 'Pieces', numeric: true },
  { id: 'wholesale', label: es.value ? 'Mayoreo' : 'Wholesale', numeric: true },
  { id: 'comments', label: es.value ? 'Comentarios' : 'Comments' },
  { id: 'notes', label: es.value ? 'Notas' : 'Notes', optional: true },
])
/** Pedido, ID and Notas only show once the first tab has data in them. */
const COLUMNS = computed(() =>
  ALL_COLUMNS.value.filter(column => !column.optional || items.value.some(item => item[column.id] !== '' && item[column.id] != null)),
)

/** One box per column under the header. Text: contains. Numbers: also ">5", "<=100", "=0". */
const columnFilters = reactive<Partial<Record<SortKey, string>>>({})
const activeColumnFilters = computed(() =>
  (Object.entries(columnFilters) as Array<[SortKey, string]>).filter(([, value]) => value?.trim()),
)
function cellText(item: SupplierCatalogItem, key: SortKey) {
  const value = item[key]
  return value == null ? '' : String(value)
}
function matchesColumn(item: SupplierCatalogItem, key: SortKey, query: string) {
  const numeric = ALL_COLUMNS.value.find(column => column.id === key)?.numeric
  return numeric
    ? matchesColumnQuery(query, cellText(item, key), item[key] as number | null)
    : matchesColumnQuery(query, cellText(item, key))
}
const SUGGEST: SortKey[] = ['supplier', 'order', 'brand', 'type', 'size']
const suggestions = computed(() => {
  const out: Partial<Record<SortKey, string[]>> = {}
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

function sortBy(key: SortKey) {
  if (sortKey.value !== key) {
    sortKey.value = key
    sortDir.value = 1
  } else if (sortDir.value === 1) {
    sortDir.value = -1
  } else {
    sortKey.value = null
  }
}

function clearFilters() {
  search.value = ''
  filter.value = ''
  for (const key of Object.keys(columnFilters) as SortKey[]) delete columnFilters[key]
}

async function loadCatalog(refresh = false) {
  loading.value = true
  errorMessage.value = null
  try {
    const { data } = await client.auth.getSession()
    const token = data.session?.access_token
    if (!token) throw new Error(es.value ? 'Sesión expirada' : 'Session expired')
    const response = await $fetch<SupplierCatalogResponse>('/api/admin/supplier-catalog', {
      headers: { Authorization: `Bearer ${token}` },
      query: refresh ? { refresh: '1' } : undefined,
    })
    items.value = response.items
    fetchedAt.value = response.fetchedAt
  } catch (e: any) {
    errorMessage.value = e?.data?.message || e?.message || (es.value ? 'No se pudo cargar el catálogo' : 'Could not load the catalog')
  } finally {
    loading.value = false
  }
}

onMounted(async () => {
  if (!user.value) {
    await router.push('/auth/login?redirect=/member/admin/skate-catalog')
    return
  }
  const { data } = await client.from('profiles').select('role').eq('id', user.value.id).single()
  if ((data as { role?: string } | null)?.role !== 'admin') {
    await router.push('/member/staff/dashboard')
    return
  }
  ready.value = true
  await loadCatalog()
})

const updatedLabel = computed(() => {
  if (!fetchedAt.value) return ''
  const time = new Date(fetchedAt.value).toLocaleTimeString(es.value ? 'es-MX' : 'en-US', { hour: 'numeric', minute: '2-digit' })
  return es.value ? `Leído de Google Drive a las ${time}` : `Read from Google Drive at ${time}`
})
</script>

<template>
  <div v-if="ready" class="min-h-screen bg-black pb-16">
    <MemberStaffPageHeader
      :title="es ? 'Catálogo' : 'Catalog'"
      :subtitle="es ? 'Todo lo que ofrecen los proveedores a precio de mayoreo (no es inventario)' : 'Everything suppliers offer at wholesale (not stock)'"
    >
      <template #actions>
        <button
          type="button"
          class="px-4 py-2.5 rounded-xl border border-gray-700 text-sm font-semibold text-gray-200 disabled:opacity-50"
          :disabled="loading"
          @click="loadCatalog(true)"
        >
          {{ es ? 'Actualizar' : 'Refresh' }}
        </button>
      </template>
    </MemberStaffPageHeader>

    <div class="p-4 sm:p-6 max-w-7xl mx-auto space-y-4">
      <div class="flex flex-wrap items-center gap-2">
        <input
          v-model="search"
          type="search"
          :placeholder="es ? 'Buscar producto, marca, talla…' : 'Search product, brand, size…'"
          class="flex-1 min-w-[14rem] px-3 py-2 rounded-xl bg-gray-900 border border-gray-700 text-sm text-white placeholder-gray-500"
        />
        <select v-model="filter" class="px-3 py-2 rounded-xl bg-gray-900 border border-gray-700 text-sm text-white max-w-[16rem]">
          <option value="">{{ es ? 'Todos los proveedores' : 'All suppliers' }}</option>
          <optgroup v-for="group in supplierGroups" :key="group.key" :label="group.label">
            <option :value="group.key">{{ es ? 'Todo' : 'All' }} {{ group.label }} ({{ group.count }})</option>
            <option v-for="t in group.types" :key="t.key" :value="`${group.key}|${t.key}`">
              {{ t.label }} ({{ t.count }})
            </option>
          </optgroup>
        </select>
        <button
          v-if="search || filter || activeColumnFilters.length"
          type="button"
          class="px-3 py-2 rounded-xl text-sm font-semibold text-gray-400 hover:text-white"
          @click="clearFilters"
        >
          {{ es ? 'Limpiar' : 'Clear' }}
        </button>
      </div>

      <p v-if="!loading && items.length" class="text-xs text-gray-500">
        {{ filtered.length }} {{ es ? 'productos' : 'products' }} · {{ supplierCount }} {{ es ? 'proveedores' : 'suppliers' }}
        <span v-if="updatedLabel"> · {{ updatedLabel }}</span>
      </p>

      <p v-if="errorMessage" class="text-sm text-red-400">{{ errorMessage }}</p>

      <datalist v-for="key in SUGGEST" :id="`catalog-suggest-${key}`" :key="key">
        <option v-for="value in suggestions[key]" :key="value" :value="value" />
      </datalist>

      <div v-if="loading" class="flex justify-center py-16">
        <div class="w-8 h-8 border-2 border-gold-400 border-t-transparent rounded-full animate-spin" />
      </div>

      <p
        v-else-if="!filtered.length && !activeColumnFilters.length && !errorMessage"
        class="text-sm text-gray-500 py-12 text-center border border-dashed border-gray-800 rounded-2xl"
      >
        {{ es ? 'Ningún producto coincide con la búsqueda.' : 'No products match.' }}
      </p>

      <div v-else-if="filtered.length || activeColumnFilters.length" class="overflow-x-auto rounded-2xl border border-gray-800">
        <table class="w-full text-sm">
          <thead class="bg-gray-950 text-left">
            <tr>
              <th
                v-for="column in COLUMNS"
                :key="column.id"
                class="sticky top-0 bg-gray-950 px-3 py-2.5 border-b border-gray-800 whitespace-nowrap"
                :class="column.numeric ? 'text-right' : ''"
                :aria-sort="sortKey === column.id ? (sortDir === 1 ? 'ascending' : 'descending') : undefined"
              >
                <button
                  type="button"
                  class="text-[11px] font-bold uppercase tracking-wide text-gray-400 hover:text-white"
                  @click="sortBy(column.id)"
                >
                  {{ column.label }}
                  <span v-if="sortKey === column.id" aria-hidden="true">{{ sortDir === 1 ? '↑' : '↓' }}</span>
                </button>
              </th>
            </tr>
            <tr>
              <th v-for="column in COLUMNS" :key="`filter-${column.id}`" class="px-2 pb-2 border-b border-gray-800 font-normal">
                <input
                  v-model="columnFilters[column.id]"
                  type="search"
                  :list="SUGGEST.includes(column.id) ? `catalog-suggest-${column.id}` : undefined"
                  :placeholder="column.numeric ? '>0' : (es ? 'Filtrar' : 'Filter')"
                  :aria-label="`${es ? 'Filtrar' : 'Filter'} ${column.label}`"
                  class="w-full min-w-[4.5rem] px-2 py-1 rounded-lg bg-gray-900 border text-xs text-white placeholder-gray-600"
                  :class="[column.numeric ? 'text-right' : '', columnFilters[column.id]?.trim() ? 'border-gold-400' : 'border-gray-800']"
                />
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="item in filtered"
              :key="item.row"
              class="border-b border-gray-900 last:border-0 hover:bg-gray-900/60"
            >
              <td
                v-for="column in COLUMNS"
                :key="column.id"
                class="px-3 py-2"
                :class="{
                  'text-right font-mono whitespace-nowrap': column.numeric,
                  'text-amber-200': column.id === 'wholesale',
                  'text-gray-300': column.id === 'pieces',
                  'text-white min-w-[16rem]': column.id === 'description',
                  'text-xs text-gray-500 min-w-[12rem]': column.id === 'comments' || column.id === 'notes',
                  'font-mono text-xs text-gray-400 whitespace-nowrap': column.id === 'order' || column.id === 'sku',
                  'text-gray-300 whitespace-nowrap': column.id === 'supplier' || column.id === 'brand' || column.id === 'size',
                  'text-gray-400 whitespace-nowrap': column.id === 'type',
                }"
              >
                <template v-if="column.id === 'wholesale'">{{ formatMoney(item.wholesale) }}</template>
                <template v-else-if="column.id === 'comments' || column.id === 'notes'">{{ item[column.id] }}</template>
                <template v-else>{{ item[column.id] === '' || item[column.id] == null ? '—' : item[column.id] }}</template>
              </td>
            </tr>
            <tr v-if="!filtered.length">
              <td :colspan="COLUMNS.length" class="px-3 py-10 text-center text-sm text-gray-500">
                {{ es ? 'Ningún producto coincide con los filtros.' : 'No products match the filters.' }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>
