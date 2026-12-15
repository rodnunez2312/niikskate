<script setup lang="ts">
definePageMeta({
  middleware: ['auth', 'member'],
  layout: 'member',
})

import type { ProductCategory } from '~/types'
import type { ParseShopProductCsvResult } from '~/utils/shopProductBulk'
import {
  validateRowsForImport,
  buildBulkImportPayloads,
  bulkProductMatchKey,
  dedupeShopProductRows,
  type BulkDuplicateGroup,
  type ParsedShopProductRow,
} from '~/utils/shopProductBulk'
import {
  summarizeBulkImportIssues,
  summarizeBulkImportWarnings,
  type BulkImportIssue,
} from '~/utils/bulkImportMessages'
import { compressImageForUpload, PRODUCT_PHOTO_UPLOAD } from '~/utils/compressImageForUpload'
import {
  buildAutoProductDescription,
  composeProductDescription,
  extractUserAppendFromStoredDescription,
} from '~/utils/productDescriptionTemplate'
import ShopCategoryFilter from '~/components/shop/CategoryFilter.vue'
import ShopSubcategoryPills from '~/components/shop/SubcategoryPills.vue'
import AdminCategoryManager from '~/components/admin/CategoryManager.vue'
import {
  SHOP_GROUPS,
  buildSubcategoryPills,
  categoryInGroup,
  compareShopProducts,
  groupForProductCategory,
  shopCategoryLabel,
  productImageUrl,
  productMatchesSearch,
  productSizeLabel,
  sharableLogoMap,
  shopSortComparator,
  type ShopGroupId,
  type ShopSort,
} from '~/utils/shopCatalog'

const client = useSupabaseClient()
const user = useSupabaseUser()
const router = useRouter()
const { language, formatPrice } = useI18n()
const es = computed(() => language.value === 'es')

const loading = ref(true)
const saving = ref(false)
const products = ref<any[]>([])
const searchQuery = ref('')
const selectedFilter = ref<ShopGroupId | null>(null)
const brandsMode = ref(false)
/** Same subcategory pills + sort as the storefront. */
const selectedSubs = ref<ProductCategory[]>([])
const sortBy = ref<ShopSort>('featured')
const selectedBrand = ref<string | null>(null)
const panelOpen = ref(false)
const bulkImportOpen = ref(false)
const editingId = ref<string | null>(null)
const formError = ref<string | null>(null)
const uploadingImage = ref(false)
const productImages = ref<string[]>([])
const imageInput = ref<HTMLInputElement | null>(null)
const brandLogos = ref<Record<string, string>>({})
const uploadingBrand = ref<string | null>(null)
const brandFileInput = ref<HTMLInputElement | null>(null)
const brandUploadTarget = ref<string | null>(null)
/** Separate from formError, which only renders inside the product modal. */
const brandError = ref<string | null>(null)
const bulkImporting = ref(false)
const bulkPreview = ref<ParseShopProductCsvResult | null>(null)
const bulkImportErrors = ref<string[]>([])
const bulkImportErrorDetails = ref<string[]>([])
const bulkImportWarnings = ref<string | null>(null)
const bulkDuplicateCount = ref(0)
const bulkMessage = ref<string | null>(null)
const bulkFileInput = ref<HTMLInputElement | null>(null)
const bulkSelectedFileName = ref<string | null>(null)
const bulkEditRows = ref<ParsedShopProductRow[]>([])
const bulkImportReadyRows = ref<ParsedShopProductRow[]>([])
const bulkDuplicateGroups = ref<BulkDuplicateGroup[]>([])
const bulkExistingByMatchKey = ref(new Map<string, any>())

const catalogView = ref<'cards' | 'table'>('cards')
if (import.meta.client && localStorage.getItem('niik-shop-catalog-view') === 'table') {
  catalogView.value = 'table'
}
watch(catalogView, (view) => {
  if (import.meta.client) localStorage.setItem('niik-shop-catalog-view', view)
})

/** Table audience: Cliente = shop columns; Proveedor = adds the admin-only supplier-cost columns. */
const tableAudience = ref<'client' | 'supplier'>('client')

const shopGroups = SHOP_GROUPS

/** Editable in the table view's "Categorías" panel (product_categories table). */
const { categories: dbCategoryOptions, load: loadCategories } = useProductCategories()

const emptyForm = () => ({
  sku: '',
  name: '',
  description: '',
  brand: '',
  size: '',
  proveedor: '',
  comentarios: '',
  /** Admin only: saved to product_costs, never to products (the shop reads products publicly). */
  wholesale_cost: '' as string | number,
  category: (dbCategoryOptions.value[0]?.id || '') as ProductCategory,
  price: 0,
  stock_quantity: 0,
  is_active: true,
  is_featured: false,
})

const form = ref(emptyForm())

/** Cost as loaded when the dialog opened, to save product_costs only when it changed. */
const loadedCost = ref<number | null>(null)
const costNotice = ref<string | null>(null)

function parseCost(value: string | number): number | null {
  const raw = String(value ?? '').replace(/[^0-9.]/g, '')
  if (raw === '') return null
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : null
}

/** Live Ganancia % under the Precio mayoreo field. */
const formProfit = computed(() => {
  const cost = parseCost(form.value.wholesale_cost)
  const price = Number(form.value.price) || 0
  if (!cost || !price) return null
  return { markup: Math.round((price / cost - 1) * 100), perPiece: price - cost, margin: Math.round(((price - cost) / price) * 100) }
})

async function loadFormCost(productId: string) {
  const { data, error } = await client.from('product_costs').select('wholesale_cost').eq('product_id', productId).maybeSingle()
  if (error) {
    costNotice.value = /does not exist|schema cache/i.test(error.message) || error.code === '42P01'
      ? (es.value ? 'Para guardar el precio de mayoreo, corre supabase/migrations/add_product_costs.sql.' : 'To store the wholesale price, run supabase/migrations/add_product_costs.sql.')
      : error.message
    return
  }
  // The dialog may have moved to another product while this loaded.
  if (editingId.value !== productId) return
  const cost = data?.wholesale_cost == null ? null : Number(data.wholesale_cost)
  loadedCost.value = cost
  // Keep anything typed while this loaded.
  if (form.value.wholesale_cost === '') form.value.wholesale_cost = cost == null ? '' : cost
}

const autoDescriptionPreview = computed(() =>
  buildAutoProductDescription({
    name: form.value.name,
    brand: form.value.brand || null,
    category: form.value.category,
    categoryName: shopCategoryLabel(form.value.category, true),
    size: form.value.size || null,
  }),
)

onMounted(async () => {
  void loadCategories()
  if (!user.value) {
    router.push('/auth/login?redirect=/member/admin/skate-products')
    return
  }
  const { data } = await client.from('profiles').select('role').eq('id', user.value.id).single()
  if (data?.role !== 'admin') {
    router.push('/member')
    return
  }
  await Promise.all([fetchProducts(), loadBrandLogos()])
})

async function loadBrandLogos() {
  const map: Record<string, string> = {}
  try {
    const { data } = await client.from('shop_brands').select('name, logo_url')
    for (const row of data || []) {
      if (row?.name && row?.logo_url) map[row.name] = row.logo_url
    }
  } catch {
    /* table may not exist yet */
  }
  try {
    const local = JSON.parse(localStorage.getItem('niik-shop-brand-logos') || '{}')
    Object.assign(map, local)
  } catch {
    /* ignore */
  }
  // Device-local blob: URLs used to be cached here; they never worked elsewhere.
  brandLogos.value = sharableLogoMap(map)
}

function persistBrandLogosLocal() {
  localStorage.setItem('niik-shop-brand-logos', JSON.stringify(brandLogos.value))
}

const catalogBrands = computed(() => {
  const names = new Set<string>()
  for (const p of products.value) {
    const name = (p.brand || '').trim()
    if (name) names.add(name)
  }
  return [...names].sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }))
})

