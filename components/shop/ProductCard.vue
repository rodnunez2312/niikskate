<script setup lang="ts">
import type { Product, ProductCategory } from '~/types'
import { groupForProductCategory, productImageUrl, productSizeLabel, shopCategoryLabel } from '~/utils/shopCatalog'

const props = defineProps<{
  product: Product
  justAdded?: boolean
  /** Featured cards get a badge and skip the details drawer. */
  featured?: boolean
}>()

const emit = defineEmits<{ add: [product: Product] }>()

const { formatPrice, language } = useI18n()
const es = computed(() => language.value === 'es')

const detailsOpen = ref(false)

const image = computed(() => productImageUrl(props.product))
const group = computed(() => groupForProductCategory(props.product.category))
const soldOut = computed(() => props.product.stock_quantity === 0 && !props.product.is_service)
const onSale = computed(
  () => Boolean(props.product.sale_price) && Number(props.product.sale_price) < Number(props.product.price),
)
const price = computed(() => formatPrice(props.product.sale_price || props.product.price))

const CATEGORY_PILL: Record<ProductCategory, string> = {
  tablas: 'bg-sky-500/15 text-sky-900',
  llantas: 'bg-violet-500/15 text-violet-900',
  hardware: 'bg-amber-500/15 text-amber-950',
  lijas: 'bg-orange-500/15 text-orange-950',
  protecciones: 'bg-emerald-500/15 text-emerald-950',
  cascos: 'bg-rose-500/15 text-rose-950',
  merch: 'bg-fuchsia-500/15 text-fuchsia-950',
  ramps: 'bg-teal-500/15 text-teal-950',
}

const categoryLabel = computed(() => shopCategoryLabel(props.product.category, es.value))

const categoryPillClass = computed(
  () => CATEGORY_PILL[props.product.category as ProductCategory] || 'bg-charcoal/10 text-charcoal',
)

const sizeLabel = computed(() => productSizeLabel(props.product.size, es.value))
</script>

