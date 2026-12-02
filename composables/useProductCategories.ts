import { ref } from 'vue'
import {
  DEFAULT_SHOP_CATEGORIES,
  DEFAULT_SHOP_SECTIONS,
  SHOP_GROUPS,
  setShopCategories,
  setShopSections,
  shopCategoryRegistry,
  type ShopCategory,
  type ShopGroupId,
  type ShopSection,
} from '~/utils/shopCatalog'
import { compressImageForUpload } from '~/utils/compressImageForUpload'

// Module level like shopCategoryRegistry / SHOP_GROUPS: they must match what this runtime holds.
const editable = ref(false)
const sectionsEditable = ref(false)
const loaded = ref(false)

/** "Ruedas Cruiser" → "ruedas_cruiser" */
export function slugCategoryId(name: string) {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)
}

function uniqueId(name: string, taken: Iterable<string>, fallback: string) {
  const used = new Set(taken)
  const base = slugCategoryId(name) || fallback
  let id = base
  for (let n = 2; used.has(id); n++) id = `${base}_${n}`
  return id
}

/** Icons keep transparency (webp) and stay small; SVGs upload as they are. */
const ICON_UPLOAD = { maxWidth: 400, maxHeight: 400, maxBytes: 150 * 1024, mimeType: 'image/webp' as const, quality: 0.9, minQuality: 0.6 }

/**
 * Main categories (shop_sections) and subcategories (product_categories).
 * Until the migrations have been run, the built-in lists are used and the matching
 * `editable` flag stays false.
 */
export function useProductCategories() {
  const client = useSupabaseClient()

  const categories = computed(() => shopCategoryRegistry.list)
  const sections = computed(() => SHOP_GROUPS)

  async function load(force = false) {
    // Only a fully successful read is cached: if a table was missing (migration not run yet),
    // try again next time so the page unlocks without a full reload.
    if (loaded.value && editable.value && sectionsEditable.value && !force) return
    const [cats, secs] = await Promise.all([
      client.from('product_categories').select('id, name_es, name_en, shop_group, sort_order').order('sort_order'),
      client.from('shop_sections').select('id, name_es, name_en, icon_url, sort_order').order('sort_order'),
    ])
    editable.value = !cats.error && Boolean(cats.data)
    setShopCategories(editable.value ? (cats.data as ShopCategory[]) : DEFAULT_SHOP_CATEGORIES)
    sectionsEditable.value = !secs.error && Boolean(secs.data)
    setShopSections(sectionsEditable.value ? (secs.data as ShopSection[]) : DEFAULT_SHOP_SECTIONS)
    loaded.value = true
  }

  // ---------- subcategories ----------

  async function add(input: { name_es: string; name_en?: string; shop_group: ShopGroupId | null }) {
    const nameEs = input.name_es.trim()
    const id = uniqueId(nameEs, categories.value.map(c => c.id), 'categoria')
    const sortOrder = Math.max(0, ...categories.value.map(c => c.sort_order)) + 10
    const { error } = await client.from('product_categories').insert({
      id,
      name_es: nameEs,
      name_en: (input.name_en || '').trim() || nameEs,
      shop_group: input.shop_group,
      sort_order: sortOrder,
    })
    if (error) throw error
    await load(true)
    return id
  }

  async function update(id: string, patch: Partial<Omit<ShopCategory, 'id'>>) {
    const { error } = await client.from('product_categories').update(patch).eq('id', id)
    if (error) throw error
    await load(true)
  }

  /** Products in this category keep existing with category = NULL (foreign key ON DELETE SET NULL). */
  async function remove(id: string) {
    const { data, error } = await client.from('product_categories').delete().eq('id', id).select('id')
    if (error) throw error
    // RLS turns a non-admin delete into a silent no-op.
    if (!data?.length) throw new Error('No se pudo borrar la categoría (¿sesión de admin?).')
    await load(true)
  }

  // ---------- main categories ----------

  async function addSection(input: { name_es: string; name_en?: string }) {
    const nameEs = input.name_es.trim()
    const id = uniqueId(nameEs, SHOP_GROUPS.map(g => g.id), 'seccion')
    const sortOrder = Math.max(0, ...SHOP_GROUPS.map(g => g.sort_order)) + 10
    const { error } = await client.from('shop_sections').insert({
      id,
      name_es: nameEs,
      name_en: (input.name_en || '').trim() || nameEs,
      sort_order: sortOrder,
    })
    if (error) throw error
    await load(true)
    return id
  }

  async function updateSection(id: string, patch: Partial<Omit<ShopSection, 'id'>>) {
    const { error } = await client.from('shop_sections').update(patch).eq('id', id)
    if (error) throw error
    await load(true)
  }

  /** Its subcategories stay (shop_group → NULL, shown only under "Todo"); products are untouched. */
  async function removeSection(id: string) {
    const icon = SHOP_GROUPS.find(g => g.id === id)?.iconUrl
    const { data, error } = await client.from('shop_sections').delete().eq('id', id).select('id')
    if (error) throw error
    if (!data?.length) throw new Error('No se pudo borrar la categoría principal (¿sesión de admin?).')
    await removeStoredIcon(icon)
    await load(true)
  }

  async function uploadSectionIcon(id: string, file: File) {
    const isSvg = file.type === 'image/svg+xml'
    const upload = isSvg ? file : await compressImageForUpload(file, ICON_UPLOAD)
    const ext = isSvg ? 'svg' : 'webp'
    const path = `shop-sections/${id}-${Date.now()}.${ext}`
    const { error } = await client.storage.from('images').upload(path, upload, {
      cacheControl: '3600',
      upsert: false,
      contentType: upload.type || (isSvg ? 'image/svg+xml' : 'image/webp'),
    })
    if (error) throw error
    const { data } = client.storage.from('images').getPublicUrl(path)
    const previous = SHOP_GROUPS.find(g => g.id === id)?.iconUrl
    await updateSection(id, { icon_url: data.publicUrl })
    await removeStoredIcon(previous)
  }

  async function clearSectionIcon(id: string) {
    const previous = SHOP_GROUPS.find(g => g.id === id)?.iconUrl
    await updateSection(id, { icon_url: null })
    await removeStoredIcon(previous)
  }

  /** Best effort: only files this tool uploaded (images/shop-sections/…); built-in /public art is left alone. */
  async function removeStoredIcon(url: string | null | undefined) {
    const match = url?.match(/\/object\/public\/images\/(shop-sections\/[^?]+)/)
    if (!match) return
    try {
      await client.storage.from('images').remove([match[1]])
    } catch {
      /* a leftover file is harmless */
    }
  }

  return {
    categories,
    sections,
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
  }
}
