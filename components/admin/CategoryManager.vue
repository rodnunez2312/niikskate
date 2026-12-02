<script setup lang="ts">
/**
 * Admin dialog for the shop's two category levels:
 * main categories (tiles: Skate, Equipo de seguridad…; with an icon) and their subcategories (pills).
 * Opened from the catalogue table's "Categorías" button, from a row's "+ Nueva categoría…"
 * (then the new subcategory is assigned to that product), and from the Productos view.
 */
import { SHOP_GROUPS, type ShopGroupId } from '~/utils/shopCatalog'

const open = defineModel<boolean>('open', { required: true })

const props = defineProps<{
  /** Products per subcategory id, for the counts and delete warnings. */
  counts?: Record<string, number>
  /** Set when opened from a table row: a new subcategory is assigned to this product. */
  assignTo?: { id: string; name: string; category: string | null } | null
}>()

const emit = defineEmits<{
  /** A subcategory was created for `assignTo`. */
  created: [categoryId: string]
  /** Something products depend on changed (a delete): the parent should reload products. */
  changed: []
}>()

const { language } = useI18n()
const es = computed(() => language.value === 'es')

const {
  categories,
  editable,
  sectionsEditable,
  load,
  add,
  update,
  remove,
  addSection,
  updateSection,
  removeSection,
  uploadSectionIcon,
  clearSectionIcon,
} = useProductCategories()

const busy = ref(false)
const error = ref('')
const notice = ref('')

const NEW_SECTION = '__new_section__'

const kind = ref<'sub' | 'main'>('sub')
const form = ref({ name_es: '', name_en: '', section: '' as string, newSectionName: '' })
const iconFile = ref<File | null>(null)

watch(open, async (isOpen) => {
  if (!isOpen) return
  error.value = ''
  notice.value = ''
  await load()
  // From a row: default to the product's current main category.
  const current = categories.value.find(c => c.id === props.assignTo?.category)
  kind.value = 'sub'
  form.value = {
    name_es: '',
    name_en: '',
    section: current?.shop_group || SHOP_GROUPS[0]?.id || '',
    newSectionName: '',
  }
  iconFile.value = null
}, { immediate: true })

const sectionsView = computed(() => {
  const list = SHOP_GROUPS.map(g => ({
    id: g.id as string | null,
    nameEs: g.label.es,
    nameEn: g.label.en,
    iconUrl: g.iconUrl,
    items: categories.value.filter(c => c.shop_group === g.id),
  }))
  const loose = categories.value.filter(c => !c.shop_group || !SHOP_GROUPS.some(g => g.id === c.shop_group))
  if (loose.length) list.push({ id: null, nameEs: '', nameEn: '', iconUrl: null, items: loose })
  return list
})

function sectionProductCount(sectionId: string | null) {
  return categories.value
    .filter(c => c.shop_group === sectionId)
    .reduce((sum, c) => sum + (props.counts?.[c.id] || 0), 0)
}

async function run(task: () => Promise<void>, ok: string) {
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await task()
    notice.value = ok
  } catch (e: any) {
    error.value = e?.message || String(e)
  } finally {
    busy.value = false
  }
}

const canSubmit = computed(() => {
  if (!form.value.name_es.trim()) return false
  if (kind.value === 'main') return sectionsEditable.value
  if (!editable.value) return false
  if (form.value.section === NEW_SECTION) return sectionsEditable.value && Boolean(form.value.newSectionName.trim())
  return true
})

async function submit() {
  if (!canSubmit.value) return
  const name = form.value.name_es.trim()
  if (kind.value === 'main') {
    await run(async () => {
      const id = await addSection({ name_es: name, name_en: form.value.name_en })
      if (iconFile.value) await uploadSectionIcon(id, iconFile.value)
      form.value.name_es = ''
      form.value.name_en = ''
      iconFile.value = null
    }, es.value ? `Categoría principal "${name}" agregada` : `Main category "${name}" added`)
    return
  }
  await run(async () => {
    let section: ShopGroupId | null = form.value.section || null
    if (section === NEW_SECTION) {
      section = await addSection({ name_es: form.value.newSectionName.trim() })
      form.value.section = section
      form.value.newSectionName = ''
    }
    const id = await add({ name_es: name, name_en: form.value.name_en, shop_group: section })
    form.value.name_es = ''
    form.value.name_en = ''
    if (props.assignTo) {
      emit('created', id)
      open.value = false
    }
  }, es.value ? `Subcategoría "${name}" agregada` : `Subcategory "${name}" added`)
}

function onIconPicked(event: Event) {
  iconFile.value = (event.target as HTMLInputElement).files?.[0] || null
}

async function replaceIcon(sectionId: string, event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  await run(() => uploadSectionIcon(sectionId, file), es.value ? 'Imagen actualizada' : 'Image updated')
}

