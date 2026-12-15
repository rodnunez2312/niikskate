<script setup lang="ts">
/**
 * "What if" for one inventory line: drag the markup (% Ganancia) and see the sale price and
 * the profit against that product's cost. Read-only: nothing is written back to the sheet.
 */
import type { InventoryItem } from '~/utils/inventory'

const props = defineProps<{ item: InventoryItem | null }>()
const emit = defineEmits<{ close: [] }>()

const { language } = useI18n()
const es = computed(() => language.value === 'es')

/** Percent, e.g. 70 for "sell at cost × 1.7". */
const markup = ref(0)
const MAX = computed(() => Math.max(200, Math.ceil(((props.item?.markup ?? 0) * 100 * 1.5) / 10) * 10))

const unitCost = computed(() => props.item?.unitCost ?? 0)
const shipping = computed(() => props.item?.shippingPerUnit ?? 0)
const costPerPiece = computed(() => unitCost.value + shipping.value)

/** The sheet's own markup, or the one implied by the price when the % cell is empty. */
const sheetMarkup = computed(() => {
  const item = props.item
  if (!item) return 0
  if (item.markup != null) return Math.round(item.markup * 100)
  if (item.price && unitCost.value) return Math.round((item.price / unitCost.value - 1) * 100)
  return 0
})

watch(() => props.item, () => {
  markup.value = sheetMarkup.value
}, { immediate: true })

/** As in the sheet: Precio Venta = Mayoreo × (1 + %), then rounded up to a price you can charge. */
const exactPrice = computed(() => unitCost.value * (1 + markup.value / 100))
const price = computed(() => Math.ceil(exactPrice.value / 10) * 10)
const profitPerPiece = computed(() => price.value - costPerPiece.value)
const margin = computed(() => (price.value ? profitPerPiece.value / price.value : null))

const currentPrice = computed(() => props.item?.price ?? null)
const currentProfit = computed(() => (currentPrice.value == null ? null : currentPrice.value - costPerPiece.value))

/** Price split into what it pays for, for the bar. */
const bar = computed(() => {
  const total = Math.max(price.value, costPerPiece.value, 1)
  return {
    cost: (unitCost.value / total) * 100,
    shipping: (shipping.value / total) * 100,
    profit: (Math.max(profitPerPiece.value, 0) / total) * 100,
  }
})

const money = (value: number | null) =>
  value == null ? '—' : new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 2 }).format(value)
