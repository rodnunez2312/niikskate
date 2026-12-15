<script setup lang="ts">
/**
 * Ganancia % popup for one Inventario line or Skateshop product: drag the markup, see the sale
 * price and the profit against the cost, then "Aplicar" to save that price. The parent saves:
 * Inventario keeps it in the app (the Drive Excel is read-only), Skateshop changes the product.
 */
import { currentMarkupPercent, priceForMarkup, type MarkupTarget } from '~/utils/markupSimulator'

const props = defineProps<{
  target: MarkupTarget | null
  /** True while the parent saves a price or a cost. */
  saving?: boolean
  error?: string | null
  /** Skateshop: the wholesale cost can be typed here (it lives in the app, not in an Excel). */
  costEditable?: boolean
}>()
const emit = defineEmits<{
  close: []
  apply: [value: { price: number; markup: number }]
  /** Inventario: drop the app price and go back to the Excel's. */
  revert: []
  saveCost: [cost: number | null]
}>()

const { language } = useI18n()
const es = computed(() => language.value === 'es')

/** Percent, e.g. 70 for "sell at cost × 1.7". */
const markup = ref(0)
const current = computed(() => (props.target ? currentMarkupPercent(props.target) : 0))
const MAX = computed(() => Math.max(200, Math.ceil((current.value * 1.5) / 10) * 10))

const unitCost = computed(() => props.target?.unitCost ?? 0)
const shipping = computed(() => props.target?.shipping ?? 0)
const costPerPiece = computed(() => unitCost.value + shipping.value)

const costDraft = ref('')
watch(() => props.target, (target: MarkupTarget | null) => {
  markup.value = target ? currentMarkupPercent(target) : 0
  costDraft.value = target?.unitCost == null ? '' : String(target.unitCost)
}, { immediate: true })

const priced = computed(() => priceForMarkup(unitCost.value, markup.value))
const exactPrice = computed(() => priced.value.exact)
const price = computed(() => priced.value.price)
const profitPerPiece = computed(() => price.value - costPerPiece.value)
const margin = computed(() => (price.value ? profitPerPiece.value / price.value : null))

const currentPrice = computed(() => props.target?.price ?? null)
const currentProfit = computed(() => (currentPrice.value == null ? null : currentPrice.value - costPerPiece.value))

/** Nothing to save when the price and the % are what is already stored. */
const unchanged = computed(() => price.value === currentPrice.value && markup.value === current.value)

const costChanged = computed(() => {
  const typed = costDraft.value.trim() === '' ? null : Number(costDraft.value)
  return typed !== (props.target?.unitCost ?? null)
})

function saveCost() {
  const raw = costDraft.value.replace(/[^0-9.]/g, '')
  const value = raw === '' ? null : Number(raw)
  if (value != null && (!Number.isFinite(value) || value < 0)) return
  emit('saveCost', value)
}

/** Price split into what it pays for, for the bar. */
const bar = computed(() => {
  const total = Math.max(price.value, costPerPiece.value, 1)
  return {
    cost: (unitCost.value / total) * 100,
    shipping: (shipping.value / total) * 100,
    profit: (Math.max(profitPerPiece.value, 0) / total) * 100,
  }
})

const todayLabel = computed(() => {
  const source = props.target?.source
  if (source === 'app') return es.value ? 'Hoy en la app' : 'In the app today'
  if (source === 'shop') return es.value ? 'Hoy en la tienda' : 'In the shop today'
  return es.value ? 'Hoy en el Excel' : 'In the sheet today'
})

const applyNote = computed(() => {
  if (props.target?.source === 'shop') {
    return es.value
      ? 'Aplicar cambia el precio del producto en la tienda.'
      : 'Apply changes the product price in the shop.'
  }
  return es.value
    ? 'Aplicar guarda el precio en la app y actualiza la tabla. El Excel de Drive no cambia.'
    : 'Apply saves the price in the app and updates the table. The Drive sheet does not change.'
})

const money = (value: number | null | undefined) =>
  value == null ? '—' : new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 2 }).format(value)