function brandLogo(name: string) {
  if (brandLogos.value[name]) return brandLogos.value[name]
  const key = Object.keys(brandLogos.value).find(
    k => k.trim().toLowerCase() === name.trim().toLowerCase(),
  )
  return key ? brandLogos.value[key] : null
}

function triggerBrandUpload(name: string) {
  brandUploadTarget.value = name
  brandFileInput.value?.click()
}

async function handleBrandLogoUpload(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  const name = brandUploadTarget.value
  if (!file || !name) return
  uploadingBrand.value = name
  brandError.value = null
  try {
    // Logos stay uncompressed so PNG transparency survives on the dark storefront.
    const fileExt = file.name.split('.').pop() || 'png'
    const safe = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    const filePath = `brands/${safe}-${Date.now()}.${fileExt}`
    const { error: uploadError } = await client.storage.from('images').upload(filePath, file, {
      cacheControl: '3600',
      upsert: true,
      contentType: file.type,
    })
    if (uploadError) {
      brandError.value = es.value
        ? `No se pudo subir el logo: ${uploadError.message}. Ejecuta supabase/migrations/add_brand_and_ramp_storage_policies.sql`
        : `Logo upload failed: ${uploadError.message}. Run supabase/migrations/add_brand_and_ramp_storage_policies.sql`
      return
    }
    const { data: urlData } = client.storage.from('images').getPublicUrl(filePath)
    const logoUrl = urlData.publicUrl

    // Saving to the table is what makes the logo visible on other devices.
    const { error: saveError } = await client.from('shop_brands').upsert({
      name,
      logo_url: logoUrl,
      updated_at: new Date().toISOString(),
    })
    if (saveError) {
      brandError.value = es.value
        ? `El logo se subió pero no se guardó para otros dispositivos: ${saveError.message}. Ejecuta supabase/migrations/add_shop_brands.sql`
        : `Logo uploaded but not saved for other devices: ${saveError.message}. Run supabase/migrations/add_shop_brands.sql`
      return
    }

    brandLogos.value = { ...brandLogos.value, [name]: logoUrl }
    persistBrandLogosLocal()
  } catch (e: any) {
    brandError.value = e?.message || (es.value ? 'No se pudo subir el logo.' : 'Could not upload the logo.')
  } finally {
    uploadingBrand.value = null
    brandUploadTarget.value = null
    if (brandFileInput.value) brandFileInput.value.value = ''
  }
}

async function fetchProducts() {
  loading.value = true
  try {
    const { data, error } = await client
      .from('products')
      .select('*')
      .order('updated_at', { ascending: false })
    if (error) throw error
    products.value = data || []
  } catch (e) {
    console.error(e)
    products.value = []
  } finally {
    loading.value = false
  }
}

function groupForCategory(category: string) {
  return groupForProductCategory(category)
}

function selectAll() {
  selectedFilter.value = null
  brandsMode.value = false
  selectedBrand.value = null
  selectedSubs.value = []
}

function toggleSub(id: ProductCategory) {
  selectedSubs.value = selectedSubs.value.includes(id)
    ? selectedSubs.value.filter(s => s !== id)
    : [...selectedSubs.value, id]
}

function clearSubFilters() {
  selectedSubs.value = []
  sortBy.value = 'featured'
}

function openBrandsMode() {
  brandsMode.value = true
  selectedBrand.value = null
  selectedFilter.value = null
  selectedSubs.value = []
}

function selectFilter(id: ShopGroupId) {
  brandsMode.value = false
  selectedBrand.value = null
  selectedFilter.value = id
  // Keep only the pills that still belong to the new tile.
  selectedSubs.value = selectedSubs.value.filter(s => categoryInGroup(s, id))
}

function selectBrand(name: string) {
  selectedBrand.value = name
  brandsMode.value = false
  selectedFilter.value = null
  selectedSubs.value = []
}

function clearBrand() {
  selectedBrand.value = null
  brandsMode.value = true
}

const showAllActive = computed(
  () => !brandsMode.value && !selectedBrand.value && selectedFilter.value === null,
)

const brandsTileActive = computed(() => brandsMode.value || Boolean(selectedBrand.value))

/** Tile or brand only — the pills are offered from what this leaves. */
function productMatchesScope(product: any) {
  if (selectedBrand.value) {
    return (product.brand || '').trim().toLowerCase() === selectedBrand.value.trim().toLowerCase()
  }
  if (brandsMode.value) return false
  if (!selectedFilter.value) return true
  const group = shopGroups.find(g => g.id === selectedFilter.value)
  if (!group) return true
  return categoryInGroup(product.category, group.id)
}

function productMatchesFilters(product: any) {
  if (!productMatchesScope(product)) return false
  return !selectedSubs.value.length || selectedSubs.value.includes(product.category)
}

const subcategoryPills = computed(() => buildSubcategoryPills(products.value as any[], productMatchesScope))

const showSubcategoryPills = computed(
  () => !loading.value && !brandsMode.value && subcategoryPills.value.length > 0,
)

const filteredProducts = computed(() => {
  const q = searchQuery.value.trim()
  const hasSearch = Boolean(q)

  let list = products.value.filter((product: any) => {
    if (hasSearch) return true
    return productMatchesFilters(product)
  })

  if (hasSearch) {
    list = list.filter((p: any) => productMatchesSearch(p, q))
  }

  return [...list].sort(shopSortComparator(sortBy.value))
})

const showGroupedProductSections = computed(() => {
  if (selectedBrand.value) return true
  if (selectedFilter.value) return false
  return true
})

const filteredProductSections = computed(() => {
  const list = filteredProducts.value
  if (!showGroupedProductSections.value) {
    return [{ id: 'one', title: null as string | null, products: list }]
  }

  const featured = list.filter((p: any) => p.is_featured)
  const rest = list.filter((p: any) => !p.is_featured)
  const sections: Array<{ id: string; title: string | null; products: any[] }> = []

  if (featured.length) {
    sections.push({
      id: 'featured',
      title: es.value ? 'Destacados' : 'Featured',
      products: featured,
    })
  }

  for (const group of SHOP_GROUPS) {
    const productsInGroup = rest.filter((p: any) => categoryInGroup(p.category, group.id))
    if (!productsInGroup.length) continue
    sections.push({
      id: group.id,
      title: es.value ? group.title.es : group.title.en,
      products: productsInGroup,
    })
  }

  const leftover = rest.filter((p: any) => !groupForProductCategory(p.category))
  if (leftover.length) {
    sections.push({
      id: 'other',
      title: es.value ? 'Otros' : 'Other',
      products: leftover,
    })
  }

  return sections
})

const showBrandSection = computed(() => {
  if (loading.value) return false
  if (searchQuery.value.trim()) return false
  return showAllActive.value || brandsMode.value || Boolean(selectedBrand.value)
})

const showBrandsBelowProducts = computed(
  () => showBrandSection.value && showAllActive.value,
)

watch(searchQuery, (q) => {
  if (!q.trim()) return
  brandsMode.value = false
  selectedBrand.value = null
  selectedFilter.value = null
})

const stats = computed(() => ({
  total: products.value.length,
  active: products.value.filter(p => p.is_active).length,
  inactive: products.value.filter(p => !p.is_active).length,
}))

function openCreate() {
  editingId.value = null
  form.value = emptyForm()
  form.value.sku = nextNumericProductId(products.value.map(p => p.sku))
  loadedCost.value = null
  costNotice.value = null
  productImages.value = []
  formError.value = null
  panelOpen.value = true
}

function openEdit(product: any) {
  editingId.value = product.id
  form.value = {
    sku: product.sku || '',
    name: product.name || '',
    description: extractUserAppendFromStoredDescription(product.description),
    brand: product.brand || '',
    size: product.size || '',
    proveedor: product.proveedor || '',
    comentarios: product.comentarios || '',
    wholesale_cost: '',
    category: product.category || '',
    price: Number(product.price) || 0,
    stock_quantity: Number(product.stock_quantity) || 0,
    is_active: product.is_active !== false,
    is_featured: Boolean(product.is_featured),
  }
  productImages.value = Array.isArray(product.images) ? [...product.images] : []
  formError.value = null
  loadedCost.value = null
  costNotice.value = null
  void loadFormCost(product.id)
  panelOpen.value = true
}

