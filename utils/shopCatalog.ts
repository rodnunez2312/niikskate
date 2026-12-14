import { reactive, shallowReactive } from 'vue'
import type { Product, ProductCategory } from '~/types'
import { CATEGORY_LABELS } from '~/types'

/** Main category (a big tile in the shop). Built-ins: skate_equip, security_equip, clothing. */
export type ShopGroupId = string

export type ShopGroup = {
  id: ShopGroupId
  /** Short tile label (ALL CAPS in UI) */
  label: { en: string; es: string }
  title: { en: string; es: string }
  /** Tile picture (Storage URL or /public path); null = generic icon. */
  iconUrl: string | null
  sort_order: number
  /** Built-in mapping, only used before the category tables have loaded. */
  dbCategories: ProductCategory[]
  defaultCategory?: ProductCategory
}

/** A row of the shop_sections table (admin-editable main categories). */
export type ShopSection = {
  id: string
  name_es: string
  name_en: string
  icon_url: string | null
  sort_order: number
}

export const DEFAULT_SHOP_SECTIONS: ShopSection[] = [
  { id: 'skate_equip', name_es: 'Skate', name_en: 'Skate', icon_url: '/images/shop-categories/skate.jpg', sort_order: 10 },
  { id: 'security_equip', name_es: 'Equipo de seguridad', name_en: 'Safety gear', icon_url: '/images/shop-categories/safety.jpg', sort_order: 20 },
  { id: 'clothing', name_es: 'Para ponerse', name_en: 'Apparel', icon_url: '/images/shop-categories/wearables.jpg', sort_order: 30 },
]

const BUILT_IN_GROUP_CATEGORIES: Record<string, { dbCategories: ProductCategory[]; defaultCategory: ProductCategory }> = {
  skate_equip: { dbCategories: ['tablas', 'llantas', 'lijas', 'hardware', 'ramps'], defaultCategory: 'tablas' },
  security_equip: { dbCategories: ['protecciones', 'cascos'], defaultCategory: 'cascos' },
  clothing: { dbCategories: ['merch'], defaultCategory: 'merch' },
}

function sectionToGroup(row: ShopSection): ShopGroup {
  const builtIn = BUILT_IN_GROUP_CATEGORIES[row.id]
  return {
    id: row.id,
    label: { es: row.name_es, en: row.name_en || row.name_es },
    title: { es: row.name_es, en: row.name_en || row.name_es },
    iconUrl: row.icon_url || null,
    sort_order: row.sort_order,
    dbCategories: builtIn?.dbCategories || [],
    defaultCategory: builtIn?.defaultCategory,
  }
}

/**
 * Live list of main categories. A reactive array changed in place, so every
 * SHOP_GROUPS.find(...) and v-for over it keep working and update when admins edit them.
 */
export const SHOP_GROUPS = reactive<ShopGroup[]>(DEFAULT_SHOP_SECTIONS.map(sectionToGroup))

export function setShopSections(rows: ShopSection[]) {
  const next = [...rows]
    .sort((a, b) => a.sort_order - b.sort_order || a.name_es.localeCompare(b.name_es, 'es'))
    .map(sectionToGroup)
  SHOP_GROUPS.splice(0, SHOP_GROUPS.length, ...next)
}

export function shopGroupLabel(id: string | null | undefined, es: boolean): string {
  const group = SHOP_GROUPS.find(g => g.id === id)
  return group ? (es ? group.label.es : group.label.en) : ''
}

/** A row of the product_categories table (admin-editable). */
export type ShopCategory = {
  id: string
  name_es: string
  name_en: string
  shop_group: ShopGroupId | null
  sort_order: number
}

