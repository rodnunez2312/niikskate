<script setup lang="ts">
import type { ProductCategory } from '~/types'
import { SHOP_SORT_OPTIONS, shopCategoryLabel, type ShopSort } from '~/utils/shopCatalog'

export type SubcategoryPill = {
  id: ProductCategory
  count: number
}

const props = defineProps<{
  pills: SubcategoryPill[]
  selected: ProductCategory[]
  sort: ShopSort
  /** While searching the whole shop the pills do not apply; sort (and the trailing slot) stay. */
  hidePills?: boolean
  /** Admin catalogue sits on a dark page: light text for the label and the clear link. */
  onDark?: boolean
}>()

const emit = defineEmits<{
  toggle: [id: ProductCategory]
  clear: []
  'update:sort': [value: ShopSort]
}>()

const { language } = useI18n()
const es = computed(() => language.value === 'es')

function label(id: ProductCategory) {
  return shopCategoryLabel(id, es.value)
}

const isOn = (id: ProductCategory) => props.selected.includes(id)

/**
 * Phones: at most two rows that scroll sideways together, 4 equal pills visible per row
 * (long names get "…"). Up to 4 pills use a single row.
 * From sm up the row wrappers use display:contents, so all pills sit in ONE row that scrolls sideways.
 */
const PILLS_PER_ROW = 4
const PILL_GAP = 8 // matches gap-2

const pillRows = computed(() => {
  if (props.pills.length <= PILLS_PER_ROW) return [props.pills]
  const half = Math.ceil(props.pills.length / 2)
  return [props.pills.slice(0, half), props.pills.slice(half)]
})

const hasActive = computed(() => props.selected.length > 0 || props.sort !== 'featured')

// Sideways scrolling on phones: no scrollbar, just soft arrows that show only when there is more.
const scroller = ref<HTMLElement | null>(null)
const canLeft = ref(false)
const canRight = ref(false)
/** Phone pill width so exactly 4 fill the row; 0 until measured (then pills size to content). */
const pillWidth = ref(0)

function updateArrows() {
  const el = scroller.value
  if (!el) {
    canLeft.value = canRight.value = false
    return
  }
  pillWidth.value = Math.max(0, Math.floor((el.clientWidth - PILL_GAP * (PILLS_PER_ROW - 1)) / PILLS_PER_ROW))
  canLeft.value = el.scrollLeft > 4
  canRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 4
}

/** Phones: one tap = one page of 4 pills. Laptop (one row, natural widths): most of the visible row. */
function scrollPills(direction: 1 | -1) {
  const el = scroller.value
  if (!el) return
  const phone = typeof window !== 'undefined' && window.matchMedia('(max-width: 639.98px)').matches
  const page = phone && pillWidth.value ? (pillWidth.value + PILL_GAP) * PILLS_PER_ROW : el.clientWidth * 0.7
  el.scrollBy({ left: direction * page, behavior: 'smooth' })
}

let resizeObserver: ResizeObserver | null = null
onMounted(() => {
  updateArrows()
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(updateArrows)
    if (scroller.value) resizeObserver.observe(scroller.value)
  }
})
onBeforeUnmount(() => resizeObserver?.disconnect())

// Pills change (other tile, search hides them) → re-measure after the DOM updates.
watch(() => [props.pills, props.hidePills, hasActive.value], async () => {
  await nextTick()
  if (resizeObserver && scroller.value) resizeObserver.observe(scroller.value)
  updateArrows()
  void fitLabels()
})

/**
 * Phones: a name that does not fit its pill first drops one text size (11px → 10px);
 * only if it still does not fit does CSS truncate it with "…".
 * Measured at the normal size each time the pill width, the pills or the selection change.
 */
const shrunk = ref<Set<string>>(new Set())
let fitRun = 0

async function fitLabels() {
  const el = scroller.value
  if (!el) return
  const run = ++fitRun
  shrunk.value = new Set()
  await nextTick()
  if (run !== fitRun) return
  const over = new Set<string>()
  el.querySelectorAll<HTMLElement>('[data-pill-label]').forEach((span) => {
    if (span.scrollWidth > span.clientWidth + 1) over.add(span.dataset.pillLabel || '')
  })
  shrunk.value = over
}

watch(pillWidth, () => void fitLabels())
watch(() => props.selected.join(','), () => void fitLabels())
onMounted(() => void fitLabels())
</script>