function closePanel() {
  panelOpen.value = false
  editingId.value = null
  formError.value = null
}

function openBulkImport() {
  bulkImportOpen.value = true
}

function closeBulkImport() {
  bulkImportOpen.value = false
}

async function handleImageUpload(event: Event) {
  const input = event.target as HTMLInputElement
  if (!input.files?.length) return
  uploadingImage.value = true
  formError.value = null
  try {
    for (const file of Array.from(input.files)) {
      let uploadFile: File
      try {
        uploadFile = await compressImageForUpload(file)
      } catch (e) {
        console.error(e)
        formError.value = es.value
          ? 'No se pudo procesar la imagen. Usa JPG o PNG.'
          : 'Could not process image. Use JPG or PNG.'
        continue
      }
      const fileExt = uploadFile.name.split('.').pop() || 'jpg'
      const fileName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${fileExt}`
      const filePath = `products/${fileName}`
      const { error } = await client.storage.from('images').upload(filePath, uploadFile, {
        cacheControl: '3600',
        upsert: false,
        contentType: uploadFile.type,
      })
      if (error) {
        console.error(error)
        formError.value = es.value
          ? `No se pudo subir la foto: ${error.message}. Revisa que exista el bucket "images" en Supabase y que tu usuario admin tenga permiso.`
          : `Photo upload failed: ${error.message}. Ensure the "images" bucket exists and admins can upload to products/.`
        continue
      }
      const { data: urlData } = client.storage.from('images').getPublicUrl(filePath)
      productImages.value.push(urlData.publicUrl)
    }
  } finally {
    uploadingImage.value = false
    if (imageInput.value) imageInput.value.value = ''
  }
}

function persistableProductImages() {
  return productImages.value.filter(url => typeof url === 'string' && /^https?:\/\//i.test(url.trim()))
}

function removeImage(index: number) {
  productImages.value.splice(index, 1)
}

async function assertSkuAvailable(sku: string, excludeId?: string | null) {
  let query = client.from('products').select('id').eq('sku', sku)
  if (excludeId) query = query.neq('id', excludeId)
  const { data, error } = await query.maybeSingle()
  if (error) throw error
  if (data) {
    throw new Error(
      es.value
        ? `El ID "${sku}" ya existe. Cambia el ID en Editar o usa otro número.`
        : `Product ID "${sku}" already exists. Change it in Edit or pick another number.`,
    )
  }
}

async function saveProduct() {
  const sku = normalizeNumericProductId(form.value.sku)
  form.value.sku = sku
  if (!sku || !form.value.name.trim() || !form.value.price) {
    formError.value = es.value
      ? 'ID de producto, nombre y precio son obligatorios.'
      : 'Product ID, name, and price are required.'
    return
  }
  saving.value = true
  formError.value = null
  try {
    await assertSkuAvailable(sku, editingId.value)

    let images = persistableProductImages()
    if (productImages.value.length && !images.length) {
      formError.value = es.value
        ? 'Las fotos no están en la nube. Sube de nuevo o revisa Storage en Supabase.'
        : 'Photos were not saved to cloud storage. Re-upload or check Supabase Storage.'
      saving.value = false
      return
    }

    const description = composeProductDescription(
      {
        name: form.value.name.trim(),
        brand: form.value.brand.trim() || null,
        category: form.value.category,
        categoryName: shopCategoryLabel(form.value.category, true),
        size: form.value.size.trim() || null,
      },
      form.value.description.trim(),
    )

    const payload = {
      sku,
      name: form.value.name.trim(),
      description,
      brand: form.value.brand.trim() || null,
      size: form.value.size.trim() || null,
      proveedor: form.value.proveedor.trim() || null,
      comentarios: form.value.comentarios.trim() || '',
      category: form.value.category || null,
      price: Number(form.value.price),
      stock_quantity: Number(form.value.stock_quantity) || 0,
      is_active: form.value.is_active,
      is_featured: form.value.is_featured,
      images,
      is_service: form.value.category === 'ramps',
      requires_quote: form.value.category === 'ramps',
      updated_at: new Date().toISOString(),
    }

    let productId = editingId.value
    if (productId) {
      const { error } = await client.from('products').update(payload).eq('id', productId)
      if (error) throw error
    } else {
      const { data: created, error } = await client.from('products').insert({
        ...payload,
        min_stock_level: 0,
        max_stock_level: 9999,
      }).select('id').single()
      if (error) throw error
      productId = (created as { id: string }).id
    }

    // The cost is saved after the product: a failure here keeps the product and says so.
    const cost = parseCost(form.value.wholesale_cost)
    let costFailed: string | null = null
    if (productId && cost !== loadedCost.value) {
      const { error } = await client
        .from('product_costs')
        .upsert({ product_id: productId, wholesale_cost: cost, updated_at: new Date().toISOString() })
      if (error) costFailed = error.message
    }

    await fetchProducts()
    closePanel()
    bulkMessage.value = costFailed
      ? (es.value ? `Producto guardado, pero el precio de mayoreo no: ${costFailed}` : `Product saved, but not the wholesale price: ${costFailed}`)
      : (es.value ? 'Producto guardado.' : 'Product saved.')
  } catch (e: any) {
    console.error(e)
    formError.value = e?.message || (es.value ? 'No se pudo guardar.' : 'Could not save.')
  } finally {
    saving.value = false
  }
}

async function toggleActive(product: any) {
  try {
    const { error } = await client
      .from('products')
      .update({ is_active: !product.is_active, updated_at: new Date().toISOString() })
      .eq('id', product.id)
    if (error) throw error
    await fetchProducts()
  } catch (e) {
    console.error(e)
  }
}

const togglingFeaturedId = ref<string | null>(null)

async function toggleFeatured(product: any) {
  if (togglingFeaturedId.value === product.id) return
  togglingFeaturedId.value = product.id
  const next = !product.is_featured
  product.is_featured = next
  try {
    const { error } = await client
      .from('products')
      .update({ is_featured: next, updated_at: new Date().toISOString() })
      .eq('id', product.id)
    if (error) throw error
  } catch (e) {
    product.is_featured = !next
    console.error(e)
  } finally {
    togglingFeaturedId.value = null
  }
}

async function deleteProduct(product: any) {
  const msg = es.value
    ? `¿Eliminar "${product.name}" del catálogo?`
    : `Delete "${product.name}" from the catalog?`
  if (!confirm(msg)) return
  try {
    const { error } = await client.from('products').delete().eq('id', product.id)
    if (error) throw error
    await fetchProducts()
  } catch (e) {
    console.error(e)
  }
}

/** Main category picked in the product dialog; the subcategory list follows it. */
const formGroup = ref<ShopGroupId | null>(null)

watch(() => form.value.category, (category) => {
  const id = groupForProductCategory(category)?.id
  if (id) formGroup.value = id
}, { immediate: true })

const formCategoryOptions = computed(() =>
  formGroup.value
    ? dbCategoryOptions.value.filter(c => c.shop_group === formGroup.value)
    : dbCategoryOptions.value,
)

function onShopGroupPick(groupId: ShopGroupId) {
  formGroup.value = groupId
  if (!categoryInGroup(form.value.category, groupId)) {
    // First subcategory of that main category; none yet → leave empty so they add one.
    const first = dbCategoryOptions.value.find(c => c.shop_group === groupId)?.id
    form.value.category = (first || '') as ProductCategory
  }
}

/** Category manager dialog: from the Productos view, or from the product dialog. */
const categoryManagerOpen = ref(false)
const categoryManagerForForm = ref(false)

const categoryCounts = computed(() => {
  const counts: Record<string, number> = {}
  for (const p of products.value as any[]) {
    if (p.category) counts[p.category] = (counts[p.category] || 0) + 1
  }
  return counts
})

const formAssignTarget = computed(() =>
  categoryManagerForForm.value
    ? { id: editingId.value || 'new', name: form.value.name || (es.value ? 'este producto' : 'this product'), category: form.value.category || null }
    : null,
)

function openCategoryManager(fromForm = false) {
  categoryManagerForForm.value = fromForm
  categoryManagerOpen.value = true
}

function onFormCategoryCreated(id: string) {
  form.value.category = id as ProductCategory
}

watch(categoryManagerOpen, (isOpen) => {
  if (!isOpen) categoryManagerForForm.value = false
})

function cloneBulkRows(rows: ParsedShopProductRow[]): ParsedShopProductRow[] {
  return rows.map(r => ({ ...r }))
}

function refreshBulkValidation() {
  const { rows, duplicateCount, duplicateGroups } = dedupeShopProductRows(bulkEditRows.value)
  bulkImportReadyRows.value = rows
  bulkDuplicateGroups.value = duplicateGroups
  const importIssues = validateRowsForImport(rows, bulkExistingByMatchKey.value)
  applyBulkIssueFeedback(importIssues, duplicateCount)
}

function initBulkEditorFromParse(parsed: ParseShopProductCsvResult) {
  const source = parsed.allRows?.length ? parsed.allRows : parsed.rows
  bulkEditRows.value = cloneBulkRows(source)
  refreshBulkValidation()
}

function onBulkEditRowsUpdate(rows: ParsedShopProductRow[]) {
  bulkEditRows.value = rows
  refreshBulkValidation()
}

function clearBulkEditor() {
  bulkEditRows.value = []
  bulkImportReadyRows.value = []
  bulkDuplicateGroups.value = []
  bulkExistingByMatchKey.value = new Map()
}

function applyBulkIssueFeedback(allIssues: BulkImportIssue[], duplicateCount: number) {
  const { summary, details } = summarizeBulkImportIssues(allIssues, es.value)
  bulkImportErrors.value = summary
  bulkImportErrorDetails.value = details
  bulkDuplicateCount.value = duplicateCount
  bulkImportWarnings.value = summarizeBulkImportWarnings(duplicateCount, es.value)
}

async function onBulkFileSelected(event: Event) {
  bulkMessage.value = null
  bulkImportErrors.value = []
  bulkImportErrorDetails.value = []
  bulkImportWarnings.value = null
  bulkDuplicateCount.value = 0
  clearBulkEditor()
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  bulkSelectedFileName.value = file.name
  if (!/\.xlsx$/i.test(file.name)) {
    bulkPreview.value = null
    applyBulkIssueFeedback(
      [
        {
          row: 0,
          kind: 'other',
          detail: es.value
            ? 'Solo archivos Excel (.xlsx). Guarda el libro como «Libro de Excel (.xlsx)» y vuelve a subirlo.'
            : 'Excel (.xlsx) files only. Save the workbook as «Excel Workbook (.xlsx)» and upload again.',
        },
      ],
      0,
    )
    if (bulkFileInput.value) bulkFileInput.value.value = ''
    return
  }
  let parsed: ParseShopProductCsvResult
  try {
    const { parseShopProductXlsx } = await import('~/utils/shopProductBulkXlsx')
    parsed = await parseShopProductXlsx(await file.arrayBuffer())
  } catch {
    bulkPreview.value = null
    applyBulkIssueFeedback(
      [
        {
          row: 0,
          kind: 'other',
          detail: es.value
            ? 'No se pudo leer el Excel. Cierra el archivo en Excel, guarda de nuevo como .xlsx e intenta otra vez.'
            : 'Could not read the Excel file. Close it in Excel, save again as .xlsx, and retry.',
        },
      ],
      0,
    )
    if (bulkFileInput.value) bulkFileInput.value.value = ''
    return
  }
  if (parsed.issues.length) {
    bulkPreview.value = parsed
    for (const p of (await client.from('products').select('*')).data || []) {
      bulkExistingByMatchKey.value.set(bulkProductMatchKey(p.name, p.brand, p.size), p)
    }
    if (parsed.allRows?.length) initBulkEditorFromParse(parsed)
    applyBulkIssueFeedback(parsed.issues, parsed.duplicateCount)
    if (bulkFileInput.value) bulkFileInput.value.value = ''
    return
  }
  const { data: existingProducts } = await client.from('products').select('*')
  bulkExistingByMatchKey.value = new Map()
  for (const p of existingProducts || []) {
    bulkExistingByMatchKey.value.set(bulkProductMatchKey(p.name, p.brand, p.size), p)
  }
  const importIssues = validateRowsForImport(parsed.rows, bulkExistingByMatchKey.value)
  bulkPreview.value = parsed
  initBulkEditorFromParse(parsed)
  applyBulkIssueFeedback(importIssues, parsed.duplicateCount)
  if (bulkFileInput.value) bulkFileInput.value.value = ''
}

async function runBulkImport() {
  if (!bulkImportReadyRows.value.length || bulkImportErrors.value.length) return
  bulkImporting.value = true
  bulkMessage.value = null
  try {
    const { data: catalogExisting, error: fetchErr } = await client.from('products').select('*')
    if (fetchErr) throw fetchErr
    const built = buildBulkImportPayloads(bulkImportReadyRows.value, catalogExisting || [])
    if (built.errors.length) {
      applyBulkIssueFeedback(
        built.errors.map((msg, i) => ({ row: 0, kind: 'other' as const, detail: msg })),
        0,
      )
      bulkMessage.value = es.value ? 'Revisa los errores antes de importar.' : 'Fix errors before importing.'
      return
    }
    const { error } = await client.from('products').upsert(built.payloads, { onConflict: 'sku' })
    if (error) throw error
    bulkMessage.value = es.value
      ? `Listo: ${built.created} nuevos (ID asignado automático), ${built.updated} actualizados (mismo nombre/marca/talla).`
      : `Done: ${built.created} created (auto ID), ${built.updated} updated (same name/brand/size).`
    bulkPreview.value = null
    clearBulkEditor()
    bulkImportErrors.value = []
    bulkImportErrorDetails.value = []
    bulkImportWarnings.value = null
    bulkDuplicateCount.value = 0
    bulkSelectedFileName.value = null
    await fetchProducts()
  } catch (e: any) {
    bulkMessage.value = e?.message || (es.value ? 'Error en importación.' : 'Import failed.')
  } finally {
    bulkImporting.value = false
  }
}

async function downloadCatalogExport() {
  const { catalogToXlsxBlob, triggerBlobDownload } = await import('~/utils/shopProductBulkXlsx')
  const blob = await catalogToXlsxBlob(products.value)
  triggerBlobDownload(blob, `skateshop-catalog-${new Date().toISOString().slice(0, 10)}.xlsx`)
  bulkMessage.value = es.value
    ? 'Excel exportado. Edítalo y vuelve a importar el .xlsx.'
    : 'Excel exported. Edit it and re-import the .xlsx.'
}

async function downloadSkateshopTemplate() {
  const { skateshopTemplateXlsxBlob, triggerBlobDownload } = await import('~/utils/shopProductBulkXlsx')
  const blob = await skateshopTemplateXlsxBlob()
  triggerBlobDownload(blob, 'skateshop-products-template.xlsx')
}

const productPhotoUploadHint = computed(() =>
  es.value
    ? `Fotos aquí (no van en el Excel). Máx. ${PRODUCT_PHOTO_UPLOAD.maxWidth}px.`
    : `Photos here (not in the Excel file). Max ${PRODUCT_PHOTO_UPLOAD.maxWidth}px.`,
)
</script>

<template>
  <div class="min-h-screen bg-black pb-24">
    <MemberStaffPageHeader
      title="Skateshop"
      :subtitle="es ? 'Administra el catálogo que se muestra en la tienda' : 'Manage the catalog shown in the shop'"
    >
      <template #actions>
        <NuxtLink
          to="/skateshop"
          class="px-3 py-2 rounded-xl border border-gray-700 text-sm font-semibold text-gray-200"
        >
          {{ es ? 'Ver tienda' : 'View shop' }}
        </NuxtLink>
        <button
          type="button"
          class="px-3 py-2 rounded-xl border border-gray-700 text-sm font-semibold text-gray-200"
          @click="openBulkImport"
        >
          {{ es ? 'Importar' : 'Import' }}
        </button>
        <button
          type="button"
          class="px-4 py-2.5 rounded-xl bg-acid text-charcoal text-sm font-semibold"
          @click="openCreate"
        >
          + {{ es ? 'Producto' : 'Product' }}
        </button>
      </template>
    </MemberStaffPageHeader>
    <div class="max-w-7xl mx-auto px-4 lg:px-6 py-6 space-y-6">

      <div class="flex flex-wrap items-center gap-3">
      <div class="inline-flex rounded-xl border border-gray-700 p-1 bg-gray-950">
        <button
          type="button"
          class="px-4 py-1.5 rounded-lg text-sm font-bold"
          :class="catalogView === 'cards' ? 'bg-acid text-charcoal' : 'text-gray-400'"
          @click="catalogView = 'cards'"
        >
          {{ es ? 'Productos' : 'Products' }}
        </button>
        <button
          type="button"
          class="px-4 py-1.5 rounded-lg text-sm font-bold"
          :class="catalogView === 'table' ? 'bg-acid text-charcoal' : 'text-gray-400'"
          @click="catalogView = 'table'"
        >
          {{ es ? 'Tabla' : 'Table' }}
        </button>
      </div>

      <div
        v-if="catalogView === 'table'"
        class="inline-flex rounded-xl border border-gray-700 p-1 bg-gray-950"
        role="group"
        :aria-label="es ? 'Columnas de la tabla' : 'Table columns'"
      >
        <button
          type="button"
          class="px-4 py-1.5 rounded-lg text-sm font-bold"
          :class="tableAudience === 'client' ? 'bg-acid text-charcoal' : 'text-gray-400'"
          @click="tableAudience = 'client'"
        >
          {{ es ? 'Cliente' : 'Client' }}
        </button>
        <button
          type="button"
          class="px-4 py-1.5 rounded-lg text-sm font-bold"
          :class="tableAudience === 'supplier' ? 'bg-acid text-charcoal' : 'text-gray-400'"
          @click="tableAudience = 'supplier'"
        >
          🔒 {{ es ? 'Proveedor' : 'Supplier' }}
        </button>
      </div>
      </div>

      <div class="grid grid-cols-3 gap-3">
        <div class="rounded-xl border border-gray-800 bg-gray-900 p-3 text-center">
          <p class="text-xl font-black text-white">{{ stats.total }}</p>
          <p class="text-xs text-gray-500">{{ es ? 'Total' : 'Total' }}</p>
        </div>
        <div class="rounded-xl border border-gray-800 bg-gray-900 p-3 text-center">
          <p class="text-xl font-black text-glass-green">{{ stats.active }}</p>
          <p class="text-xs text-gray-500">{{ es ? 'En tienda' : 'Live' }}</p>
        </div>
        <div class="rounded-xl border border-gray-800 bg-gray-900 p-3 text-center">
          <p class="text-xl font-black text-gray-400">{{ stats.inactive }}</p>
          <p class="text-xs text-gray-500">{{ es ? 'Ocultos' : 'Hidden' }}</p>
        </div>
      </div>

      <div v-show="catalogView === 'cards'" class="flex flex-col gap-6">
      <div class="order-1 space-y-3">
        <input
          v-model="searchQuery"
          type="search"
          class="w-full px-4 py-2.5 rounded-xl bg-gray-900 border border-gray-700 text-white text-sm placeholder-gray-500 focus:outline-none focus:border-gold-400"
          :placeholder="es ? 'Buscar en todas las categorías…' : 'Search all categories…'"
        />
        <ShopCategoryFilter
          :selected-filter="selectedFilter"
          show-brands
          :brands-active="brandsTileActive"
          :show-all-active="showAllActive"
          @all="selectAll"
          @filter="selectFilter"
          @brands="openBrandsMode"
        />
        <div class="flex justify-center">
          <button
            type="button"
            class="text-xs font-bold text-acid underline underline-offset-4 hover:text-white"
            @click="openCategoryManager()"
          >
            {{ es ? '⚙ Categorías y subcategorías' : '⚙ Categories and subcategories' }}
          </button>
        </div>
        <ShopSubcategoryPills
          v-if="showSubcategoryPills"
          on-dark
          :pills="subcategoryPills"
          :selected="selectedSubs"
          :sort="sortBy"
          :hide-pills="Boolean(searchQuery.trim())"
          @toggle="toggleSub"
          @clear="clearSubFilters"
          @update:sort="sortBy = $event"
        />
        <p class="text-xs text-gray-500 text-center sm:text-left">
          {{
            searchQuery.trim()
              ? (es
                ? `Buscando en todo el catálogo · ${filteredProducts.length} resultado${filteredProducts.length === 1 ? '' : 's'}`
                : `Searching the full catalog · ${filteredProducts.length} result${filteredProducts.length === 1 ? '' : 's'}`)
              : brandsMode
                ? (es ? 'Elige una marca para filtrar el catálogo' : 'Pick a brand to filter the catalog')
                : (es
                  ? `Mostrando ${filteredProducts.length} de ${stats.total}`
                  : `Showing ${filteredProducts.length} of ${stats.total}`)
          }}
        </p>
      </div>

      <!-- Brand logos: only Todo or Marcas, never while searching -->
      <section
        v-if="showBrandSection"
        class="rounded-2xl border border-gray-800 bg-gray-900 p-4 space-y-3"
        :class="showBrandsBelowProducts ? 'order-3' : 'order-2'"
      >
        <div class="flex items-start justify-between gap-3">
          <div>
            <h2 class="font-bold text-white">{{ es ? 'Marcas' : 'Brands' }}</h2>
            <p class="text-xs text-gray-500 mt-0.5">
              {{ es
                ? 'Sube el logo de cada marca. Toca una marca para filtrar el catálogo.'
                : 'Upload each brand logo. Tap a brand to filter the catalog.' }}
            </p>
          </div>
        </div>
        <input
          ref="brandFileInput"
          type="file"
          accept="image/*"
          class="hidden"
          @change="handleBrandLogoUpload"
        />
        <p
          v-if="brandError"
          class="rounded-xl border border-flame-500/40 bg-flame-500/10 px-3 py-2 text-xs text-flame-400 break-words"
        >
          {{ brandError }}
        </p>
        <p v-if="!catalogBrands.length" class="text-sm text-gray-500">
          {{ es
            ? 'Agrega un campo Marca a tus productos para verlas aquí.'
            : 'Add a Brand field on products to see them here.' }}
        </p>
        <div v-else class="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          <div
            v-for="name in catalogBrands"
            :key="name"
            class="flex items-center gap-3 rounded-xl border bg-black/40 p-3 cursor-pointer transition-colors"
            :class="selectedBrand === name
              ? 'border-gold-400'
              : 'border-gray-800 hover:border-gray-600'"
            @click="selectBrand(name)"
          >
            <div class="w-14 h-14 rounded-lg bg-white overflow-hidden shrink-0 flex items-center justify-center p-1">
              <img
                v-if="brandLogo(name)"
                :src="brandLogo(name)!"
                :alt="name"
                class="max-w-full max-h-full object-contain"
              />
              <div v-else class="w-full h-full flex items-center justify-center text-[10px] text-gray-500 text-center px-1 bg-gray-800 rounded-md">
                {{ es ? 'Sin logo' : 'No logo' }}
              </div>
            </div>
            <div class="min-w-0 flex-1">
              <p class="font-bold text-white text-sm truncate uppercase">{{ name }}</p>
              <button
                type="button"
                class="mt-1 text-xs font-bold text-gold-400 hover:text-gold-300 disabled:opacity-50"
                :disabled="uploadingBrand === name"
                @click.stop="triggerBrandUpload(name)"
              >
                {{ uploadingBrand === name
                  ? (es ? 'Subiendo…' : 'Uploading…')
                  : (brandLogo(name) ? (es ? 'Cambiar logo' : 'Change logo') : (es ? 'Subir logo' : 'Upload logo')) }}
              </button>
            </div>
          </div>
        </div>
      </section>

      <div
        class="space-y-6"
        :class="showBrandsBelowProducts ? 'order-2' : 'order-3'"
      >
      <div
        v-if="selectedBrand"
        class="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-gray-950 px-4 py-3"
      >
        <p class="text-sm text-gray-300">
          <span class="text-gray-500">{{ es ? 'Marca' : 'Brand' }}:</span>
          <span class="font-black text-white uppercase ml-2">{{ selectedBrand }}</span>
        </p>
        <button
          type="button"
          class="text-xs font-bold text-gold-400 hover:text-gold-300"
          @click="clearBrand"
        >
          {{ es ? 'Cambiar marca' : 'Change brand' }}
        </button>
      </div>

      <div v-if="loading" class="py-16 text-center">
        <div class="w-8 h-8 border-2 border-gold-400 border-t-transparent rounded-full animate-spin mx-auto" />
      </div>

      <div
        v-else-if="brandsMode && !searchQuery.trim()"
        class="rounded-2xl border border-gray-800 bg-gray-900 p-10 text-center"
      >
        <p class="text-gray-400">
          {{ es ? 'Elige una marca arriba para ver sus productos.' : 'Pick a brand above to see its products.' }}
        </p>
      </div>

      <div v-else-if="!filteredProducts.length" class="rounded-2xl border border-gray-800 bg-gray-900 p-10 text-center">
        <p class="text-gray-400 mb-4">
          {{
            !products.length
              ? (es ? 'No hay productos. Agrega el primero.' : 'No products yet. Add the first one.')
              : searchQuery.trim()
                ? (es ? 'Ningún producto coincide con tu búsqueda.' : 'No products match your search.')
                : (es ? 'No hay productos con este filtro.' : 'No products match this filter.')
          }}
        </p>
        <button
          v-if="products.length"
          type="button"
          class="px-4 py-2 rounded-xl border border-gold-400/40 text-gold-400 text-sm font-bold"
          @click="selectAll(); searchQuery = ''"
        >
          {{ es ? 'Ver todos' : 'Show all' }}
        </button>
        <button
          v-else
          type="button"
          class="px-4 py-2 rounded-xl bg-gold-400 text-black text-sm font-bold"
          @click="openCreate"
        >
          + {{ es ? 'Agregar producto' : 'Add product' }}
        </button>
      </div>

      <div v-else class="space-y-8">
        <div
          v-for="productGroup in filteredProductSections"
          :key="productGroup.id"
          class="space-y-3"
        >
          <h2
            v-if="productGroup.title"
            class="text-sm font-black uppercase tracking-wide text-gold-400"
          >
            {{ productGroup.title }}
          </h2>
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 items-start">
            <article
              v-for="product in productGroup.products"
              :key="product.id"
              class="rounded-xl border border-gray-800 bg-gray-900 overflow-hidden flex flex-col"
            >
              <div class="relative h-72 bg-white overflow-hidden">
                <img
                  v-if="productImageUrl(product)"
                  :src="productImageUrl(product)!"
                  :alt="product.name"
                  class="absolute inset-0 w-full h-full object-contain p-2"
                />
                <div v-else class="absolute inset-0 flex items-center justify-center text-xs text-gray-500 bg-gray-800">
                  {{ es ? 'Sin foto' : 'No photo' }}
                </div>
                <button
                  type="button"
                  class="absolute top-1.5 left-1.5 w-8 h-8 rounded-full bg-black/70 flex items-center justify-center hover:bg-black/85 disabled:opacity-50"
                  :title="product.is_featured
                    ? (es ? 'Quitar de destacados' : 'Remove from featured')
                    : (es ? 'Marcar como destacado' : 'Mark as featured')"
                  :disabled="togglingFeaturedId === product.id"
                  @click="toggleFeatured(product)"
                >
                  <svg
                    class="w-4 h-4"
                    :class="product.is_featured ? 'text-gold-400' : 'text-white/70'"
                    viewBox="0 0 24 24"
                    :fill="product.is_featured ? 'currentColor' : 'none'"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      d="M12 17.27 18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z"
                    />
                  </svg>
                </button>
                <span
                  class="absolute top-1.5 right-1.5 text-[9px] font-bold uppercase px-1.5 py-0.5 rounded"
                  :class="product.is_active ? 'bg-black/75 text-glass-green' : 'bg-black/75 text-gray-300'"
                >
                  {{ product.is_active ? (es ? 'En tienda' : 'Live') : (es ? 'Oculto' : 'Hidden') }}
                </span>
              </div>
              <div class="p-3 min-w-0">
                <h2 class="text-sm font-bold text-white leading-snug line-clamp-2">{{ product.name }}</h2>
                <p class="text-[11px] text-gray-500 font-mono mt-0.5">{{ product.sku }}</p>
                <p class="text-[11px] text-gray-500 mt-0.5 truncate">
                  {{ es ? groupForCategory(product.category)?.title.es : groupForCategory(product.category)?.title.en }}
                  <span v-if="product.brand"> · {{ product.brand }}</span>
                </p>
                <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <span class="max-w-full truncate rounded-full bg-gold-400/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-gold-400">
                    {{ shopCategoryLabel(product.category, es) }}
                  </span>
                  <span
                    v-if="productSizeLabel(product.size, es)"
                    class="max-w-full truncate rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-gray-200"
                    :title="productSizeLabel(product.size, es)"
                  >
                    {{ productSizeLabel(product.size, es) }}
                  </span>
                </div>
                <p v-if="product.proveedor" class="text-[11px] text-amber-200/70 truncate mt-0.5">
                  {{ es ? 'Proveedor' : 'Supplier' }}: {{ product.proveedor }}
                </p>
                <p class="text-sm mt-2">
                  <span class="font-bold text-gold-400">{{ formatPrice(product.price) }}</span>
                  <span class="text-gray-500 ml-2">Stock: {{ product.stock_quantity }}</span>
                </p>
                <div class="mt-2 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    class="px-2 py-1 rounded-lg bg-gray-800 text-[11px] font-bold text-gray-200 hover:text-white"
                    @click="openEdit(product)"
                  >
                    {{ es ? 'Editar' : 'Edit' }}
                  </button>
                  <button
                    type="button"
                    class="px-2 py-1 rounded-lg bg-gray-800 text-[11px] font-bold"
                    :class="product.is_active ? 'text-gray-300' : 'text-glass-green'"
                    @click="toggleActive(product)"
                  >
                    {{ product.is_active ? (es ? 'Ocultar' : 'Hide') : (es ? 'Publicar' : 'Publish') }}
                  </button>
                  <button
                    type="button"
                    class="px-2 py-1 rounded-lg bg-gray-800 text-[11px] font-bold text-flame-500"
                    @click="deleteProduct(product)"
                  >
                    {{ es ? 'Borrar' : 'Delete' }}
                  </button>
                </div>
              </div>
            </article>
          </div>
        </div>
      </div>
      </div>
      </div>

      <AdminShopCatalogTable
        v-show="catalogView === 'table'"
        :products="products"
        :supplier-view="tableAudience === 'supplier'"
        @refresh="fetchProducts"
        @edit="openEdit"
      />
    </div>

    <!-- Bulk import modal -->
    <Teleport to="body">
      <div
        v-if="bulkImportOpen"
        class="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-black/70 p-4"
        @click.self="closeBulkImport"
      >
        <div class="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl border border-gray-700 bg-gray-950 shadow-2xl">
          <div class="sticky top-0 z-10 flex items-center justify-between px-5 py-4 border-b border-gray-800 bg-gray-950">
            <div class="min-w-0 pr-3">
              <h3 class="text-lg font-black text-white">
                {{ es ? 'Importación masiva' : 'Bulk import' }}
              </h3>
              <p class="text-[11px] text-gray-500 mt-0.5">
                {{
                  es
                    ? 'Plantilla = solo encabezados. Una hoja «Productos», columnas A–K.'
                    : 'Template = headers only. One «Productos» sheet, columns A–K.'
                }}
              </p>
            </div>
            <button type="button" class="text-gray-400 hover:text-white shrink-0" @click="closeBulkImport">✕</button>
          </div>

          <div class="p-5 space-y-3">
            <AdminCollapsible :title="es ? 'Ayuda' : 'Help'">
              <p class="text-[11px] text-gray-500 leading-relaxed">
                {{
                  es
                    ? 'Fila 1 = encabezados (nombre, marca, categoria…). Copia tus productos desde WordPress y pégalos desde la fila 2. No cambies la fila 1.'
                    : 'Row 1 = headers (nombre, marca, categoria…). Copy products from WordPress and paste from row 2. Do not change row 1.'
                }}
              </p>
            </AdminCollapsible>
            <div class="flex flex-wrap gap-2">
              <button
                type="button"
                class="px-4 py-2 rounded-xl border border-white/20 text-sm font-bold text-gray-200 hover:border-gold-400/50 disabled:opacity-50"
                :disabled="!products.length"
                @click="downloadCatalogExport"
              >
                {{ es ? 'Exportar catálogo Excel' : 'Export catalog Excel' }}
              </button>
              <button
                type="button"
                class="px-4 py-2 rounded-xl border border-gold-400/40 text-gold-400 text-sm font-bold hover:bg-gold-400/10"
                @click="downloadSkateshopTemplate"
              >
                {{ es ? 'Plantilla Excel' : 'Excel template' }}
              </button>
              <label class="px-4 py-2 rounded-xl bg-gray-800 text-sm font-bold text-gray-200 cursor-pointer hover:text-white">
                {{ es ? 'Elegir Excel…' : 'Choose Excel…' }}
                <input
                  ref="bulkFileInput"
                  type="file"
                  accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  class="hidden"
                  @change="onBulkFileSelected"
                />
              </label>
              <button
                type="button"
                class="px-4 py-2 rounded-xl bg-gold-400 text-black text-sm font-bold disabled:opacity-50"
                :disabled="bulkImporting || !bulkImportReadyRows.length || bulkImportErrors.length > 0"
                @click="runBulkImport"
              >
                {{ bulkImporting ? (es ? 'Importando…' : 'Importing…') : (es ? 'Importar filas' : 'Import rows') }}
              </button>
            </div>
            <p v-if="bulkSelectedFileName" class="text-[11px] text-gray-500 truncate" :title="bulkSelectedFileName">
              {{ es ? 'Archivo' : 'File' }}: {{ bulkSelectedFileName }}
              <span v-if="/\(\d+\)(?=\.xlsx$)/i.test(bulkSelectedFileName)" class="text-gray-600">
                — {{ es ? 'copia Windows; OK' : 'Windows copy; OK' }}
              </span>
            </p>
            <div
              v-if="bulkImportErrors.length"
              class="rounded-xl border border-flame-500/40 bg-flame-500/10 p-3 space-y-2"
            >
              <p class="text-sm font-bold text-flame-400">
                {{
                  bulkEditRows.length
                    ? (es ? 'Corrige en la tabla de abajo (o en Excel y vuelve a subir):' : 'Fix in the table below (or in Excel and re-upload):')
                    : (es ? 'Corrige en Excel y vuelve a subir el archivo:' : 'Fix in Excel and upload again:')
                }}
              </p>
              <ul class="text-sm text-flame-100/90 list-disc pl-4 space-y-2">
                <li v-for="(err, i) in bulkImportErrors" :key="'e' + i">{{ err }}</li>
              </ul>
              <AdminCollapsible
                v-if="bulkImportErrorDetails.length"
                bare
                :title="es ? 'Detalle por fila' : 'Row details'"
                :meta="bulkImportErrorDetails.length"
              >
                <ul class="space-y-0.5 max-h-32 overflow-y-auto text-xs text-gray-500">
                  <li v-for="(d, i) in bulkImportErrorDetails" :key="'d' + i">{{ d }}</li>
                </ul>
              </AdminCollapsible>
            </div>
            <p v-if="bulkImportReadyRows.length && !bulkImportErrors.length" class="text-sm text-glass-green">
              {{ bulkImportReadyRows.length }}
              {{ es ? ' productos listos para importar.' : ' products ready to import.' }}
            </p>
            <p v-else-if="bulkImportReadyRows.length" class="text-sm text-gray-400">
              {{ bulkImportReadyRows.length }}
              {{ es ? ' productos cuando corrijas los errores.' : ' products once errors are fixed.' }}
            </p>
            <p v-if="bulkImportWarnings && bulkEditRows.length" class="text-xs text-amber-200/80 mt-1">
              {{ bulkImportWarnings }}
            </p>
            <MemberBulkImportEditor
              v-if="bulkEditRows.length"
              :rows="bulkEditRows"
              :duplicate-groups="bulkDuplicateGroups"
              :es="es"
              @update:rows="onBulkEditRowsUpdate"
            />
            <p v-if="bulkMessage" class="text-sm text-gray-300">{{ bulkMessage }}</p>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- Add / Edit panel -->
    <Teleport to="body">
      <div
        v-if="panelOpen"
        class="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-black/70 p-4"
        @click.self="closePanel"
      >
        <div class="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-gray-700 bg-gray-950 shadow-2xl">
          <div class="sticky top-0 z-10 flex items-center justify-between px-5 py-4 border-b border-gray-800 bg-gray-950">
            <h3 class="text-lg font-black text-white">
              {{
                editingId
                  ? (es ? 'Editar producto' : 'Edit product')
                  : (es ? 'Nuevo producto' : 'New product')
              }}
            </h3>
            <button type="button" class="text-gray-400 hover:text-white" @click="closePanel">✕</button>
          </div>

          <div class="p-5 space-y-4">
            <div>
              <label class="block text-xs text-gray-400 mb-2">
                {{ es ? 'Fotos' : 'Photos' }}
              </label>
              <p class="text-[11px] text-gray-500 mb-2">{{ productPhotoUploadHint }}</p>
              <div v-if="productImages.length" class="grid grid-cols-3 gap-2 mb-2">
                <div
                  v-for="(img, idx) in productImages"
                  :key="img + idx"
                  class="relative aspect-square rounded-xl overflow-hidden bg-white"
                >
                  <img :src="img" class="w-full h-full object-contain p-1" alt="" />
                  <button
                    type="button"
                    class="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/70 text-white text-xs"
                    @click="removeImage(idx)"
                  >
                    ✕
                  </button>
                </div>
              </div>
              <label class="block border border-dashed border-gray-700 rounded-xl p-4 text-center cursor-pointer hover:border-gold-400">
                <input
                  ref="imageInput"
                  type="file"
                  accept="image/*"
                  multiple
                  class="hidden"
                  :disabled="uploadingImage"
                  @change="handleImageUpload"
                />
                <span class="text-sm text-gray-400">
                  {{
                    uploadingImage
                      ? (es ? 'Subiendo…' : 'Uploading…')
                      : (es ? 'Toca para agregar fotos' : 'Tap to add photos')
                  }}
                </span>
              </label>
            </div>

            <div>
              <label class="block text-xs text-gray-400 mb-1">
                {{ es ? 'ID de producto (SKU)' : 'Product ID (SKU)' }} *
              </label>
              <input
                v-model="form.sku"
                type="text"
                class="w-full px-3 py-2.5 rounded-xl bg-gray-900 border border-gray-700 text-white text-sm font-mono uppercase"
                :placeholder="es ? 'Ej. 001' : 'e.g. 001'"
              />
            </div>

            <div>
              <label class="block text-xs text-gray-400 mb-1">{{ es ? 'Nombre' : 'Name' }} *</label>
              <input
                v-model="form.name"
                type="text"
                class="w-full px-3 py-2.5 rounded-xl bg-gray-900 border border-gray-700 text-white text-sm"
              />
            </div>

            <div>
              <label class="block text-xs text-gray-400 mb-1">{{ es ? 'Marca' : 'Brand' }}</label>
              <input
                v-model="form.brand"
                type="text"
                class="w-full px-3 py-2.5 rounded-xl bg-gray-900 border border-gray-700 text-white text-sm"
              />
            </div>

            <div>
              <label class="block text-xs text-gray-400 mb-1">
                {{ es ? 'Tamaño / medida' : 'Size' }}
              </label>
              <input
                v-model="form.size"
                type="text"
                class="w-full px-3 py-2.5 rounded-xl bg-gray-900 border border-gray-700 text-white text-sm"
                :placeholder="es ? 'Ej. 8.25, M, 54mm' : 'e.g. 8.25, M, 54mm'"
              />
            </div>

            <div>
              <label class="block text-xs text-gray-400 mb-1">
                {{ es ? 'Categoría en la tienda' : 'Shop category' }}
              </label>
              <div class="grid grid-cols-2 gap-2 mb-2">
                <button
                  v-for="g in shopGroups"
                  :key="g.id"
                  type="button"
                  class="px-3 py-2 rounded-xl text-xs font-bold border transition-colors"
                  :class="(formGroup || groupForCategory(form.category)?.id) === g.id
                    ? 'border-gold-400 bg-gold-400/10 text-gold-400'
                    : 'border-gray-700 text-gray-400'"
                  @click="onShopGroupPick(g.id)"
                >
                  {{ es ? g.title.es : g.title.en }}
                </button>
              </div>
              <select
                v-model="form.category"
                class="w-full px-3 py-2.5 rounded-xl bg-gray-900 border border-gray-700 text-white text-sm"
              >
                <option v-if="!form.category" value="">
                  {{ formCategoryOptions.length
                    ? (es ? '⚠ Elige una subcategoría' : '⚠ Pick a subcategory')
                    : (es ? '⚠ Esta categoría principal aún no tiene subcategorías' : '⚠ This main category has no subcategories yet') }}
                </option>
                <option v-for="opt in formCategoryOptions" :key="opt.id" :value="opt.id">
                  {{ es ? opt.name_es : opt.name_en }}
                </option>
              </select>
              <button
                type="button"
                class="mt-1.5 text-xs font-bold text-acid underline underline-offset-4 hover:text-white"
                @click="openCategoryManager(true)"
              >
                {{ es ? '＋ Nueva categoría / editar categorías' : '＋ New category / edit categories' }}
              </button>
            </div>

            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block text-xs text-gray-400 mb-1">
                  {{ es ? 'Precio (MXN)' : 'Price (MXN)' }} *
                </label>
                <input
                  v-model.number="form.price"
                  type="number"
                  min="0"
                  step="0.01"
                  class="w-full px-3 py-2.5 rounded-xl bg-gray-900 border border-gray-700 text-white text-sm"
                />
              </div>
              <div>
                <label class="block text-xs text-gray-400 mb-1">Stock</label>
                <input
                  v-model.number="form.stock_quantity"
                  type="number"
                  min="0"
                  step="1"
                  class="w-full px-3 py-2.5 rounded-xl bg-gray-900 border border-gray-700 text-white text-sm"
                />
              </div>
            </div>

            <div>
              <label class="block text-xs text-gray-400 mb-1">
                {{ es ? 'Descripción en tienda (automática)' : 'Store description (auto)' }}
              </label>
              <p class="text-xs text-gray-500 whitespace-pre-line rounded-xl bg-gray-900/80 border border-gray-800 p-3 mb-2 max-h-32 overflow-y-auto">
                {{ autoDescriptionPreview || (es ? 'Completa nombre y categoría para ver la vista previa.' : 'Fill name and category to preview.') }}
              </p>
              <label class="block text-xs text-gray-400 mb-1">
                {{ es ? 'Notas extra (opcional)' : 'Extra notes (optional)' }}
              </label>
              <textarea
                v-model="form.description"
                rows="2"
                class="w-full px-3 py-2.5 rounded-xl bg-gray-900 border border-gray-700 text-white text-sm resize-y"
                :placeholder="es ? 'Se añaden debajo del texto automático en /skateshop' : 'Appended below auto text on /skateshop'"
              />
            </div>

            <div class="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 space-y-3">
              <p class="text-xs font-bold text-amber-200/90">
                {{ es ? 'Solo admin (no se muestra en la tienda)' : 'Admin only (not shown in the shop)' }}
              </p>
              <div class="grid grid-cols-2 gap-3">
                <div>
                  <label for="form-proveedor" class="block text-xs text-gray-400 mb-1">Proveedor</label>
                  <input
                    id="form-proveedor"
                    v-model="form.proveedor"
                    type="text"
                    class="w-full px-3 py-2.5 rounded-xl bg-gray-900 border border-gray-700 text-white text-sm"
                  />
                </div>
                <div>
                  <label for="form-wholesale" class="block text-xs text-gray-400 mb-1">
                    {{ es ? 'Precio mayoreo (MXN)' : 'Wholesale price (MXN)' }}
                  </label>
                  <input
                    id="form-wholesale"
                    v-model="form.wholesale_cost"
                    type="number"
                    min="0"
                    step="0.01"
                    :placeholder="es ? 'Costo por pieza' : 'Cost per piece'"
                    class="w-full px-3 py-2.5 rounded-xl bg-gray-900 border border-gray-700 text-white text-sm"
                  />
                </div>
              </div>
              <p v-if="formProfit" class="text-xs text-gray-400">
                {{ es ? 'Ganancia' : 'Markup' }}
                <span class="font-bold" :class="formProfit.perPiece >= 0 ? 'text-emerald-300' : 'text-red-300'">{{ formProfit.markup }}%</span>
                · {{ es ? 'ganas' : 'profit' }} ${{ formProfit.perPiece.toLocaleString('es-MX') }} {{ es ? 'por pieza' : 'per piece' }}
                ({{ formProfit.margin }}% {{ es ? 'del precio' : 'of the price' }})
              </p>
              <p v-if="costNotice" class="text-xs text-amber-200">{{ costNotice }}</p>
              <div>
                <label class="block text-xs text-gray-400 mb-1">Comentarios</label>
                <textarea
                  v-model="form.comentarios"
                  rows="2"
                  class="w-full px-3 py-2.5 rounded-xl bg-gray-900 border border-gray-700 text-white text-sm resize-y"
                  :placeholder="es ? 'Notas internas, costos, pedidos…' : 'Internal notes, costs, orders…'"
                />
              </div>
            </div>

            <label class="flex items-center gap-2 text-sm text-gray-300">
              <input v-model="form.is_active" type="checkbox" class="rounded border-gray-600" />
              {{ es ? 'Visible en /skateshop' : 'Visible on /skateshop' }}
            </label>
            <label class="flex items-center gap-2 text-sm text-gray-300">
              <input v-model="form.is_featured" type="checkbox" class="rounded border-gray-600" />
              {{ es ? 'Destacado (aparece primero)' : 'Featured (shown first)' }}
            </label>

            <p v-if="formError" class="text-sm text-flame-500">{{ formError }}</p>

            <div class="flex gap-2 pt-2">
              <button
                type="button"
                class="flex-1 py-3 rounded-xl bg-gray-800 text-white text-sm font-bold"
                @click="closePanel"
              >
                {{ es ? 'Cancelar' : 'Cancel' }}
              </button>
              <button
                type="button"
                class="flex-1 py-3 rounded-xl bg-gold-400 text-black text-sm font-bold disabled:opacity-50"
                :disabled="saving"
                @click="saveProduct"
              >
                {{ saving ? (es ? 'Guardando…' : 'Saving…') : (es ? 'Guardar' : 'Save') }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </Teleport>

    <AdminCategoryManager
      v-model:open="categoryManagerOpen"
      :counts="categoryCounts"
      :assign-to="formAssignTarget"
      @created="onFormCategoryCreated"
      @changed="fetchProducts"
    />
  </div>
</template>