/** Built-in categories, used until product_categories has been loaded (or if it does not exist yet). */
export const DEFAULT_SHOP_CATEGORIES: ShopCategory[] = [
  { id: 'tablas', name_es: 'Tablas', name_en: 'Boards', shop_group: 'skate_equip', sort_order: 10 },
  { id: 'llantas', name_es: 'Llantas', name_en: 'Wheels', shop_group: 'skate_equip', sort_order: 20 },
  { id: 'lijas', name_es: 'Lijas', name_en: 'Grip tape', shop_group: 'skate_equip', sort_order: 30 },
  { id: 'hardware', name_es: 'Hardware', name_en: 'Hardware', shop_group: 'skate_equip', sort_order: 40 },
  { id: 'ramps', name_es: 'Rampas', name_en: 'Ramps', shop_group: 'skate_equip', sort_order: 50 },
  { id: 'cascos', name_es: 'Cascos', name_en: 'Helmets', shop_group: 'security_equip', sort_order: 60 },
  { id: 'protecciones', name_es: 'Protecciones', name_en: 'Pads', shop_group: 'security_equip', sort_order: 70 },
  { id: 'merch', name_es: 'Para ponerse', name_en: 'Apparel', shop_group: 'clothing', sort_order: 80 },
]

/**
 * Live category list shared by every helper below. Filled by useProductCategories();
 * the catalogue is public and the same for every visitor, so one module-level copy is fine.
 */
export const shopCategoryRegistry = shallowReactive({ list: DEFAULT_SHOP_CATEGORIES })

export function setShopCategories(list: ShopCategory[]) {
  shopCategoryRegistry.list = [...list].sort(
    (a, b) => a.sort_order - b.sort_order || a.name_es.localeCompare(b.name_es, 'es'),
  )
}

export function findShopCategory(id: string | null | undefined): ShopCategory | undefined {
  if (!id) return undefined
  return shopCategoryRegistry.list.find(c => c.id === id)
}

/** Display name; empty string for a product with no category. */
export function shopCategoryLabel(id: string | null | undefined, es: boolean): string {
  if (!id) return ''
  const cat = findShopCategory(id)
  if (cat) return es ? cat.name_es : cat.name_en
  const builtIn = CATEGORY_LABELS[id as ProductCategory]
  return builtIn ? (es ? builtIn.name_es : builtIn.name) : id
}

export function shopCategoryOrderIndex(id: string | null | undefined): number {
  const index = shopCategoryRegistry.list.findIndex(c => c.id === id)
  return index < 0 ? shopCategoryRegistry.list.length : index
}

export function groupForProductCategory(category: string | null | undefined): ShopGroup | undefined {
  if (!category) return undefined
  const cat = findShopCategory(category)
  if (cat) return SHOP_GROUPS.find(g => g.id === cat.shop_group)
  return SHOP_GROUPS.find(g => g.dbCategories.includes(category as ProductCategory))
}

export function categoryInGroup(category: string | null | undefined, groupId: ShopGroupId): boolean {
  return groupForProductCategory(category)?.id === groupId
}

/** Skate → security → apparel; unknown categories last. */
export function shopGroupOrderIndex(category: string | null | undefined): number {
  const id = groupForProductCategory(category)?.id
  const index = SHOP_GROUPS.findIndex(g => g.id === id)
  return index < 0 ? SHOP_GROUPS.length : index
}

export function compareShopProducts(
  a: { name?: string | null; category?: string | null; is_featured?: boolean | null },
  b: { name?: string | null; category?: string | null; is_featured?: boolean | null },
): number {
  const featuredDiff = Number(Boolean(b.is_featured)) - Number(Boolean(a.is_featured))
  if (featuredDiff !== 0) return featuredDiff
  const groupDiff = shopGroupOrderIndex(a.category || '') - shopGroupOrderIndex(b.category || '')
  if (groupDiff !== 0) return groupDiff
  return (a.name || '').localeCompare(b.name || '', 'es', { sensitivity: 'base' })
}

export function normalizeSearchText(value: string) {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
}

type SearchableProduct = Pick<Product, 'name' | 'category'> &
  Partial<Pick<Product, 'brand' | 'size' | 'sku' | 'description' | 'proveedor' | 'comentarios'>>

export function productSearchHaystack(product: SearchableProduct): string {
  const group = groupForProductCategory(product.category)
  return [
    product.name,
    product.brand,
    product.size,
    product.sku,
    product.description,
    product.proveedor,
    product.comentarios,
    group?.label.en,
    group?.label.es,
    group?.title.en,
    group?.title.es,
    shopCategoryLabel(product.category, false),
    shopCategoryLabel(product.category, true),
  ]
    .filter(Boolean)
    .join(' ')
}

