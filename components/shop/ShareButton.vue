<script setup lang="ts">
/**
 * Share a product: WhatsApp, Facebook, Instagram (no web share URL exists, so it uses the
 * phone's share sheet or copies the link), copy link, and the device's own share sheet.
 */
const props = defineProps<{
  productId: string
  name: string
  /** Already formatted, e.g. "$480 MXN". */
  priceLabel?: string
  /** Dark circle for use on dark surfaces. */
  dark?: boolean
}>()

const { language } = useI18n()
const es = computed(() => language.value === 'es')

const open = ref(false)
const copied = ref(false)
const root = ref<HTMLElement | null>(null)
const canNativeShare = ref(false)

onMounted(() => {
  canNativeShare.value = typeof navigator !== 'undefined' && typeof navigator.share === 'function'
  document.addEventListener('click', onOutside, true)
})
onBeforeUnmount(() => document.removeEventListener('click', onOutside, true))

function onOutside(event: MouseEvent) {
  if (open.value && root.value && !root.value.contains(event.target as Node)) open.value = false
}

const url = computed(() => {
  const origin = import.meta.client ? window.location.origin : ''
  return `${origin}/shop/${props.productId}`
})

const message = computed(() => {
  const price = props.priceLabel ? ` — ${props.priceLabel}` : ''
  return es.value
    ? `Mira esto en NiikSkate: ${props.name}${price}`
    : `Check this out at NiikSkate: ${props.name}${price}`
})

const whatsappHref = computed(() => `https://wa.me/?text=${encodeURIComponent(`${message.value}\n${url.value}`)}`)
const facebookHref = computed(() => `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url.value)}`)

async function nativeShare() {
  try {
    await navigator.share({ title: props.name, text: message.value, url: url.value })
    open.value = false
    return true
  } catch {
    // Cancelled by the user, or not allowed here.
    return false
  }
}

async function copyLink() {
  try {
    await navigator.clipboard.writeText(url.value)
  } catch {
    // Clipboard blocked (http, old browser): fall back to a prompt the user can copy from.
    prompt(es.value ? 'Copia el enlace:' : 'Copy the link:', url.value)
  }
  copied.value = true
  setTimeout(() => { copied.value = false }, 2000)
}

/** Instagram has no share link: the phone's share sheet lists it; otherwise copy for a DM or story. */
async function shareInstagram() {
  if (canNativeShare.value && await nativeShare()) return
  await copyLink()
}
</script>

<template>
  <div ref="root" class="relative shrink-0">
    <button
      type="button"
      class="w-9 h-9 rounded-full border flex items-center justify-center transition-colors"
      :class="dark
        ? 'border-cream/30 text-cream hover:bg-cream hover:text-charcoal'
        : 'border-charcoal/15 bg-white text-charcoal hover:border-charcoal hover:bg-charcoal hover:text-acid'"
      :aria-label="es ? 'Compartir' : 'Share'"
      :title="es ? 'Compartir' : 'Share'"
      :aria-expanded="open"
      @click.stop.prevent="open = !open"
    >
      <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="18" cy="5" r="2.5" />
        <circle cx="6" cy="12" r="2.5" />
        <circle cx="18" cy="19" r="2.5" />
        <path stroke-linecap="round" d="M8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4" />
      </svg>
    </button>

    <div
      v-if="open"
      class="absolute right-0 bottom-full z-30 mb-2 w-48 overflow-hidden rounded-xl border border-charcoal/10 bg-white py-1 text-sm text-charcoal shadow-xl"
      role="menu"
    >
      <a
        :href="whatsappHref"
        target="_blank"
        rel="noopener"
        class="flex items-center gap-2.5 px-3 py-2 hover:bg-cream-100"
        role="menuitem"
        @click="open = false"
      >
        <svg class="w-4 h-4 text-[#25D366]" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M12 2a10 10 0 00-8.6 15.1L2 22l5-1.3A10 10 0 1012 2zm0 18.2c-1.5 0-3-.4-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1112 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 01-3.3-2.9c-.2-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5c-.2 0-.4.1-.7.3-.2.3-.9.9-.9 2.2s.9 2.5 1 2.7c.1.2 1.8 2.8 4.4 3.9 1.6.7 2.3.8 3.1.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.6-.3z" />
        </svg>
        WhatsApp
      </a>
      <a
        :href="facebookHref"
        target="_blank"
        rel="noopener"
        class="flex items-center gap-2.5 px-3 py-2 hover:bg-cream-100"
        role="menuitem"
        @click="open = false"
      >
        <svg class="w-4 h-4 text-[#1877F2]" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M22 12a10 10 0 10-11.6 9.9v-7H7.9V12h2.5V9.8c0-2.5 1.5-3.9 3.8-3.9 1.1 0 2.2.2 2.2.2v2.5h-1.3c-1.2 0-1.6.8-1.6 1.6V12h2.8l-.4 2.9h-2.3v7A10 10 0 0022 12z" />
        </svg>
        Facebook
      </a>
      <button
        type="button"
        class="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-cream-100"
        role="menuitem"
        @click="shareInstagram"
      >
        <svg class="w-4 h-4 text-[#E1306C]" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="5" />
          <circle cx="12" cy="12" r="4" />
          <circle cx="17.5" cy="6.5" r="0.8" fill="currentColor" stroke="none" />
        </svg>
        Instagram
      </button>
      <button
        type="button"
        class="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-cream-100"
        role="menuitem"
        @click="copyLink"
      >
        <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1" />
        </svg>
        {{ copied ? (es ? '¡Enlace copiado!' : 'Link copied!') : (es ? 'Copiar enlace' : 'Copy link') }}
      </button>
      <button
        v-if="canNativeShare"
        type="button"
        class="flex w-full items-center gap-2.5 border-t border-charcoal/10 px-3 py-2 text-left hover:bg-cream-100"
        role="menuitem"
        @click="nativeShare"
      >
        <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" d="M12 3v12M7 8l5-5 5 5M5 14v5a2 2 0 002 2h10a2 2 0 002-2v-5" />
        </svg>
        {{ es ? 'Más opciones…' : 'More options…' }}
      </button>
      <p v-if="copied" class="px-3 pb-2 text-[11px] text-charcoal/60">
        {{ es ? 'Pégalo en tu historia o DM de Instagram.' : 'Paste it in your Instagram story or DM.' }}
      </p>
    </div>
  </div>
</template>
