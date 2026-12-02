<script setup lang="ts">
/** Magnifier that opens into a search box. The page decides where it sits. */
const query = defineModel<string>({ required: true })
const open = defineModel<boolean>('open', { required: true })

const { language } = useI18n()
const es = computed(() => language.value === 'es')
const input = ref<HTMLInputElement | null>(null)

// Also runs when the page moves the control to a new spot while it is open.
onMounted(() => {
  if (open.value) input.value?.focus()
})

function toggle() {
  open.value = !open.value
  if (open.value) nextTick(() => input.value?.focus())
  else query.value = ''
}
</script>

<template>
  <div class="flex shrink-0 items-center gap-2">
    <Transition name="search-slide">
      <input
        v-if="open"
        ref="input"
        v-model="query"
        type="search"
        class="w-36 sm:w-56 px-3 py-1.5 rounded-full bg-white text-charcoal text-sm border border-charcoal/20 placeholder-charcoal/40 focus:outline-none focus:border-charcoal"
        :placeholder="es ? 'Buscar…' : 'Search…'"
        @keydown.escape="toggle"
      />
    </Transition>
    <button
      type="button"
      class="w-9 h-9 shrink-0 rounded-full border border-charcoal/20 bg-white text-charcoal flex items-center justify-center hover:border-charcoal hover:bg-charcoal hover:text-acid transition-colors"
      :aria-label="open ? (es ? 'Cerrar búsqueda' : 'Close search') : (es ? 'Buscar' : 'Search')"
      :aria-expanded="open"
      @click="toggle"
    >
      <svg v-if="!open" class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
      </svg>
      <svg v-else class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
      </svg>
    </button>
  </div>
</template>

<style scoped>
.search-slide-enter-active,
.search-slide-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.search-slide-enter-from,
.search-slide-leave-to {
  opacity: 0;
  transform: translateX(8px);
}
</style>
