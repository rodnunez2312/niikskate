<script setup lang="ts">
import { SHOP_GROUPS, type ShopGroupId } from '~/utils/shopCatalog'

const props = defineProps<{
  selectedFilter: ShopGroupId | null
  showAllActive: boolean
  /** Admin-only tile: shoppers pick brands from the carousel instead. */
  showBrands?: boolean
  brandsActive?: boolean
}>()

const emit = defineEmits<{
  all: []
  filter: [id: ShopGroupId]
  brands: []
}>()

const { language } = useI18n()
const es = computed(() => language.value === 'es')

function isSelected(id: ShopGroupId) {
  return !props.brandsActive && props.selectedFilter === id
}

const tileClass = (active: boolean) =>
  active
    ? 'border-charcoal ring-2 ring-acid text-charcoal'
    : 'border-charcoal/15 text-charcoal hover:border-charcoal/50'

// Tile art comes from each main category's icon (admin → Categorías). The artwork sits on
// white, same as the tile, so the border and ring show the selection, not a tint.
</script>

<template>
  <div
    class="flex flex-nowrap justify-center gap-2 sm:gap-3"
  >
    <button
      type="button"
      class="flex-1 min-w-0 max-w-[5.5rem] sm:flex-none sm:w-24 sm:max-w-none aspect-square rounded-xl border bg-white flex flex-col items-center justify-center px-1 transition-colors"
      :class="tileClass(showAllActive)"
      :aria-pressed="showAllActive"
      @click="emit('all')"
    >
      <svg class="w-5 h-5 sm:w-7 sm:h-7" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <rect x="3" y="3" width="7.5" height="7.5" rx="1" />
        <rect x="13.5" y="3" width="7.5" height="7.5" rx="1" />
        <rect x="3" y="13.5" width="7.5" height="7.5" rx="1" />
        <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1" />
      </svg>
      <span class="mt-1.5 mb-1 w-6 sm:w-8 border-t border-current opacity-40" />
      <span class="text-[8px] sm:text-[10px] font-bold uppercase tracking-wide leading-none">
        {{ es ? 'Todo' : 'All' }}
      </span>
    </button>

    <button
      v-for="group in SHOP_GROUPS"
      :key="group.id"
      type="button"
      class="flex-1 min-w-0 max-w-[5.5rem] sm:flex-none sm:w-24 sm:max-w-none aspect-square rounded-xl border bg-white flex flex-col items-center justify-center px-1 transition-colors"
      :class="tileClass(isSelected(group.id))"
      :aria-pressed="isSelected(group.id)"
      @click="emit('filter', group.id)"
    >
      <img
        v-if="group.iconUrl"
        :src="group.iconUrl"
        alt=""
        aria-hidden="true"
        class="h-7 sm:h-9 w-auto max-w-full object-contain"
      />
      <!-- No icon uploaded yet: generic tag -->
      <svg v-else class="h-6 w-6 sm:h-8 sm:w-8" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24" aria-hidden="true">
        <path stroke-linejoin="round" d="M3 12.6V4.5A1.5 1.5 0 014.5 3h8.1a1.5 1.5 0 011.06.44l7 7a1.5 1.5 0 010 2.12l-8.1 8.1a1.5 1.5 0 01-2.12 0l-7-7A1.5 1.5 0 013 12.6z" />
        <circle cx="8" cy="8" r="1.5" />
      </svg>

      <span class="mt-1.5 mb-1 w-6 sm:w-8 border-t border-current opacity-40" />
      <span class="text-[7px] sm:text-[10px] font-bold uppercase tracking-wide leading-tight text-center px-0.5">
        {{ es ? group.label.es : group.label.en }}
      </span>
    </button>

    <button
      v-if="showBrands"
      type="button"
      class="flex-1 min-w-0 max-w-[5.5rem] sm:flex-none sm:w-24 sm:max-w-none aspect-square rounded-xl border bg-white flex flex-col items-center justify-center px-1 transition-colors"
      :class="tileClass(Boolean(brandsActive))"
      :aria-pressed="Boolean(brandsActive)"
      @click="emit('brands')"
    >
      <svg class="w-5 h-5 sm:w-7 sm:h-7" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M4.5 6.5h9.2l1.8 2.2H19.5v9.8H4.5V6.5zm2 2v8h11v-5.8h-3.3l-1.8-2.2H6.5z" />
        <circle cx="9" cy="13.5" r="1.2" />
      </svg>
      <span class="mt-1.5 mb-1 w-6 sm:w-8 border-t border-current opacity-40" />
      <span class="text-[7px] sm:text-[10px] font-bold uppercase tracking-wide leading-tight text-center px-0.5">
        {{ es ? 'Marcas' : 'Brands' }}
      </span>
    </button>

  </div>
</template>