<template>
  <article
    class="group card-lift h-full rounded-2xl border border-charcoal/10 bg-white overflow-hidden flex flex-col text-charcoal"
  >
    <NuxtLink :to="`/shop/${product.id}`" class="relative aspect-square bg-white overflow-hidden block">
      <img
        v-if="image"
        :src="image"
        :alt="product.name"
        loading="lazy"
        class="w-full h-full object-contain p-4 transition-transform duration-500 group-hover:scale-105"
      />
      <div v-else class="w-full h-full flex items-center justify-center px-4 bg-cream-50">
        <span class="text-sm font-semibold text-center text-charcoal/50 uppercase tracking-wide">{{ product.name }}</span>
      </div>
      <span
        v-if="featured"
        class="absolute top-3 left-3 rounded-full bg-acid px-2.5 py-1 text-[10px] font-black uppercase tracking-wide text-charcoal"
      >
        {{ es ? 'Destacado' : 'Featured' }}
      </span>
      <span
        v-else-if="onSale"
        class="absolute top-3 left-3 rounded-full bg-charcoal px-2.5 py-1 text-[10px] font-black uppercase tracking-wide text-acid"
      >
        {{ es ? 'Oferta' : 'Sale' }}
      </span>
      <span
        v-if="soldOut"
        class="absolute inset-0 bg-charcoal/60 flex items-center justify-center text-sm font-bold text-cream"
      >
        {{ es ? 'Agotado' : 'Out of stock' }}
      </span>
    </NuxtLink>

    <div class="p-3 sm:p-5 flex flex-col flex-1 border-t border-charcoal/10">
      <p v-if="product.brand" class="text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.12em] sm:tracking-[0.16em] truncate text-sage-700 mb-1">
        {{ product.brand }}
      </p>
      <!-- Small on phones so names fit two-up cards; full size from sm. -->
      <h3 class="font-display text-[13px] leading-tight tracking-normal sm:text-lg sm:leading-snug sm:tracking-wide font-black uppercase line-clamp-2 break-words">
        <NuxtLink :to="`/shop/${product.id}`" class="hover:underline underline-offset-4">{{ product.name }}</NuxtLink>
      </h3>

      <div class="mt-2 flex items-center justify-between gap-2">
        <p class="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <span class="text-base sm:text-lg font-black">
            {{ product.requires_quote ? (es ? 'Cotizar' : 'Quote') : price }}
          </span>
          <span v-if="onSale && !product.requires_quote" class="text-sm text-charcoal/40 line-through">
            {{ formatPrice(product.price) }}
          </span>
        </p>
        <ShopShareButton
          :product-id="product.id"
          :name="product.name"
          :price-label="product.requires_quote ? undefined : price"
        />
      </div>

      <div v-if="featured" class="mt-3 flex flex-wrap items-center gap-1.5 border-t border-charcoal/10 py-2.5">
        <span
          class="rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide"
          :class="categoryPillClass"
        >
          {{ categoryLabel }}
        </span>
        <span
          v-if="sizeLabel"
          class="max-w-full truncate rounded-full bg-charcoal/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-charcoal"
          :title="sizeLabel"
        >
          {{ sizeLabel }}
        </span>
      </div>

      <template v-if="!featured">
        <button
          type="button"
          class="mt-3 w-full flex items-center justify-between py-2.5 border-t border-charcoal/10 text-left"
          :aria-expanded="detailsOpen"
          @click="detailsOpen = !detailsOpen"
        >
          <span class="flex flex-wrap items-center gap-x-2 gap-y-1.5 min-w-0">
            <span class="text-sm font-semibold">{{ es ? 'Detalles' : 'Details' }}</span>
            <span
              class="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide"
              :class="categoryPillClass"
            >
              {{ categoryLabel }}
            </span>
            <span
              v-if="sizeLabel"
              class="max-w-full truncate rounded-full bg-charcoal/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-charcoal"
              :title="sizeLabel"
            >
              {{ sizeLabel }}
            </span>
          </span>
          <span class="shrink-0 text-lg leading-none w-5 text-center" aria-hidden="true">{{ detailsOpen ? '−' : '+' }}</span>
        </button>
        <div v-show="detailsOpen" class="pb-3 text-sm text-charcoal/70 space-y-1">
          <p v-if="product.size">
            <span class="text-charcoal/50">{{ es ? 'Tamaño' : 'Size' }}:</span> {{ product.size }}
          </p>
          <p v-if="group">
            <span class="text-charcoal/50">{{ es ? 'Tipo' : 'Type' }}:</span>
            {{ es ? group.title.es : group.title.en }}
          </p>
          <p class="leading-relaxed">
            {{ product.description || (es ? 'Sin descripción adicional.' : 'No extra description.') }}
          </p>
        </div>
      </template>

      <!-- mt-auto keeps every card's button on the same line, whatever the title length. -->
      <div class="mt-auto pt-4">
        <NuxtLink
          v-if="product.requires_quote"
          :to="`/shop/${product.id}`"
          class="w-full inline-flex items-center justify-center gap-2 px-2 sm:px-4 py-2.5 sm:py-3.5 rounded-full border-2 border-charcoal font-black text-xs sm:text-sm uppercase tracking-wide hover:bg-charcoal hover:text-cream transition-colors"
        >
          {{ es ? 'Pedir cotización' : 'Request quote' }}
        </NuxtLink>
        <button
          v-else-if="!soldOut"
          type="button"
          class="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 sm:py-3.5 rounded-full font-black text-sm uppercase tracking-wide transition-colors"
          :class="justAdded ? 'bg-charcoal text-acid' : 'bg-acid text-charcoal hover:bg-acid-300'"
          :aria-label="justAdded ? (es ? 'Agregado' : 'Added') : (es ? 'Agregar al carrito' : 'Add to cart')"
          :title="justAdded ? (es ? 'Agregado' : 'Added') : (es ? 'Agregar al carrito' : 'Add to cart')"
          @click="emit('add', product)"
        >
          <svg v-if="justAdded" class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7" />
          </svg>
          <!-- Shopping cart with a plus in the basket -->
          <svg v-else class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" d="M2.5 3.5h2l2.4 11.2a1 1 0 001 .8h9.7a1 1 0 001-.76L20.5 7H5.6" />
            <circle cx="9" cy="19.5" r="1.3" />
            <circle cx="17" cy="19.5" r="1.3" />
            <path stroke-linecap="round" d="M13 8.6v4.8M10.6 11h4.8" />
          </svg>
        </button>
        <button
          v-else
          type="button"
          disabled
          class="w-full px-2 sm:px-4 py-2.5 sm:py-3.5 rounded-full bg-cream-200 text-charcoal/40 font-black text-xs sm:text-sm uppercase cursor-not-allowed"
        >
          {{ es ? 'Agotado' : 'Out of stock' }}
        </button>
      </div>
    </div>
  </article>
</template>