async function dropIcon(sectionId: string) {
  if (!confirm(es.value ? '¿Quitar la imagen de esta categoría principal?' : 'Remove this main category image?')) return
  await run(() => clearSectionIcon(sectionId), es.value ? 'Imagen quitada' : 'Image removed')
}

async function renameSection(sectionId: string, field: 'name_es' | 'name_en', event: Event) {
  const value = (event.target as HTMLInputElement).value.trim()
  const group = SHOP_GROUPS.find(g => g.id === sectionId)
  const current = field === 'name_es' ? group?.label.es : group?.label.en
  if (!value || value === current) return
  await run(() => updateSection(sectionId, { [field]: value }), es.value ? 'Guardado' : 'Saved')
}

async function deleteSection(sectionId: string) {
  const group = SHOP_GROUPS.find(g => g.id === sectionId)
  const subs = categories.value.filter(c => c.shop_group === sectionId).length
  const name = es.value ? group?.label.es : group?.label.en
  const ok = confirm(
    es.value
      ? `¿Borrar la categoría principal "${name}"?${subs ? `\n\nSus ${subs} subcategoría(s) y sus productos NO se borran: quedan "Solo en Todo" hasta que las muevas a otra categoría principal.` : ''}`
      : `Delete the main category "${name}"?${subs ? `\n\nIts ${subs} subcategory(ies) and their products are NOT deleted: they stay "Only under All" until you move them.` : ''}`,
  )
  if (!ok) return
  await run(() => removeSection(sectionId), es.value ? 'Categoría principal borrada' : 'Main category deleted')
}

async function renameSub(id: string, field: 'name_es' | 'name_en', event: Event) {
  const value = (event.target as HTMLInputElement).value.trim()
  const current = categories.value.find(c => c.id === id)
  if (!current || !value || value === current[field]) return
  await run(() => update(id, { [field]: value }), es.value ? 'Guardado' : 'Saved')
}

async function moveSub(id: string, event: Event) {
  const value = (event.target as HTMLSelectElement).value
  await run(() => update(id, { shop_group: value || null }), es.value ? 'Movida' : 'Moved')
}