const pct = (value: number | null) => (value == null || !Number.isFinite(value) ? '—' : `${Math.round(value * 100)}%`)
const pieces = (n: number) => `${n} ${es.value ? (n === 1 ? 'pieza' : 'piezas') : (n === 1 ? 'piece' : 'pieces')}`

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape' && props.target) emit('close')
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <Teleport to="body">
    <div
      v-if="target"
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
            <h2 class="mt-0.5 text-base font-bold leading-snug">{{ target.title }}</h2>
            <p v-if="target.subtitle" class="text-xs text-gray-500">{{ target.subtitle }}</p>
          </div>
          <button type="button" class="shrink-0 text-gray-400 hover:text-white" :aria-label="es ? 'Cerrar' : 'Close'" @click="emit('close')">
            <svg class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>

        <div v-if="costEditable" class="border-b border-gray-800 px-5 py-3">
          <label for="markup-cost" class="block text-xs text-gray-400">{{ es ? 'Precio mayoreo (costo por pieza)' : 'Wholesale price (cost per piece)' }}</label>
          <div class="mt-1 flex items-center gap-2">
            <span class="text-gray-500">$</span>
            <input
              id="markup-cost"
              v-model="costDraft"
              type="text"
              inputmode="decimal"
              class="w-32 rounded-lg border border-gray-700 bg-gray-900 px-2 py-1.5 text-right font-mono text-white"
              :placeholder="es ? 'costo' : 'cost'"
              @keydown.enter.prevent="costChanged && saveCost()"
            />
            <button
              v-if="costChanged"
              type="button"
              class="rounded-lg border border-gold-400 px-3 py-1.5 text-xs font-bold text-gold-400 hover:bg-gold-400/10 disabled:opacity-50"
              :disabled="saving"
              @click="saveCost"
            >
              {{ es ? 'Guardar costo' : 'Save cost' }}
            </button>
          </div>
        </div>

        <div v-if="!unitCost" class="p-5 text-sm text-gray-400">
          <template v-if="costEditable">
            {{ es ? 'Escribe el precio de mayoreo arriba para calcular la ganancia.' : 'Type the wholesale price above to work out the profit.' }}
          </template>
          <template v-else>
            {{ es ? 'Este producto no tiene precio de mayoreo en el Excel, así que no hay costo contra el cual calcular.' : 'This product has no wholesale price in the sheet, so there is no cost to work from.' }}
          </template>
          <p v-if="error" class="mt-3 text-sm text-red-300">{{ error }}</p>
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
                v-if="markup !== current"
                type="button"
                class="font-semibold text-gray-400 hover:text-white"
                @click="markup = current"
              >
                {{ es ? `Volver al ${current}% actual` : `Back to the current ${current}%` }}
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
            <div v-if="(target.stock ?? 0) > 0" class="flex justify-between gap-3 px-3 py-2">
              <dt class="text-gray-400">{{ es ? 'Ganancia con el stock que queda' : 'Profit on stock left' }} ({{ pieces(target.stock ?? 0) }})</dt>
              <dd class="font-mono" :class="profitPerPiece >= 0 ? 'text-emerald-300' : 'text-red-300'">{{ money(profitPerPiece * (target.stock ?? 0)) }}</dd>
            </div>
            <div v-if="target.pieces" class="flex justify-between gap-3 px-3 py-2">
              <dt class="text-gray-400">{{ es ? 'Ganancia si se venden todas' : 'Profit if all sell' }} ({{ pieces(target.pieces) }})</dt>
              <dd class="font-mono" :class="profitPerPiece >= 0 ? 'text-emerald-300' : 'text-red-300'">{{ money(profitPerPiece * target.pieces) }}</dd>
            </div>
            <div class="flex justify-between gap-3 px-3 py-2">
              <dt class="text-gray-400">{{ todayLabel }}</dt>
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
            <div v-if="target.source === 'app'" class="flex justify-between gap-3 px-3 py-2">
              <dt class="text-gray-400">{{ es ? 'En el Excel' : 'In the sheet' }}</dt>
              <dd class="text-right font-mono text-gray-500">{{ money(target.excelPrice) }} · {{ pct(target.excelMarkup ?? null) }}</dd>
            </div>
          </dl>

          <p v-if="error" class="rounded-lg border border-red-400/40 bg-red-400/10 px-3 py-2 text-sm text-red-200">{{ error }}</p>

          <div class="space-y-2">
            <button
              type="button"
              class="w-full rounded-xl bg-gold-400 px-4 py-3 text-sm font-black text-charcoal hover:bg-gold-300 disabled:cursor-not-allowed disabled:opacity-40"
              :disabled="saving || unchanged"
              @click="emit('apply', { price, markup })"
            >
              <template v-if="saving">{{ es ? 'Guardando…' : 'Saving…' }}</template>
              <template v-else-if="unchanged">{{ es ? `Ya está en ${money(price)} · ${markup}%` : `Already ${money(price)} · ${markup}%` }}</template>
              <template v-else>{{ es ? `Aplicar ${money(price)} · ${markup}%` : `Apply ${money(price)} · ${markup}%` }}</template>
            </button>
            <button
              v-if="target.source === 'app'"
              type="button"
              class="w-full rounded-xl border border-gray-700 px-4 py-2.5 text-sm font-semibold text-gray-300 hover:border-gray-500 hover:text-white disabled:opacity-40"
              :disabled="saving"
              @click="emit('revert')"
            >
              {{ es
                ? `Volver al precio del Excel (${money(target.excelPrice)} · ${pct(target.excelMarkup ?? null)})`
                : `Back to the sheet price (${money(target.excelPrice)} · ${pct(target.excelMarkup ?? null)})` }}
            </button>
            <p class="text-[11px] text-gray-500">{{ applyNote }}</p>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>