const pct = (value: number | null) => (value == null || !Number.isFinite(value) ? '—' : `${Math.round(value * 100)}%`)
const pieces = (n: number) => `${n} ${es.value ? (n === 1 ? 'pieza' : 'piezas') : (n === 1 ? 'piece' : 'pieces')}`

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape' && props.item) emit('close')
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <Teleport to="body">
    <div
      v-if="item"
      class="fixed inset-0 z-[90] flex items-end sm:items-center justify-center bg-black/70 p-3 sm:p-4"
      @click.self="emit('close')"
    >
      <div
        role="dialog"
        aria-modal="true"
        :aria-label="es ? 'Simular % de ganancia' : 'Try a markup'"
        class="w-full max-w-lg max-h-[92vh] overflow-y-auto rounded-2xl border border-gray-700 bg-gray-950 text-white shadow-2xl"
      >
        <div class="flex items-start justify-between gap-3 border-b border-gray-800 px-5 py-4">
          <div class="min-w-0">
            <p class="text-[11px] font-bold uppercase tracking-wide text-gold-400">{{ es ? 'Simular ganancia %' : 'Try a markup' }}</p>
            <h2 class="mt-0.5 text-base font-bold leading-snug">
              {{ item.description || item.brand }}<span v-if="item.size" class="text-gray-500"> · {{ item.size }}</span>
            </h2>
            <p class="text-xs text-gray-500">{{ item.supplier }} · {{ item.brand }} · {{ item.order }}</p>
          </div>
          <button type="button" class="shrink-0 text-gray-400 hover:text-white" :aria-label="es ? 'Cerrar' : 'Close'" @click="emit('close')">
            <svg class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>

        <div v-if="!unitCost" class="p-5 text-sm text-gray-400">
          {{ es ? 'Este producto no tiene precio de mayoreo en el Excel, así que no hay costo contra el cual calcular.' : 'This product has no wholesale price in the sheet, so there is no cost to work from.' }}
        </div>

        <div v-else class="space-y-5 p-5">
          <div>
            <div class="flex items-end justify-between gap-3">
              <label for="markup-slider" class="text-sm text-gray-400">{{ es ? 'Ganancia %' : 'Markup %' }}</label>
              <div class="flex items-center gap-1">
                <input
                  v-model.number="markup"
                  type="number"
                  min="0"
                  :max="MAX"
                  step="1"
                  class="w-20 rounded-lg border border-gray-700 bg-gray-900 px-2 py-1 text-right text-2xl font-black text-white"
                  :aria-label="es ? 'Ganancia % exacta' : 'Exact markup %'"
                />
                <span class="text-2xl font-black text-gray-500">%</span>
              </div>
            </div>
            <input
              id="markup-slider"
              v-model.number="markup"
              type="range"
              min="0"
              :max="MAX"
              step="1"
              class="mt-3 w-full accent-gold-400"
            />
            <div class="mt-1 flex justify-between text-[11px] text-gray-600">
              <span>0%</span>
              <button
                v-if="markup !== sheetMarkup"
                type="button"
                class="font-semibold text-gray-400 hover:text-white"
                @click="markup = sheetMarkup"
              >
                {{ es ? `Volver al ${sheetMarkup}% del Excel` : `Back to the sheet's ${sheetMarkup}%` }}
              </button>
              <span>{{ MAX }}%</span>
            </div>
          </div>

          <div class="grid grid-cols-2 gap-3">
            <div class="rounded-xl border border-gray-800 bg-gray-900 px-3 py-2.5">
              <p class="text-[11px] font-bold uppercase tracking-wide text-gray-500">{{ es ? 'Precio de venta' : 'Sale price' }}</p>
              <p class="mt-0.5 text-2xl font-black text-gold-400">{{ money(price) }}</p>
              <p class="text-[11px] text-gray-500">{{ money(exactPrice) }} {{ es ? 'redondeado a 10' : 'rounded up to 10' }}</p>
            </div>
            <div class="rounded-xl border border-gray-800 bg-gray-900 px-3 py-2.5">
              <p class="text-[11px] font-bold uppercase tracking-wide text-gray-500">{{ es ? 'Ganancia por pieza' : 'Profit per piece' }}</p>
              <p class="mt-0.5 text-2xl font-black" :class="profitPerPiece >= 0 ? 'text-emerald-300' : 'text-red-300'">{{ money(profitPerPiece) }}</p>
              <p class="text-[11px] text-gray-500">{{ pct(margin) }} {{ es ? 'del precio' : 'of the price' }}</p>
            </div>
          </div>

          <div>
            <div class="flex h-3 overflow-hidden rounded-full bg-gray-800">
              <div class="bg-amber-300" :style="{ width: `${bar.cost}%` }" />
              <div class="bg-sky-400" :style="{ width: `${bar.shipping}%` }" />
              <div class="bg-emerald-400" :style="{ width: `${bar.profit}%` }" />
            </div>
            <div class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-400">
              <span><span class="mr-1 inline-block h-2 w-2 rounded-full bg-amber-300" />{{ es ? 'Mayoreo' : 'Wholesale' }} {{ money(unitCost) }}</span>
              <span v-if="shipping"><span class="mr-1 inline-block h-2 w-2 rounded-full bg-sky-400" />{{ es ? 'Envío' : 'Shipping' }} {{ money(shipping) }}</span>
              <span><span class="mr-1 inline-block h-2 w-2 rounded-full bg-emerald-400" />{{ es ? 'Ganancia' : 'Profit' }} {{ money(profitPerPiece) }}</span>
            </div>
          </div>

          <dl class="divide-y divide-gray-800 rounded-xl border border-gray-800 text-sm">
            <div class="flex justify-between gap-3 px-3 py-2">
              <dt class="text-gray-400">{{ es ? 'Costo por pieza' : 'Cost per piece' }}</dt>
              <dd class="font-mono">{{ money(costPerPiece) }}</dd>
            </div>
            <div v-if="item.stock > 0" class="flex justify-between gap-3 px-3 py-2">
              <dt class="text-gray-400">{{ es ? 'Ganancia con el stock que queda' : 'Profit on stock left' }} ({{ pieces(item.stock) }})</dt>
              <dd class="font-mono" :class="profitPerPiece >= 0 ? 'text-emerald-300' : 'text-red-300'">{{ money(profitPerPiece * item.stock) }}</dd>
            </div>
            <div class="flex justify-between gap-3 px-3 py-2">
              <dt class="text-gray-400">{{ es ? 'Ganancia si se venden todas' : 'Profit if all sell' }} ({{ pieces(item.pieces) }})</dt>
              <dd class="font-mono" :class="profitPerPiece >= 0 ? 'text-emerald-300' : 'text-red-300'">{{ money(profitPerPiece * item.pieces) }}</dd>
            </div>
            <div class="flex justify-between gap-3 px-3 py-2">
              <dt class="text-gray-400">{{ es ? 'Hoy en el Excel' : 'In the sheet today' }}</dt>
              <dd class="text-right font-mono text-gray-300">
                {{ money(currentPrice) }}
                <span class="text-gray-500">· {{ es ? 'ganas' : 'profit' }} {{ money(currentProfit) }}</span>
                <span
                  v-if="currentProfit != null && price !== currentPrice"
                  class="ml-1"
                  :class="profitPerPiece - currentProfit >= 0 ? 'text-emerald-300' : 'text-red-300'"
                >
                  ({{ profitPerPiece - currentProfit >= 0 ? '+' : '' }}{{ money(profitPerPiece - currentProfit) }})
                </span>
              </dd>
            </div>
          </dl>

          <p class="text-[11px] text-gray-600">
            {{ es
              ? 'Solo es una simulación: para cambiar el precio, edítalo en el Excel de Drive.'
              : 'This is only a simulation: to change the price, edit it in the Drive sheet.' }}
          </p>
        </div>
      </div>
    </div>
  </Teleport>
</template>