<template>
  <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
    <div v-if="!hidePills" class="relative min-w-0 sm:flex-1">
    <div
      ref="scroller"
      class="pill-scroll min-w-0 overflow-x-auto snap-x snap-mandatory"
      :style="pillWidth ? { '--pill-w': `${pillWidth}px` } : undefined"
      role="group"
      :aria-label="es ? 'Filtrar por subcategoría' : 'Filter by subcategory'"
      @scroll.passive="updateArrows"
    >
      <div class="flex w-max flex-col gap-2 sm:flex-row sm:items-center">
      <div v-for="(row, rowIndex) in pillRows" :key="rowIndex" class="flex items-center gap-2 sm:contents">
      <button
        v-for="pill in row"
        :key="pill.id"
        type="button"
        class="pill inline-flex shrink-0 snap-start items-center justify-center gap-1 whitespace-nowrap rounded-full border px-2 py-1.5 text-[11px] font-bold uppercase tracking-normal transition-colors sm:tracking-wide sm:justify-start sm:gap-1.5 sm:px-3.5 sm:text-xs"
        :class="
          isOn(pill.id)
            ? 'border-charcoal bg-charcoal text-acid'
            : 'border-charcoal/15 bg-white text-charcoal hover:border-charcoal/50'
        "
        :title="`${label(pill.id)} (${pill.count})`"
        :aria-pressed="isOn(pill.id)"
        @click="emit('toggle', pill.id)"
      >
        <!-- The name gives way ("…") so the count and ✕ always stay visible. -->
        <span
          class="min-w-0 truncate"
          :class="shrunk.has(pill.id) ? 'text-[10px]' : ''"
          :data-pill-label="pill.id"
        >{{ label(pill.id) }}</span>
        <span class="shrink-0 font-semibold" :class="isOn(pill.id) ? 'text-cream/60' : 'text-charcoal/40'">
          {{ pill.count }}
        </span>
        <svg
          v-if="isOn(pill.id)"
          class="w-3 h-3 -mr-0.5 shrink-0"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>

      <button
        v-if="hasActive && rowIndex === pillRows.length - 1"
        type="button"
        class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-bold underline underline-offset-4"
        :class="onDark ? 'text-acid hover:text-white' : 'text-charcoal/70 hover:text-charcoal'"
        @click="emit('clear')"
      >
        {{ es ? 'Quitar filtros' : 'Clear filters' }}
      </button>
      </div>
      </div>
    </div>

    <!-- Scroll arrows (phone and laptop): translucent, shown only when there is more that way. -->
    <Transition name="pill-arrow">
      <button
        v-if="canLeft"
        type="button"
        class="pill-arrow left-0"
        :class="onDark ? 'pill-arrow--dark' : ''"
        :aria-label="es ? 'Ver subcategorías anteriores' : 'Previous subcategories'"
        @click="scrollPills(-1)"
      >
        <svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" d="M15 19l-7-7 7-7" />
        </svg>
      </button>
    </Transition>
    <Transition name="pill-arrow">
      <button
        v-if="canRight"
        type="button"
        class="pill-arrow right-0"
        :class="onDark ? 'pill-arrow--dark' : ''"
        :aria-label="es ? 'Ver más subcategorías' : 'More subcategories'"
        @click="scrollPills(1)"
      >
        <svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7" />
        </svg>
      </button>
    </Transition>
    </div>

    <div class="flex shrink-0 items-center justify-between gap-2 sm:ml-auto sm:justify-end">
      <label
        class="inline-flex min-w-0 items-center gap-2 text-xs font-bold uppercase tracking-wide"
        :class="onDark ? 'text-white/70' : 'text-charcoal/60'"
      >
        {{ es ? 'Ordenar' : 'Sort' }}
        <select
          :value="sort"
          class="min-w-0 rounded-full border border-charcoal/15 bg-white py-1.5 pl-3 pr-8 text-xs font-bold normal-case tracking-normal text-charcoal focus:border-charcoal focus:outline-none"
          @change="emit('update:sort', ($event.target as HTMLSelectElement).value as ShopSort)"
        >
          <option v-for="opt in SHOP_SORT_OPTIONS" :key="opt.id" :value="opt.id">
            {{ es ? opt.label.es : opt.label.en }}
          </option>
        </select>
      </label>
      <slot name="trailing" />
    </div>
  </div>
</template>

<style scoped>
/* No scrollbar: the arrows (and swiping) do the job. */
.pill-scroll {
  scrollbar-width: none;
  -ms-overflow-style: none;
  -webkit-overflow-scrolling: touch;
}
.pill-scroll::-webkit-scrollbar {
  display: none;
}

/* Phones: every pill is a quarter of the row (minus gaps); from sm up they size to their text. */
@media (max-width: 639.98px) {
  .pill {
    width: var(--pill-w, auto);
  }
}

.pill-arrow {
  position: absolute;
  top: 50%;
  z-index: 10;
  display: flex;
  height: 2rem;
  width: 2rem;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  transform: translateY(-50%);
  color: #151515;
  background: rgb(255 255 255 / 0.55);
  border: 1px solid rgb(21 21 21 / 0.08);
  box-shadow: 0 2px 10px rgb(0 0 0 / 0.12);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  transition: background-color 0.15s ease;
}
.pill-arrow:active {
  background: rgb(255 255 255 / 0.85);
}
.pill-arrow--dark {
  color: #f5f5f5;
  background: rgb(21 21 21 / 0.55);
  border-color: rgb(255 255 255 / 0.12);
}

.pill-arrow-enter-active,
.pill-arrow-leave-active {
  transition: opacity 0.15s ease;
}
.pill-arrow-enter-from,
.pill-arrow-leave-to {
  opacity: 0;
}
</style>