export function productMatchesSearch(product: SearchableProduct, rawQuery: string) {
  const tokens = normalizeSearchText(rawQuery)
    .split(/\s+/)
    .filter(Boolean)
  if (!tokens.length) return true

  const hay = normalizeSearchText(productSearchHaystack(product))
  const nameHay = normalizeSearchText(product.name || '')

  return tokens.every(token =>
    hay.includes(token)
    || nameHay.split(/\s+/).some(word => word.includes(token)),
  )
}

/** Public HTTPS URLs only — blob: previews from failed uploads must not reach the storefront */
export function productImageUrl(product: { images?: string[] | null }): string | null {
  const url = product.images?.find(
    img => typeof img === 'string' && /^https?:\/\//i.test(img.trim()),
  )
  return url?.trim() || null
}

/**
 * Same rule for brand logos: a `blob:` URL only resolves in the tab that made it,
 * so storing one shows a broken image on every other device.
 */
export function isSharableImageUrl(url: unknown): url is string {
  return typeof url === 'string' && /^(https?:\/\/|\/)/i.test(url.trim())
}

/** Drops logo entries that would break outside the browser that uploaded them. */
export function sharableLogoMap(map: Record<string, unknown>): Record<string, string> {
  const clean: Record<string, string> = {}
  for (const [name, url] of Object.entries(map)) {
    if (isSharableImageUrl(url)) clean[name] = url.trim()
  }
  return clean
}

export type ShopSort = 'featured' | 'price_asc' | 'price_desc' | 'name_asc'

export const SHOP_SORT_OPTIONS: { id: ShopSort; label: { en: string; es: string } }[] = [
  { id: 'featured', label: { en: 'Featured', es: 'Destacados' } },
  { id: 'price_asc', label: { en: 'Price: low to high', es: 'Precio: menor a mayor' } },
  { id: 'price_desc', label: { en: 'Price: high to low', es: 'Precio: mayor a menor' } },
  { id: 'name_asc', label: { en: 'Name A–Z', es: 'Nombre A–Z' } },
]

export function isShopSort(value: unknown): value is ShopSort {
  return SHOP_SORT_OPTIONS.some(o => o.id === value)
}

/** What the shopper actually pays: the sale price when it undercuts the list price. */
export function effectivePrice(p: { price?: number | string | null; sale_price?: number | string | null }): number {
  const price = Number(p.price) || 0
  const sale = Number(p.sale_price)
  return sale > 0 && sale < price ? sale : price
}

export function shopSortComparator(sort: ShopSort) {
  type P = Parameters<typeof compareShopProducts>[0] & Parameters<typeof effectivePrice>[0]
  switch (sort) {
    case 'price_asc':
      return (a: P, b: P) => effectivePrice(a) - effectivePrice(b) || compareShopProducts(a, b)
    case 'price_desc':
      return (a: P, b: P) => effectivePrice(b) - effectivePrice(a) || compareShopProducts(a, b)
    case 'name_asc':
      return (a: P, b: P) => (a.name || '').localeCompare(b.name || '', 'es', { sensitivity: 'base' })
    default:
      return compareShopProducts
  }
}

/**
 * Subcategory pills for a product list: one per category that has products in
 * scope (the picked tile or brand), in catalogue order. Uncategorized products
 * never get a pill. Shared by the storefront and the admin catalogue.
 */
export function buildSubcategoryPills<T extends { category?: string | null }>(
  products: T[],
  inScope: (product: T) => boolean,
): { id: ProductCategory; count: number }[] {
  const counts = new Map<string, number>()
  for (const p of products) {
    if (!p.category || !inScope(p)) continue
    counts.set(p.category, (counts.get(p.category) || 0) + 1)
  }
  return [...counts.entries()]
    .map(([id, count]) => ({ id: id as ProductCategory, count }))
    .sort((a, b) => shopCategoryOrderIndex(a.id) - shopCategoryOrderIndex(b.id))
}

/** Size pill text: the bare value, or '' when there is no real size (blank or an "N/A" import placeholder). */
export function productSizeLabel(size: string | null | undefined, es: boolean): string {
  const value = size?.trim() ?? ''
  if (!value || /^(n\/?a|[-—])$/i.test(value)) return ''
  if (/^(unitalla|one size)\.?$/i.test(value)) return es ? 'Unitalla' : 'One size'
  return value
}