async function deleteSub(id: string) {
  const cat = categories.value.find(c => c.id === id)
  const count = props.counts?.[id] || 0
  const name = es.value ? cat?.name_es : cat?.name_en
  const ok = confirm(
    es.value
      ? `¿Borrar la subcategoría "${name}"?${count ? `\n\n${count} producto(s) quedarán sin categoría y se marcarán para revisión.` : ''}`
      : `Delete the subcategory "${name}"?${count ? `\n\n${count} product(s) will be left without a category and flagged for review.` : ''}`,
  )
  if (!ok) return
  await run(async () => {
    await remove(id)
    emit('changed')
  }, es.value ? 'Subcategoría borrada' : 'Subcategory deleted')
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="fixed inset-0 z-[90] flex items-end sm:items-center justify-center bg-black/70 p-3 sm:p-4"
      @click.self="open = false"
    >
      <div class="w-full max-w-3xl max-h-[92vh] overflow-y-auto rounded-2xl border border-gray-700 bg-gray-950 text-white shadow-2xl">
        <div class="sticky top-0 z-10 flex items-center justify-between border-b border-gray-800 bg-gray-950 px-5 py-4">
          <h2 class="font-display text-lg font-black">{{ es ? 'Categorías' : 'Categories' }}</h2>
          <button type="button" class="text-gray-400 hover:text-white" :aria-label="es ? 'Cerrar' : 'Close'" @click="open = false">
            <svg class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>

        <div class="space-y-4 p-4 sm:p-5">
          <p v-if="!editable" class="rounded-lg border border-amber-400/50 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
            {{ es ? 'Para editar subcategorías corre supabase/migrations/add_product_categories_table.sql en Supabase.' : 'To edit subcategories run supabase/migrations/add_product_categories_table.sql in Supabase.' }}
          </p>
          <p v-if="!sectionsEditable" class="rounded-lg border border-amber-400/50 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
            {{ es ? 'Para agregar, borrar o cambiar la imagen de categorías principales corre supabase/migrations/add_shop_sections.sql en el SQL Editor de Supabase.' : 'To add, delete or change the image of main categories run supabase/migrations/add_shop_sections.sql in the Supabase SQL Editor.' }}
          </p>

          <!-- Add -->
          <form class="space-y-3 rounded-xl border border-acid/40 bg-acid/5 p-3" @submit.prevent="submit">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <p class="text-sm font-bold">{{ es ? 'Agregar' : 'Add' }}</p>
              <div class="inline-flex rounded-full border border-gray-700 p-0.5 text-xs font-bold">
                <button
                  type="button"
                  class="rounded-full px-3 py-1"
                  :class="kind === 'sub' ? 'bg-acid text-charcoal' : 'text-gray-300'"
                  @click="kind = 'sub'"
                >
                  {{ es ? 'Subcategoría' : 'Subcategory' }}
                </button>
                <button
                  type="button"
                  class="rounded-full px-3 py-1"
                  :class="kind === 'main' ? 'bg-acid text-charcoal' : 'text-gray-300'"
                  @click="kind = 'main'"
                >
                  {{ es ? 'Categoría principal' : 'Main category' }}
                </button>
              </div>
            </div>

            <p v-if="assignTo && kind === 'sub'" class="text-xs text-acid">
              {{ es ? `Se asignará a: ${assignTo.name}` : `Will be assigned to: ${assignTo.name}` }}
            </p>

            <div class="grid gap-2 sm:grid-cols-2">
              <input
                v-model="form.name_es"
                class="rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-sm"
                :placeholder="kind === 'sub' ? (es ? 'Nombre (ej. Gorras)' : 'Name (e.g. Gorras)') : (es ? 'Nombre (ej. Accesorios)' : 'Name (e.g. Accesorios)')"
                maxlength="40"
              >
              <input
                v-model="form.name_en"
                class="rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-sm"
                :placeholder="es ? 'Nombre en inglés (opcional)' : 'English name (optional)'"
                maxlength="40"
              >
            </div>

            <template v-if="kind === 'sub'">
              <label class="block text-xs font-bold text-gray-300">
                {{ es ? '¿En qué categoría principal va?' : 'Which main category does it go under?' }}
                <select v-model="form.section" class="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-sm font-normal">
                  <option v-for="g in SHOP_GROUPS" :key="g.id" :value="g.id">{{ es ? g.label.es : g.label.en }}</option>
                  <option value="">{{ es ? 'Ninguna (solo en "Todo")' : 'None (only under "All")' }}</option>
                  <option v-if="sectionsEditable" :value="NEW_SECTION">{{ es ? '＋ Nueva categoría principal…' : '＋ New main category…' }}</option>
                </select>
              </label>
              <input
                v-if="form.section === NEW_SECTION"
                v-model="form.newSectionName"
                class="w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-sm"
                :placeholder="es ? 'Nombre de la nueva categoría principal' : 'New main category name'"
                maxlength="40"
              >
            </template>
            <label v-else class="block text-xs font-bold text-gray-300">
              {{ es ? 'Imagen del botón (opcional)' : 'Tile image (optional)' }}
              <input type="file" accept="image/*" class="mt-1 block w-full text-xs font-normal text-gray-300" @change="onIconPicked">
            </label>

            <div class="flex items-center justify-end gap-3">
              <span v-if="error" class="text-xs text-amber-200">{{ error }}</span>
              <span v-else-if="notice" class="text-xs text-acid">{{ notice }}</span>
              <button
                type="submit"
                class="rounded-xl bg-acid px-4 py-2 text-sm font-bold text-charcoal disabled:opacity-40"
                :disabled="busy || !canSubmit"
              >
                {{ busy ? (es ? 'Guardando…' : 'Saving…') : (es ? '+ Agregar' : '+ Add') }}
              </button>
            </div>
          </form>

          <!-- Existing -->
          <section
            v-for="section in sectionsView"
            :key="section.id || 'none'"
            class="rounded-xl border border-gray-800 bg-gray-900/60 p-3"
          >
            <div v-if="section.id" class="flex flex-wrap items-center gap-3">
              <div class="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-gray-700 bg-white">
                <img v-if="section.iconUrl" :src="section.iconUrl" alt="" class="h-10 w-auto max-w-[3rem] object-contain">
                <svg v-else class="h-7 w-7 text-charcoal" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24" aria-hidden="true">
                  <path stroke-linejoin="round" d="M3 12.6V4.5A1.5 1.5 0 014.5 3h8.1a1.5 1.5 0 011.06.44l7 7a1.5 1.5 0 010 2.12l-8.1 8.1a1.5 1.5 0 01-2.12 0l-7-7A1.5 1.5 0 013 12.6z" />
                  <circle cx="8" cy="8" r="1.5" />
                </svg>
              </div>
              <div class="min-w-[12rem] flex-1 space-y-1">
                <p class="text-[10px] font-bold uppercase tracking-wide text-acid">{{ es ? 'Categoría principal' : 'Main category' }}</p>
                <div class="flex flex-wrap gap-2">
                  <input
                    class="min-w-0 flex-1 rounded-lg border border-gray-700 bg-gray-950 px-2 py-1 text-sm font-bold"
                    :value="section.nameEs"
                    :disabled="!sectionsEditable"
                    :title="es ? 'Nombre en español' : 'Spanish name'"
                    @blur="renameSection(section.id, 'name_es', $event)"
                  >
                  <input
                    class="min-w-0 flex-1 rounded-lg border border-gray-700 bg-gray-950 px-2 py-1 text-sm"
                    :value="section.nameEn"
                    :disabled="!sectionsEditable"
                    :title="es ? 'Nombre en inglés' : 'English name'"
                    @blur="renameSection(section.id, 'name_en', $event)"
                  >
                </div>
              </div>
              <div class="flex flex-wrap items-center gap-2 text-xs font-bold">
                <label
                  class="cursor-pointer rounded-lg border border-gray-600 px-2 py-1 hover:border-acid hover:text-acid"
                  :class="!sectionsEditable || busy ? 'pointer-events-none opacity-40' : ''"
                >
                  {{ section.iconUrl ? (es ? 'Cambiar imagen' : 'Change image') : (es ? 'Subir imagen' : 'Upload image') }}
                  <input type="file" accept="image/*" class="hidden" @change="replaceIcon(section.id, $event)">
                </label>
                <button
                  v-if="section.iconUrl"
                  type="button"
                  class="rounded-lg border border-gray-600 px-2 py-1 hover:border-red-400 hover:text-red-300 disabled:opacity-40"
                  :disabled="!sectionsEditable || busy"
                  @click="dropIcon(section.id)"
                >
                  {{ es ? 'Quitar imagen' : 'Remove image' }}
                </button>
                <button
                  type="button"
                  class="rounded-lg border border-red-500/50 px-2 py-1 text-red-400 hover:bg-red-500/10 disabled:opacity-40"
                  :disabled="!sectionsEditable || busy"
                  @click="deleteSection(section.id)"
                >
                  {{ es ? 'Borrar principal' : 'Delete main' }}
                </button>
              </div>
            </div>
            <p v-else class="text-[10px] font-bold uppercase tracking-wide text-amber-300">
              {{ es ? 'Sin categoría principal (solo en "Todo") — muévelas a una principal' : 'No main category (only under "All") — move them under one' }}
            </p>

            <p v-if="section.id" class="mt-2 text-[11px] text-gray-400">
              {{ section.items.length }} {{ es ? 'subcategorías' : 'subcategories' }} · {{ sectionProductCount(section.id) }} {{ es ? 'productos' : 'products' }}
            </p>

            <div v-if="section.items.length" class="mt-2 overflow-x-auto">
              <table class="w-full text-sm">
                <tbody>
                  <tr v-for="cat in section.items" :key="cat.id" class="border-t border-gray-800">
                    <td class="py-1 pr-1 pl-3 text-gray-500" aria-hidden="true">↳</td>
                    <td class="px-1 py-1 w-[35%]">
                      <input
                        class="w-full min-w-[7rem] rounded-lg border border-gray-700 bg-gray-950 px-2 py-1 text-sm"
                        :value="cat.name_es"
                        :disabled="!editable"
                        @blur="renameSub(cat.id, 'name_es', $event)"
                      >
                    </td>
                    <td class="px-1 py-1 w-[25%]">
                      <input
                        class="w-full min-w-[6rem] rounded-lg border border-gray-700 bg-gray-950 px-2 py-1 text-sm"
                        :value="cat.name_en"
                        :disabled="!editable"
                        @blur="renameSub(cat.id, 'name_en', $event)"
                      >
                    </td>
                    <td class="px-1 py-1">
                      <select
                        class="max-w-[10rem] rounded-lg border border-gray-700 bg-gray-950 px-2 py-1 text-sm"
                        :value="cat.shop_group || ''"
                        :disabled="!editable"
                        :title="es ? 'Mover a otra categoría principal' : 'Move to another main category'"
                        @change="moveSub(cat.id, $event)"
                      >
                        <option v-for="g in SHOP_GROUPS" :key="g.id" :value="g.id">{{ es ? g.label.es : g.label.en }}</option>
                        <option value="">{{ es ? 'Ninguna (solo "Todo")' : 'None (only "All")' }}</option>
                      </select>
                    </td>
                    <td class="px-1 py-1 text-center text-xs text-gray-300 whitespace-nowrap">
                      {{ counts?.[cat.id] || 0 }} {{ es ? 'prod.' : 'items' }}
                    </td>
                    <td class="px-1 py-1 text-right">
                      <button
                        type="button"
                        class="rounded-lg border border-red-500/40 px-2 py-1 text-xs font-bold text-red-400 hover:bg-red-500/10 disabled:opacity-40"
                        :disabled="!editable || busy"
                        @click="deleteSub(cat.id)"
                      >
                        {{ es ? 'Borrar' : 'Delete' }}
                      </button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </div>
  </Teleport>
</template>
