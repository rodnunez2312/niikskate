<script setup lang="ts">
/**
 * Inventario → Reportes: run a report, keep the history, and write a justification for
 * every difference found (several at once when they share a reason).
 */
import { LOSS_KINDS, WEAK_MATCH, type DiscrepancyKind, type ReportSummary } from '~/utils/inventoryReport'
import type { HandoverLine, HandoverSummary } from '~/utils/deshuesadero'

interface ReportRow {
  id: string
  kind: string
  title: string
  summary: ReportSummary
  created_at: string
  creator: { full_name: string | null } | null
  /** Set while the report is in the trash; deleted for good at `purge_at`. */
  deleted_at?: string | null
  purge_at?: string | null
  deleter?: { full_name: string | null } | null
  progress: { total: number; justified: number; lossPending: number }
}

interface HistoryEntry {
  id: number
  item_id: number
  action: 'set' | 'edit' | 'delete' | 'restore'
  old_text: string | null
  new_text: string | null
  changed_at: string
  changer: { full_name: string | null } | null
}

interface ReportItem {
  id: number
  kind: DiscrepancyKind
  product_sku: string | null
  product_name: string | null
  description: string
  supplier: string | null
  brand: string | null
  size: string | null
  inventory_stock: number | null
  shop_stock: number | null
  difference: number | null
  unit_cost: number | null
  inventory_price: number | null
  shop_price: number | null
  value_at_risk: number
  match_score: number | null
  justification: string | null
  justified_at: string | null
  justifier: { full_name: string | null } | null
  /** Every change to the justification, newest first (the old text is the backup). */
  history: HistoryEntry[]
  /** From the current Drive files (not stored with the report). */
  orders: string | null
  skus: string | null
  comments: string | null
  notes: string | null
  /** Pieces handed to Deshuesadero on 30 Nov 2025; null when unknown. */
  handed: number | null
  handover_stock: number | null
  handover_sold: number | null
}

interface ReportContext {
  handover: HandoverSummary | null
  handoverLines?: HandoverLine[]
  inventory: { pieces: number; value: number } | null
  warnings: string[]
}

/** Where a difference comes from in the Deshuesadero history. */
type Stage = 'before' | 'deshuesadero' | 'analyze'

const client = useSupabaseClient()
const { language } = useI18n()
const es = computed(() => language.value === 'es')

const KIND: Record<string, { es: string; en: string; hintEs: string; hintEn: string; cls: string }> = {
  missing_in_shop: {
    es: 'No está en tienda', en: 'Not in shop',
    hintEs: 'El inventario tiene piezas, la tienda no tiene el producto.', hintEn: 'Inventory has pieces; the shop has no product.',
    cls: 'bg-red-500/15 text-red-300',
  },
  shop_less: {
    es: 'Faltan piezas', en: 'Pieces missing',
    hintEs: 'La tienda muestra menos piezas que el inventario.', hintEn: 'The shop shows fewer pieces than the inventory.',
    cls: 'bg-red-500/15 text-red-300',
  },
  shop_more: {
    es: 'Sobran en tienda', en: 'Extra in shop',
    hintEs: 'La tienda muestra piezas que el inventario da por vendidas.', hintEn: 'The shop shows pieces the inventory counts as sold.',
    cls: 'bg-amber-500/15 text-amber-200',
  },
  hidden_in_shop: {
    es: 'Oculto en tienda', en: 'Hidden in shop',
    hintEs: 'Hay piezas, pero el producto no está publicado.', hintEn: 'There are pieces, but the product is not published.',
    cls: 'bg-sky-500/15 text-sky-300',
  },
  not_in_inventory: {
    es: 'No está en inventario', en: 'Not in inventory',
    hintEs: 'Producto de la tienda sin línea en el Excel.', hintEn: 'Shop product with no line in the sheet.',
    cls: 'bg-violet-500/15 text-violet-300',
  },
  price: {
    es: 'Precio distinto', en: 'Price differs',
    hintEs: 'Mismo stock, otro precio de venta.', hintEn: 'Same stock, different sale price.',
    cls: 'bg-gray-500/20 text-gray-300',
  },
}
const KIND_ORDER: DiscrepancyKind[] = ['missing_in_shop', 'shop_less', 'shop_more', 'hidden_in_shop', 'not_in_inventory', 'price']

const STAGE: Record<Stage, { es: string; en: string; cls: string }> = {
  before: { es: 'Antes de Deshuesadero', en: 'Before Deshuesadero', cls: 'bg-gray-500/20 text-gray-300' },
  deshuesadero: { es: 'Deshuesadero paga', en: 'Deshuesadero pays', cls: 'bg-emerald-500/15 text-emerald-300' },
  analyze: { es: 'Por analizar', en: 'To analyze', cls: 'bg-amber-500/15 text-amber-200' },
}

const money = (value: number | null | undefined) =>
  value == null ? '—' : new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 }).format(value)
const num = (value: number | null | undefined) => (value == null ? '—' : String(Number(value)))
const when = (iso: string | null | undefined) =>
  iso
    ? new Date(iso).toLocaleString(es.value ? 'es-MX' : 'en-US', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
    : '—'

const day = (date: string) =>
  new Date(`${date}T12:00:00`).toLocaleDateString(es.value ? 'es-MX' : 'en-US', { day: 'numeric', month: 'short', year: 'numeric' })

async function api<T>(url: string, options: Record<string, unknown> = {}): Promise<T> {
  const { data } = await client.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error(es.value ? 'Sesión expirada' : 'Session expired')
  return $fetch<T>(url, { ...options, headers: { Authorization: `Bearer ${token}` } })
}
const errorText = (e: any, fallback: string) => e?.data?.message || e?.message || fallback

// ---------------------------------------------------------------- history
const reports = ref<ReportRow[]>([])
const loadingList = ref(true)
const running = ref(false)
const errorMessage = ref<string | null>(null)

async function loadReports() {
  loadingList.value = true
  errorMessage.value = null
  try {
    reports.value = await api<ReportRow[]>('/api/admin/inventory-reports')
  } catch (e) {
    errorMessage.value = errorText(e, es.value ? 'No se pudieron cargar los reportes' : 'Could not load reports')
  } finally {
    loadingList.value = false
  }
}

const activeReports = computed(() => reports.value.filter(r => !r.deleted_at))
const trashedReports = computed(() => reports.value.filter(r => r.deleted_at))
const showTrash = ref(false)
const daysLeft = (iso: string | null | undefined) =>
  iso ? Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / (24 * 60 * 60 * 1000))) : 0
const day0 = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString(es.value ? 'es-MX' : 'en-US', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'

/** One warning dialog for every destructive action. */
const confirmBox = ref<{ title: string; body: string[]; confirm: string; run: () => Promise<void> } | null>(null)
const confirming = ref(false)
async function runConfirm() {
  if (!confirmBox.value) return
  confirming.value = true
  try {
    await confirmBox.value.run()
    confirmBox.value = null
  } finally {
    confirming.value = false
  }
}

function askDeleteReport(report: { id: string; title: string }, counts?: { total: number; justified: number }) {
  confirmBox.value = {
    title: es.value ? `¿Eliminar “${report.title}”?` : `Delete “${report.title}”?`,
    body: es.value
      ? [
          counts ? `Se quita del historial con sus ${counts.total} diferencias y ${counts.justified} justificaciones.` : 'Se quita del historial con todas sus diferencias y justificaciones.',
          'Antes de borrarlo se guarda una copia completa. Queda 30 días en la Papelera, donde puedes restaurarlo tal como estaba.',
          'Después de 30 días se borra definitivamente y ya no se puede recuperar.',
        ]
      : [
          counts ? `It leaves the history with its ${counts.total} differences and ${counts.justified} justifications.` : 'It leaves the history with all its differences and justifications.',
          'A full copy is saved first. It stays 30 days in the Trash, where you can restore it as it was.',
          'After 30 days it is deleted for good and cannot be recovered.',
        ],
    confirm: es.value ? 'Eliminar reporte' : 'Delete report',
    run: async () => {
      try {
        await api(`/api/admin/inventory-reports/${report.id}`, { method: 'DELETE' })
        if (openId.value === report.id) {
          openId.value = null
          detail.value = null
        }
        showTrash.value = true
        await loadReports()
      } catch (e) {
        errorMessage.value = errorText(e, es.value ? 'No se pudo eliminar el reporte' : 'Could not delete the report')
      }
    },
  }
}

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape' && confirmBox.value && !confirming.value) confirmBox.value = null
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

const restoringId = ref<string | null>(null)
async function restoreReport(id: string) {
  restoringId.value = id
  errorMessage.value = null
  try {
    await api('/api/admin/inventory-reports/restore', { method: 'POST', body: { id } })
    await loadReports()
  } catch (e) {
    errorMessage.value = errorText(e, es.value ? 'No se pudo restaurar el reporte' : 'Could not restore the report')
  } finally {
    restoringId.value = null
  }
}

async function runShopReport() {
  running.value = true
  errorMessage.value = null
  try {
    const { id } = await api<{ id: string }>('/api/admin/inventory-reports', { method: 'POST', body: { kind: 'shop_vs_inventory' } })
    await loadReports()
    await openReport(id)
  } catch (e) {
    errorMessage.value = errorText(e, es.value ? 'No se pudo crear el reporte' : 'Could not create the report')
  } finally {
    running.value = false
  }
}

onMounted(loadReports)

// ---------------------------------------------------------------- detail
const openId = ref<string | null>(null)
const detail = ref<{ report: Omit<ReportRow, 'progress'>; items: ReportItem[]; context?: ReportContext } | null>(null)
const loadingDetail = ref(false)
const kindFilter = ref<DiscrepancyKind | ''>('')
const stageFilter = ref<Stage | ''>('')
/** Card 2: list the lines handed to Deshuesadero instead of the differences. */
const showHanded = ref(false)
const onlyPending = ref(false)
const search = ref('')
const selected = ref<Set<number>>(new Set())
const bulkText = ref('')
const drafts = reactive<Record<number, string>>({})
const savingIds = ref<Set<number>>(new Set())

async function openReport(id: string) {
  openId.value = id
  loadingDetail.value = true
  detail.value = null
  selected.value = new Set()
  kindFilter.value = ''
  stageFilter.value = ''
  showHanded.value = false
  onlyPending.value = false
  search.value = ''
  try {
    detail.value = await api(`/api/admin/inventory-reports/${id}`)
    for (const item of detail.value!.items) {
      drafts[item.id] = item.justification ?? ''
      item.history ??= []
    }
    editing.value = new Set()
    historyOpen.value = new Set()
  } catch (e) {
    errorMessage.value = errorText(e, es.value ? 'No se pudo abrir el reporte' : 'Could not open the report')
    openId.value = null
  } finally {
    loadingDetail.value = false
  }
}

function closeReport() {
  openId.value = null
  detail.value = null
  loadReports()
}

const isLoss = (item: ReportItem) => LOSS_KINDS.includes(item.kind)
const isPending = (item: ReportItem) => !item.justification?.trim()
/** Pieces unaccounted for in a loss row. */
const missingPieces = (item: ReportItem) =>
  item.kind === 'missing_in_shop' ? Number(item.inventory_stock ?? 0) : item.kind === 'shop_less' ? -Number(item.difference ?? 0) : 0

/**
 * Deshuesadero history of a row: findings of the return count (Deshuesadero pays), pieces
 * already missing when the inventory was handed over, or pieces handed over that the shop
 * does not show (to analyze). A recorded justification decides first.
 */
function stageOf(item: ReportItem): Stage | null {
  const reason = item.justification?.trim() ?? ''
  if (reason.startsWith('Deshuesadero ·')) return 'deshuesadero'
  if (!isLoss(item)) return null
  if (reason.startsWith('Faltante antes de Deshuesadero')) return 'before'
  if (item.handed == null) return null
  const before = Math.max(0, Number(item.inventory_stock ?? 0) - item.handed)
  return item.handed === 0 || before >= missingPieces(item) ? 'before' : 'analyze'
}

const stages = computed(() => {
  const items = detail.value?.items ?? []
  const of = (stage: Stage) => items.filter(item => stageOf(item) === stage)
  const sum = (rows: ReportItem[]) => ({
    lines: rows.length,
    pieces: rows.reduce((n, i) => n + missingPieces(i), 0),
    value: rows.reduce((n, i) => n + Number(i.value_at_risk), 0),
    pending: rows.filter(isPending).length,
  })
  // One count finding can cover several rows (e.g. hidden + missing): count each finding once.
  const findings = [...new Set(of('deshuesadero').map(i => i.justification!.trim()))]
  const charged = findings.reduce((n, text) => n + Number(/\$([\d,.]+) a cobrar/.exec(text)?.[1]?.replace(/,/g, '') ?? 0), 0)
  const chargedPieces = findings.reduce((n, text) => n + Number(/(\d+) pieza/.exec(text)?.[1] ?? 0), 0)
  return {
    known: items.some(item => item.handed != null) || items.some(item => stageOf(item) != null),
    before: sum(of('before')),
    deshuesadero: { findings: findings.length, pieces: chargedPieces, charged, lines: of('deshuesadero').length },
    analyze: sum(of('analyze')),
  }
})

function toggleStage(stage: Stage) {
  stageFilter.value = stageFilter.value === stage ? '' : stage
  showHanded.value = false
  if (stageFilter.value) kindFilter.value = ''
}

function toggleHanded() {
  showHanded.value = !showHanded.value
  stageFilter.value = ''
  kindFilter.value = ''
}

const searchWords = computed(() => search.value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/\s+/).filter(Boolean))

/** The lines handed to Deshuesadero, filtered by the search box. */
const handedLines = computed(() => {
  const words = searchWords.value
  return (detail.value?.context?.handoverLines ?? [])
    .filter((line) => {
      if (!words.length) return true
      const text = [line.name, line.brand, line.category, line.supplier, line.order, line.sku, line.size, line.comments]
        .join(' ').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      return words.every(w => text.includes(w))
    })
})
const handedTotals = computed(() => handedLines.value.reduce(
  (t, line) => ({
    handed: t.handed + line.handed,
    sold: t.sold + line.sold,
    stock: t.stock + line.stock,
    value: t.value + line.handed * (line.price ?? 0),
  }),
  { handed: 0, sold: 0, stock: 0, value: 0 },
))

function downloadHandedCsv() {
  if (!detail.value) return
  const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const header = ['Producto', 'Marca', 'Categoría', 'Proveedor', 'Pedido', 'ID', 'Talla', 'Entregadas', 'Vendidas', 'Quedaban', 'Precio', 'Valor entregado', 'Comentarios']
  const rows = handedLines.value.map(l => [
    l.name, l.brand, l.category, l.supplier, l.order, l.sku, l.size, l.handed, l.sold, l.stock, l.price, l.handed * (l.price ?? 0), l.comments,
  ].map(cell).join(','))
  const blob = new Blob([`\uFEFF${[header.map(cell).join(','), ...rows].join('\n')}`], { type: 'text/csv;charset=utf-8' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = 'Entregado-a-Deshuesadero-30-nov-2025.csv'
  link.click()
  URL.revokeObjectURL(link.href)
}

const kindCounts = computed(() => {
  const counts: Partial<Record<DiscrepancyKind, { total: number; pending: number }>> = {}
  for (const item of detail.value?.items ?? []) {
    const entry = counts[item.kind] || { total: 0, pending: 0 }
    entry.total++
    if (isPending(item)) entry.pending++
    counts[item.kind] = entry
  }
  return counts
})

const visibleItems = computed(() => {
  const words = search.value.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/\s+/).filter(Boolean)
  return (detail.value?.items ?? [])
    .filter(item => !kindFilter.value || item.kind === kindFilter.value)
    .filter(item => !stageFilter.value || stageOf(item) === stageFilter.value)
    .filter(item => !onlyPending.value || isPending(item))
    .filter((item) => {
      if (!words.length) return true
      const text = [item.description, item.product_name, item.product_sku, item.supplier, item.brand, item.size, item.justification, item.orders, item.skus, item.comments, item.notes]
        .join(' ').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
      return words.every(w => text.includes(w))
    })
    .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || b.value_at_risk - a.value_at_risk)
})

const totals = computed(() => {
  const items = detail.value?.items ?? []
  const loss = items.filter(isLoss)
  return {
    lossPending: loss.filter(isPending).length,
    lossTotal: loss.length,
    valuePending: loss.filter(isPending).reduce((n, i) => n + Number(i.value_at_risk), 0),
    justified: items.filter(i => !isPending(i)).length,
  }
})

const allVisibleSelected = computed(() => visibleItems.value.length > 0 && visibleItems.value.every(i => selected.value.has(i.id)))
function toggleAll() {
  const next = new Set(selected.value)
  if (allVisibleSelected.value) visibleItems.value.forEach(i => next.delete(i.id))
  else visibleItems.value.forEach(i => next.add(i.id))
  selected.value = next
}
function toggleOne(id: number) {
  const next = new Set(selected.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selected.value = next
}

async function saveJustification(ids: number[], text: string, restore = false): Promise<boolean> {
  if (!detail.value || !ids.length) return false
  savingIds.value = new Set([...savingIds.value, ...ids])
  try {
    const { items, history } = await api<{
      items: Array<Pick<ReportItem, 'id' | 'justification' | 'justified_at' | 'justifier'>>
      history: HistoryEntry[]
    }>(
      '/api/admin/inventory-reports/justify',
      { method: 'POST', body: { reportId: detail.value.report.id, itemIds: ids, justification: text, restore } },
    )
    const byId = new Map(items.map(i => [i.id, i]))
    for (const item of detail.value.items) {
      const saved = byId.get(item.id)
      if (!saved) continue
      item.justification = saved.justification
      item.justified_at = saved.justified_at
      item.justifier = saved.justifier
      item.history = [...history.filter(h => h.item_id === item.id), ...(item.history ?? [])]
      drafts[item.id] = saved.justification ?? ''
    }
    return true
  } catch (e) {
    errorMessage.value = errorText(e, es.value ? 'No se pudo guardar la justificación' : 'Could not save the justification')
    return false
  } finally {
    const next = new Set(savingIds.value)
    ids.forEach(id => next.delete(id))
    savingIds.value = next
  }
}

/** Rows whose saved justification is open for changes. Rows without one are always editable. */
const editing = ref<Set<number>>(new Set())
const historyOpen = ref<Set<number>>(new Set())
const isEditing = (item: ReportItem) => isPending(item) || editing.value.has(item.id)
const isDirty = (item: ReportItem) => (drafts[item.id] ?? '').trim() !== (item.justification ?? '').trim()
const toggleIn = (set: typeof editing, id: number, on: boolean) => {
  const next = new Set(set.value)
  if (on) next.add(id)
  else next.delete(id)
  set.value = next
}

const toggleHistory = (id: number) => toggleIn(historyOpen, id, !historyOpen.value.has(id))

function startEdit(item: ReportItem) {
  drafts[item.id] = item.justification ?? ''
  toggleIn(editing, item.id, true)
}
function cancelEdit(item: ReportItem) {
  drafts[item.id] = item.justification ?? ''
  toggleIn(editing, item.id, false)
}
async function saveOne(item: ReportItem) {
  const text = (drafts[item.id] ?? '').trim()
  if (!text) return
  if (text === (item.justification ?? '').trim()) {
    toggleIn(editing, item.id, false)
    return
  }
  if (await saveJustification([item.id], text)) toggleIn(editing, item.id, false)
}

function askDeleteJustification(item: ReportItem) {
  confirmBox.value = {
    title: es.value ? '¿Borrar esta justificación?' : 'Delete this justification?',
    body: es.value
      ? [
          `“${item.justification}”`,
          `La diferencia de “${item.description || item.product_name}” vuelve a quedar sin justificar.`,
          'El texto se guarda en el historial de cambios de esta fila y lo puedes restaurar cuando quieras.',
        ]
      : [
          `“${item.justification}”`,
          `The difference for “${item.description || item.product_name}” becomes unexplained again.`,
          'The text is kept in this row’s change history and can be restored at any time.',
        ],
    confirm: es.value ? 'Borrar justificación' : 'Delete justification',
    run: async () => {
      if (await saveJustification([item.id], '')) {
        toggleIn(editing, item.id, false)
        toggleIn(historyOpen, item.id, true)
      }
    },
  }
}

function restoreText(item: ReportItem, text: string) {
  saveJustification([item.id], text, true)
}

const ACTION: Record<HistoryEntry['action'], { es: string; en: string }> = {
  set: { es: 'Escrita', en: 'Written' },
  edit: { es: 'Editada', en: 'Edited' },
  delete: { es: 'Borrada', en: 'Deleted' },
  restore: { es: 'Restaurada', en: 'Restored' },
}

async function saveBulk() {
  const text = bulkText.value.trim()
  if (!text) return
  await saveJustification([...selected.value], text)
  bulkText.value = ''
  selected.value = new Set()
}

/** CSV of the open report, for records outside the app. */
function downloadCsv() {
  if (!detail.value) return
  const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const header = ['Tipo', 'Etapa', 'Producto inventario', 'Producto tienda', 'SKU tienda', 'Proveedor', 'Pedido', 'ID', 'Marca', 'Talla', 'Inventario', 'Entregado a Deshuesadero', 'Tienda', 'Diferencia', 'Costo', 'Valor en riesgo', 'Precio inventario', 'Precio tienda', 'Coincidencia', 'Comentarios', 'Nota especial', 'Justificación', 'Justificado por', 'Fecha justificación']
  const rows = detail.value.items.map((i) => {
    const stage = stageOf(i)
    return [
      KIND[i.kind]?.es ?? i.kind, stage ? STAGE[stage].es : '', i.description, i.product_name, i.product_sku, i.supplier, i.orders, i.skus, i.brand, i.size,
      i.inventory_stock, i.handed, i.shop_stock, i.difference, i.unit_cost, i.value_at_risk, i.inventory_price, i.shop_price,
      i.match_score == null ? '' : `${Math.round(Number(i.match_score) * 100)}%`, i.comments, i.notes, i.justification, i.justifier?.full_name, i.justified_at,
    ].map(cell).join(',')
  })
  const blob = new Blob([`﻿${[header.map(cell).join(','), ...rows].join('\n')}`], { type: 'text/csv;charset=utf-8' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = `${detail.value.report.title.replace(/[^\w\- ]+/g, '').replace(/\s+/g, '-')}.csv`
  link.click()
  URL.revokeObjectURL(link.href)
}
</script>

<template>
  <div class="space-y-5">
    <p v-if="errorMessage" class="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-2.5 text-sm text-red-300">{{ errorMessage }}</p>

    <!-- ============================================================ history -->
    <template v-if="!openId">
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gold-400 text-sm font-bold text-black hover:bg-gold-300 disabled:opacity-60"
          :disabled="running"
          @click="runShopReport"
        >
          <span v-if="running" class="h-4 w-4 rounded-full border-2 border-black border-t-transparent animate-spin" aria-hidden="true" />
          {{ running ? (es ? 'Comparando…' : 'Comparing…') : (es ? 'Nuevo reporte: Tienda vs Inventario' : 'New report: Shop vs Inventory') }}
        </button>
        <span
          class="px-4 py-2.5 rounded-xl border border-dashed border-gray-700 text-sm text-gray-500"
          :title="es ? 'Se activa cuando subas tu primer conteo' : 'Turns on with your first count file'"
        >
          {{ es ? 'Conteo físico (Excel) · próximamente' : 'Physical count (Excel) · coming soon' }}
        </span>
      </div>
      <p class="text-xs text-gray-500">
        {{ es
          ? 'Compara cada producto de la Skateshop con el inventario del Excel de Drive. Cada diferencia queda registrada y necesita una justificación; las piezas faltantes se valúan a precio de mayoreo.'
          : 'Compares every Skateshop product with the Drive sheet inventory. Each difference is recorded and needs a justification; missing pieces are valued at wholesale cost.' }}
      </p>

      <div v-if="loadingList" class="flex justify-center py-12">
        <div class="w-8 h-8 border-2 border-gold-400 border-t-transparent rounded-full animate-spin" />
      </div>
      <p v-else-if="!activeReports.length" class="text-sm text-gray-500 py-12 text-center border border-dashed border-gray-800 rounded-2xl">
        {{ es ? 'Aún no hay reportes. Corre el primero con el botón de arriba.' : 'No reports yet. Run the first one with the button above.' }}
      </p>
      <div v-else class="overflow-x-auto rounded-2xl border border-gray-800">
        <table class="w-full text-sm">
          <thead class="bg-gray-950 text-left text-[11px] font-bold uppercase tracking-wide text-gray-400">
            <tr>
              <th class="px-3 py-2.5 border-b border-gray-800">{{ es ? 'Fecha' : 'Date' }}</th>
              <th class="px-3 py-2.5 border-b border-gray-800">{{ es ? 'Reporte' : 'Report' }}</th>
              <th class="px-3 py-2.5 border-b border-gray-800 text-right">{{ es ? 'Diferencias' : 'Differences' }}</th>
              <th class="px-3 py-2.5 border-b border-gray-800 text-right">{{ es ? 'Piezas faltantes' : 'Missing pieces' }}</th>
              <th class="px-3 py-2.5 border-b border-gray-800 text-right">{{ es ? 'Valor en riesgo' : 'Value at risk' }}</th>
              <th class="px-3 py-2.5 border-b border-gray-800 text-right">{{ es ? 'Justificadas' : 'Justified' }}</th>
              <th class="px-3 py-2.5 border-b border-gray-800">{{ es ? 'Estado' : 'Status' }}</th>
              <th class="px-3 py-2.5 border-b border-gray-800"><span class="sr-only">{{ es ? 'Acciones' : 'Actions' }}</span></th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="report in activeReports"
              :key="report.id"
              class="border-b border-gray-900 last:border-0 hover:bg-gray-900/60 cursor-pointer"
              @click="openReport(report.id)"
            >
              <td class="px-3 py-2.5 text-gray-300 whitespace-nowrap">{{ when(report.created_at) }}</td>
              <td class="px-3 py-2.5">
                <p class="text-white">{{ report.title }}</p>
                <p v-if="report.creator?.full_name" class="text-xs text-gray-500">{{ es ? 'por' : 'by' }} {{ report.creator.full_name }}</p>
              </td>
              <td class="px-3 py-2.5 text-right font-mono text-gray-300">{{ report.progress.total }}</td>
              <td class="px-3 py-2.5 text-right font-mono text-red-300">{{ report.summary.missingPieces ?? '—' }}</td>
              <td class="px-3 py-2.5 text-right font-mono text-red-300 whitespace-nowrap">{{ money(report.summary.valueAtRisk) }}</td>
              <td class="px-3 py-2.5 text-right font-mono text-gray-300">{{ report.progress.justified }}/{{ report.progress.total }}</td>
              <td class="px-3 py-2.5 whitespace-nowrap">
                <span
                  class="rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide"
                  :class="report.progress.lossPending ? 'bg-red-500/15 text-red-300' : 'bg-emerald-500/15 text-emerald-300'"
                >
                  {{ report.progress.lossPending
                    ? (es ? `${report.progress.lossPending} faltantes sin justificar` : `${report.progress.lossPending} missing unexplained`)
                    : (es ? 'Faltantes justificados' : 'Missing explained') }}
                </span>
              </td>
              <td class="px-3 py-2.5 text-right">
                <button
                  type="button"
                  class="rounded-lg px-2 py-1 text-xs font-semibold text-gray-500 hover:bg-red-500/10 hover:text-red-300"
                  @click.stop="askDeleteReport(report, report.progress)"
                >
                  {{ es ? 'Eliminar' : 'Delete' }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Trash: deleted reports, restorable for 30 days -->
      <div v-if="!loadingList && trashedReports.length" class="rounded-2xl border border-gray-800">
        <button
          type="button"
          class="flex w-full items-center justify-between px-4 py-3 text-left text-sm font-bold text-gray-300 hover:text-white"
          @click="showTrash = !showTrash"
        >
          <span>{{ es ? 'Papelera' : 'Trash' }} ({{ trashedReports.length }})</span>
          <span class="text-xs font-normal text-gray-500">
            {{ es ? 'Se borran definitivamente 30 días después de eliminarlos' : 'Deleted for good 30 days after deletion' }} {{ showTrash ? '▲' : '▼' }}
          </span>
        </button>
        <div v-if="showTrash" class="overflow-x-auto border-t border-gray-800">
          <table class="w-full text-sm">
            <tbody>
              <tr v-for="report in trashedReports" :key="report.id" class="border-b border-gray-900 last:border-0">
                <td class="px-4 py-2.5">
                  <p class="text-gray-300">{{ report.title }}</p>
                  <p class="text-xs text-gray-500">
                    {{ es ? 'Eliminado' : 'Deleted' }} {{ when(report.deleted_at) }}<span v-if="report.deleter?.full_name"> {{ es ? 'por' : 'by' }} {{ report.deleter.full_name }}</span>
                    · {{ report.progress.total }} {{ es ? 'diferencias' : 'differences' }} · {{ report.progress.justified }} {{ es ? 'justificadas' : 'justified' }}
                  </p>
                </td>
                <td class="px-4 py-2.5 text-xs whitespace-nowrap" :class="daysLeft(report.purge_at) <= 5 ? 'text-red-300' : 'text-gray-400'">
                  {{ es ? 'Se borra el' : 'Deleted for good on' }} {{ day0(report.purge_at) }}
                  ({{ daysLeft(report.purge_at) }} {{ es ? 'días' : 'days' }})
                </td>
                <td class="px-4 py-2.5 text-right">
                  <button
                    type="button"
                    class="rounded-lg border border-gray-700 px-3 py-1.5 text-xs font-bold text-gray-200 hover:border-gold-400 hover:text-gold-400 disabled:opacity-50"
                    :disabled="restoringId === report.id"
                    @click="restoreReport(report.id)"
                  >
                    {{ restoringId === report.id ? (es ? 'Restaurando…' : 'Restoring…') : (es ? 'Restaurar' : 'Restore') }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>

    <!-- ============================================================ detail -->
    <template v-else>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <button type="button" class="text-sm font-semibold text-gray-400 hover:text-white" @click="closeReport">
          ← {{ es ? 'Historial de reportes' : 'Report history' }}
        </button>
        <div v-if="detail" class="flex flex-wrap gap-2">
          <button
            type="button"
            class="px-3 py-2 rounded-xl border border-gray-700 text-xs font-bold uppercase tracking-wide text-gray-300 hover:text-white"
            @click="downloadCsv"
          >
            {{ es ? 'Descargar CSV' : 'Download CSV' }}
          </button>
          <button
            type="button"
            class="px-3 py-2 rounded-xl border border-red-500/40 text-xs font-bold uppercase tracking-wide text-red-300 hover:bg-red-500/10"
            @click="askDeleteReport(detail.report, { total: detail.items.length, justified: totals.justified })"
          >
            {{ es ? 'Eliminar reporte' : 'Delete report' }}
          </button>
        </div>
      </div>

      <div v-if="loadingDetail" class="flex justify-center py-12">
        <div class="w-8 h-8 border-2 border-gold-400 border-t-transparent rounded-full animate-spin" />
      </div>

      <template v-else-if="detail">
        <div>
          <h2 class="text-lg font-black text-white">{{ detail.report.title }}</h2>
          <p class="text-xs text-gray-500">
            {{ when(detail.report.created_at) }}<span v-if="detail.report.creator?.full_name"> · {{ detail.report.creator.full_name }}</span>
            · {{ detail.report.summary.shopProducts }} {{ es ? 'productos en tienda' : 'shop products' }}
            · {{ detail.report.summary.matched }} {{ es ? 'emparejados con el inventario' : 'matched to inventory' }}
          </p>
        </div>

        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div class="rounded-2xl border border-red-500/30 bg-red-500/5 px-4 py-3">
            <p class="text-[11px] font-bold uppercase tracking-wide text-red-300/80">{{ es ? 'Piezas faltantes' : 'Missing pieces' }}</p>
            <p class="mt-1 text-2xl font-black text-red-300">{{ detail.report.summary.missingPieces }}</p>
            <p class="text-xs text-gray-500">{{ es ? 'en inventario pero no en tienda' : 'in inventory, not in shop' }}</p>
          </div>
          <div class="rounded-2xl border border-red-500/30 bg-red-500/5 px-4 py-3">
            <p class="text-[11px] font-bold uppercase tracking-wide text-red-300/80">{{ es ? 'Valor en riesgo' : 'Value at risk' }}</p>
            <p class="mt-1 text-2xl font-black text-red-300">{{ money(detail.report.summary.valueAtRisk) }}</p>
            <p class="text-xs text-gray-500">{{ es ? 'a precio de mayoreo' : 'at wholesale cost' }}</p>
          </div>
          <div class="rounded-2xl border border-gray-800 bg-gray-950 px-4 py-3">
            <p class="text-[11px] font-bold uppercase tracking-wide text-gray-500">{{ es ? 'Faltantes sin justificar' : 'Missing, unexplained' }}</p>
            <p class="mt-1 text-2xl font-black" :class="totals.lossPending ? 'text-white' : 'text-emerald-300'">{{ totals.lossPending }}/{{ totals.lossTotal }}</p>
            <p class="text-xs text-gray-500">{{ money(totals.valuePending) }} {{ es ? 'sin explicar' : 'unexplained' }}</p>
          </div>
          <div class="rounded-2xl border border-gray-800 bg-gray-950 px-4 py-3">
            <p class="text-[11px] font-bold uppercase tracking-wide text-gray-500">{{ es ? 'Justificadas' : 'Justified' }}</p>
            <p class="mt-1 text-2xl font-black text-white">{{ totals.justified }}/{{ detail.items.length }}</p>
            <p class="text-xs text-gray-500">
              {{ detail.report.summary.weakMatches }} {{ es ? 'coincidencias por revisar' : 'matches to double-check' }}
            </p>
          </div>
        </div>

        <p
          v-for="warning in detail.context?.warnings ?? []"
          :key="warning"
          class="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-xs text-amber-200"
        >
          {{ warning }}
        </p>

        <!-- Deshuesadero history: before the handover → handed over → return count → still open -->
        <section v-if="detail.report.kind === 'shop_vs_inventory' && stages.known" class="space-y-2">
          <div class="flex flex-wrap items-baseline justify-between gap-2">
            <h3 class="text-sm font-black uppercase tracking-wide text-white">{{ es ? 'Historial Deshuesadero' : 'Deshuesadero history' }}</h3>
            <p class="text-xs text-gray-500">{{ es ? 'Toca una etapa para ver sus productos' : 'Tap a stage to see its products' }}</p>
          </div>
          <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <button
              type="button"
              class="rounded-2xl border px-4 py-3 text-left transition"
              :class="stageFilter === 'before' ? 'border-white bg-gray-900' : 'border-gray-800 bg-gray-950 hover:border-gray-600'"
              @click="toggleStage('before')"
            >
              <p class="text-[11px] font-bold uppercase tracking-wide text-gray-500">1 · {{ es ? 'Antes de Deshuesadero' : 'Before Deshuesadero' }}</p>
              <p v-if="detail.context?.inventory" class="mt-1 text-sm text-gray-300">
                {{ es ? 'Inventario en Excel' : 'Inventory in the sheet' }}:
                <span class="font-bold text-white">{{ detail.context.inventory.pieces }} {{ es ? 'piezas' : 'pieces' }}</span>
                · {{ money(detail.context.inventory.value) }}
              </p>
              <p class="mt-1 text-2xl font-black text-gray-200">{{ stages.before.pieces }} <span class="text-sm font-bold text-gray-500">{{ es ? 'piezas ya faltaban' : 'pieces already missing' }}</span></p>
              <p class="text-xs text-gray-500">
                {{ stages.before.lines }} {{ es ? 'productos' : 'products' }} · {{ money(stages.before.value) }}
                {{ es ? 'que no se entregaron' : 'never handed over' }}
                <span v-if="stages.before.pending" class="text-red-300">· {{ stages.before.pending }} {{ es ? 'sin justificar' : 'unexplained' }}</span>
              </p>
            </button>

            <button
              type="button"
              class="rounded-2xl border px-4 py-3 text-left transition disabled:cursor-default"
              :class="showHanded ? 'border-white bg-gray-900' : 'border-gray-800 bg-gray-950 hover:border-gray-600'"
              :disabled="!detail.context?.handoverLines?.length"
              @click="toggleHanded"
            >
              <p class="text-[11px] font-bold uppercase tracking-wide text-gray-500">
                2 · {{ es ? 'Entregado a Deshuesadero' : 'Handed to Deshuesadero' }} · {{ detail.context?.handover ? day(detail.context.handover.date) : '' }}
              </p>
              <template v-if="detail.context?.handover">
                <p class="mt-1 text-2xl font-black text-white">{{ detail.context.handover.pieces }} <span class="text-sm font-bold text-gray-500">{{ es ? 'piezas' : 'pieces' }}</span></p>
                <p class="text-xs text-gray-500">
                  {{ detail.context.handover.lines }} {{ es ? 'líneas' : 'lines' }} · {{ money(detail.context.handover.value) }} {{ es ? 'a precio de venta' : 'at sale price' }}
                </p>
                <p class="text-xs text-gray-500">
                  {{ es ? 'Vendieron' : 'They sold' }} {{ detail.context.handover.sold }} · {{ es ? 'quedaban' : 'left' }} {{ detail.context.handover.stock }}
                </p>
              </template>
              <p v-else class="mt-1 text-xs text-gray-500">{{ es ? 'No se pudo leer el archivo de Deshuesadero.' : 'Could not read the Deshuesadero file.' }}</p>
            </button>

            <button
              type="button"
              class="rounded-2xl border px-4 py-3 text-left transition"
              :class="stageFilter === 'deshuesadero' ? 'border-emerald-300 bg-emerald-500/10' : 'border-emerald-500/30 bg-emerald-500/5 hover:border-emerald-400/60'"
              @click="toggleStage('deshuesadero')"
            >
              <p class="text-[11px] font-bold uppercase tracking-wide text-emerald-300/80">3 · {{ es ? 'Devolución · Deshuesadero paga' : 'Return · Deshuesadero pays' }}</p>
              <p class="mt-1 text-2xl font-black text-emerald-300">{{ money(stages.deshuesadero.charged) }} <span class="text-sm font-bold text-gray-500">{{ es ? 'a cobrar' : 'to collect' }}</span></p>
              <p class="text-xs text-gray-500">
                {{ stages.deshuesadero.pieces }} {{ es ? 'piezas faltantes reconocidas' : 'acknowledged missing pieces' }} · {{ stages.deshuesadero.findings }} {{ es ? 'hallazgos del conteo' : 'count findings' }}
              </p>
            </button>

            <button
              type="button"
              class="rounded-2xl border px-4 py-3 text-left transition"
              :class="stageFilter === 'analyze' ? 'border-amber-200 bg-amber-500/10' : 'border-amber-500/40 bg-amber-500/5 hover:border-amber-400/70'"
              @click="toggleStage('analyze')"
            >
              <p class="text-[11px] font-bold uppercase tracking-wide text-amber-200/80">4 · {{ es ? 'Discrepancias por analizar' : 'Discrepancies to analyze' }}</p>
              <p class="mt-1 text-2xl font-black text-amber-200">{{ stages.analyze.pieces }} <span class="text-sm font-bold text-gray-500">{{ es ? 'piezas' : 'pieces' }} · {{ money(stages.analyze.value) }}</span></p>
              <p class="text-xs text-gray-500">
                {{ stages.analyze.lines }} {{ es ? 'productos entregados a Deshuesadero que no están en la tienda ni en el conteo' : 'products handed over that are neither in the shop nor in the count' }}
                <span v-if="stages.analyze.pending" class="text-red-300">· {{ stages.analyze.pending }} {{ es ? 'sin justificar' : 'unexplained' }}</span>
              </p>
            </button>
          </div>
        </section>

        <div class="flex flex-wrap gap-2">
          <button
            type="button"
            class="px-3 py-1.5 rounded-full text-xs font-bold uppercase tracking-wide border"
            :class="!kindFilter && !stageFilter && !showHanded ? 'bg-white text-black border-white' : 'border-gray-700 text-gray-300 hover:text-white'"
            @click="kindFilter = ''; stageFilter = ''; showHanded = false"
          >
            {{ es ? 'Todas' : 'All' }} {{ detail.items.length }}
          </button>
          <button
            v-for="kind in KIND_ORDER.filter(k => kindCounts[k])"
            :key="kind"
            type="button"
            class="px-3 py-1.5 rounded-full text-xs font-bold uppercase tracking-wide border"
            :class="kindFilter === kind ? 'bg-white text-black border-white' : 'border-gray-700 text-gray-300 hover:text-white'"
            :title="es ? KIND[kind]!.hintEs : KIND[kind]!.hintEn"
            @click="kindFilter = kind; stageFilter = ''; showHanded = false"
          >
            {{ es ? KIND[kind]!.es : KIND[kind]!.en }} {{ kindCounts[kind]!.total }}
            <span v-if="kindCounts[kind]!.pending" class="ml-0.5 opacity-60">({{ kindCounts[kind]!.pending }} {{ es ? 'pend.' : 'open' }})</span>
          </button>
        </div>

        <div class="flex flex-wrap items-center gap-3">
          <input
            v-model="search"
            type="search"
            :placeholder="es ? 'Buscar producto, proveedor, justificación…' : 'Search product, supplier, justification…'"
            class="flex-1 min-w-[14rem] px-3 py-2 rounded-xl bg-gray-900 border border-gray-700 text-sm text-white placeholder-gray-500"
          />
          <button
            v-if="showHanded"
            type="button"
            class="px-3 py-2 rounded-xl border border-gray-700 text-xs font-bold uppercase tracking-wide text-gray-300 hover:text-white"
            @click="downloadHandedCsv"
          >
            {{ es ? 'CSV entregado' : 'Handover CSV' }}
          </button>
          <label v-else class="flex items-center gap-1.5 text-xs text-gray-400">
            <input v-model="onlyPending" type="checkbox" class="rounded border-gray-600 bg-gray-900" />
            {{ es ? 'Solo sin justificar' : 'Only unexplained' }}
          </label>
        </div>

        <!-- Card 2: what Deshuesadero received on 30 Nov 2025 -->
        <div v-if="showHanded" class="overflow-x-auto rounded-2xl border border-gray-800">
          <table class="w-full text-[13px] leading-snug">
            <thead class="bg-gray-950 text-left text-[11px] font-bold uppercase tracking-wide text-gray-400">
              <tr>
                <th class="px-2 py-2 border-b border-gray-800">{{ es ? 'Producto' : 'Product' }}</th>
                <th class="px-2 py-2 border-b border-gray-800">{{ es ? 'Categoría' : 'Category' }}</th>
                <th class="px-2 py-2 border-b border-gray-800">{{ es ? 'Proveedor' : 'Supplier' }}</th>
                <th class="px-2 py-2 border-b border-gray-800">{{ es ? 'Pedido' : 'Order' }}</th>
                <th class="px-2 py-2 border-b border-gray-800">{{ es ? 'Talla' : 'Size' }}</th>
                <th class="px-2 py-2 border-b border-gray-800 text-right">{{ es ? 'Entregadas' : 'Handed' }}</th>
                <th class="px-2 py-2 border-b border-gray-800 text-right">{{ es ? 'Vendidas' : 'Sold' }}</th>
                <th class="px-2 py-2 border-b border-gray-800 text-right">{{ es ? 'Quedaban' : 'Left' }}</th>
                <th class="px-2 py-2 border-b border-gray-800 text-right">{{ es ? 'Precio' : 'Price' }}</th>
                <th class="px-2 py-2 border-b border-gray-800 text-right">{{ es ? 'Valor' : 'Value' }}</th>
                <th class="px-2 py-2 border-b border-gray-800 min-w-[11rem]">{{ es ? 'Comentarios' : 'Comments' }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(line, index) in handedLines" :key="index" class="border-b border-gray-900 last:border-0 align-top">
                <td class="px-2 py-2 min-w-[14rem]">
                  <p class="text-white">{{ line.name }}</p>
                  <p v-if="line.brand" class="text-xs text-gray-500">{{ line.brand }}</p>
                </td>
                <td class="px-2 py-2 text-gray-300">{{ line.category || '—' }}</td>
                <td class="px-2 py-2 text-gray-300 whitespace-nowrap">{{ line.supplier || '—' }}</td>
                <td class="px-2 py-2 text-gray-300">
                  <p class="whitespace-nowrap">{{ line.order || '—' }}</p>
                  <p v-if="line.sku" class="text-[11px] font-mono text-gray-500">{{ line.sku }}</p>
                </td>
                <td class="px-2 py-2 text-gray-300">{{ line.size || '—' }}</td>
                <td class="px-2 py-2 text-right font-mono text-white">{{ line.handed }}</td>
                <td class="px-2 py-2 text-right font-mono" :class="line.sold ? 'text-emerald-300' : 'text-gray-600'">{{ line.sold || '—' }}</td>
                <td class="px-2 py-2 text-right font-mono text-gray-300">{{ line.stock }}</td>
                <td class="px-2 py-2 text-right font-mono text-gray-300 whitespace-nowrap">{{ money(line.price) }}</td>
                <td class="px-2 py-2 text-right font-mono text-gray-300 whitespace-nowrap">{{ money(line.handed * (line.price ?? 0)) }}</td>
                <td class="px-2 py-2 text-xs text-gray-300 max-w-[16rem]">{{ line.comments || '—' }}</td>
              </tr>
              <tr v-if="!handedLines.length">
                <td colspan="11" class="px-3 py-10 text-center text-sm text-gray-500">
                  {{ es ? 'Nada que mostrar con esta búsqueda.' : 'Nothing matches this search.' }}
                </td>
              </tr>
            </tbody>
            <tfoot v-if="handedLines.length" class="bg-gray-950 text-[13px] font-bold">
              <tr>
                <td colspan="5" class="px-2 py-2 text-gray-400">{{ handedLines.length }} {{ es ? 'líneas' : 'lines' }}</td>
                <td class="px-2 py-2 text-right font-mono text-white">{{ handedTotals.handed }}</td>
                <td class="px-2 py-2 text-right font-mono text-emerald-300">{{ handedTotals.sold }}</td>
                <td class="px-2 py-2 text-right font-mono text-gray-300">{{ handedTotals.stock }}</td>
                <td />
                <td class="px-2 py-2 text-right font-mono text-white whitespace-nowrap">{{ money(handedTotals.value) }}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>

        <template v-else>
        <div
          v-if="selected.size"
          class="sticky top-2 z-10 flex flex-wrap items-center gap-2 rounded-2xl border border-gold-400/50 bg-gray-950/95 p-3 backdrop-blur"
        >
          <span class="text-sm font-bold text-gold-400">{{ selected.size }} {{ es ? 'seleccionadas' : 'selected' }}</span>
          <input
            v-model="bulkText"
            type="text"
            :placeholder="es ? 'Justificación para todas (ej. vendidas en evento, no registradas)' : 'One reason for all (e.g. sold at an event, not recorded)'"
            class="flex-1 min-w-[16rem] px-3 py-2 rounded-xl bg-gray-900 border border-gray-700 text-sm text-white placeholder-gray-500"
            @keydown.enter="saveBulk"
          />
          <button
            type="button"
            class="px-3 py-2 rounded-xl bg-gold-400 text-sm font-bold text-black disabled:opacity-50"
            :disabled="!bulkText.trim()"
            @click="saveBulk"
          >
            {{ es ? 'Justificar' : 'Justify' }}
          </button>
          <button type="button" class="text-xs font-semibold text-gray-400 hover:text-white" @click="selected = new Set()">
            {{ es ? 'Cancelar' : 'Cancel' }}
          </button>
        </div>

        <div class="overflow-x-auto rounded-2xl border border-gray-800">
          <table class="w-full text-[13px] leading-snug">
            <thead class="bg-gray-950 text-left text-[11px] font-bold uppercase tracking-wide text-gray-400">
              <tr>
                <th class="px-2 py-2 border-b border-gray-800">
                  <input type="checkbox" class="rounded border-gray-600 bg-gray-900" :checked="allVisibleSelected" :aria-label="es ? 'Seleccionar todas' : 'Select all'" @change="toggleAll" />
                </th>
                <th class="px-2 py-2 border-b border-gray-800">{{ es ? 'Tipo' : 'Type' }}</th>
                <th class="px-2 py-2 border-b border-gray-800">{{ es ? 'Producto' : 'Product' }}</th>
                <th class="px-2 py-2 border-b border-gray-800">{{ es ? 'Proveedor' : 'Supplier' }}</th>
                <th class="px-2 py-2 border-b border-gray-800">{{ es ? 'Pedido' : 'Order' }}</th>
                <th class="px-2 py-2 border-b border-gray-800">{{ es ? 'Talla' : 'Size' }}</th>
                <th class="px-2 py-2 border-b border-gray-800 text-right">{{ es ? 'Inventario' : 'Inventory' }}</th>
                <th class="px-2 py-2 border-b border-gray-800 text-right" :title="es ? 'Piezas entregadas a Deshuesadero el 30 nov 2025' : 'Pieces handed to Deshuesadero on 30 Nov 2025'">Deshuesadero</th>
                <th class="px-2 py-2 border-b border-gray-800 text-right">{{ es ? 'Tienda' : 'Shop' }}</th>
                <th class="px-2 py-2 border-b border-gray-800 text-right">{{ es ? 'Valor' : 'Value' }}</th>
                <th class="px-2 py-2 border-b border-gray-800 min-w-[11rem]">{{ es ? 'Comentarios' : 'Comments' }}</th>
                <th class="px-2 py-2 border-b border-gray-800 min-w-[11rem]">{{ es ? 'Nota especial' : 'Special note' }}</th>
                <th class="px-2 py-2 border-b border-gray-800 min-w-[18rem]">{{ es ? 'Justificación' : 'Justification' }}</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="item in visibleItems"
                :key="item.id"
                class="border-b border-gray-900 last:border-0 align-top"
                :class="isLoss(item) && isPending(item) ? 'bg-red-500/[0.04]' : ''"
              >
                <td class="px-2 py-2">
                  <input type="checkbox" class="rounded border-gray-600 bg-gray-900" :checked="selected.has(item.id)" :aria-label="item.description" @change="toggleOne(item.id)" />
                </td>
                <td class="px-2 py-2 whitespace-nowrap">
                  <span class="rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide" :class="KIND[item.kind]?.cls" :title="es ? KIND[item.kind]?.hintEs : KIND[item.kind]?.hintEn">
                    {{ es ? KIND[item.kind]?.es : KIND[item.kind]?.en }}
                  </span>
                  <span
                    v-if="stageOf(item)"
                    class="mt-1 block w-fit rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide"
                    :class="STAGE[stageOf(item)!].cls"
                  >
                    {{ es ? STAGE[stageOf(item)!].es : STAGE[stageOf(item)!].en }}
                  </span>
                </td>
                <td class="px-2 py-2 min-w-[14rem]">
                  <p class="text-white">{{ item.description || item.product_name }}</p>
                  <p v-if="item.product_name && item.product_name !== item.description" class="text-xs text-gray-500">
                    {{ es ? 'Tienda' : 'Shop' }}: {{ item.product_name }}<span v-if="item.product_sku" class="font-mono"> · #{{ item.product_sku }}</span>
                  </p>
                  <p v-else-if="item.product_sku" class="text-xs text-gray-500 font-mono">#{{ item.product_sku }}</p>
                  <p
                    v-if="item.match_score != null && Number(item.match_score) < WEAK_MATCH"
                    class="mt-0.5 text-[11px] text-amber-300"
                  >
                    {{ es ? `Coincidencia ${Math.round(Number(item.match_score) * 100)}%: revisa que sea el mismo producto` : `${Math.round(Number(item.match_score) * 100)}% match: check it is the same product` }}
                  </p>
                  <p v-if="item.kind === 'price'" class="mt-0.5 text-[11px] text-gray-400">
                    {{ es ? 'Excel' : 'Sheet' }} {{ money(item.inventory_price) }} · {{ es ? 'tienda' : 'shop' }} {{ money(item.shop_price) }}
                  </p>
                </td>
                <td class="px-2 py-2 text-gray-300 whitespace-nowrap">{{ item.supplier || '—' }}</td>
                <td class="px-2 py-2 text-gray-300">
                  <p class="whitespace-nowrap">{{ item.orders || '—' }}</p>
                  <p v-if="item.skus" class="text-[11px] font-mono text-gray-500">{{ item.skus }}</p>
                </td>
                <td class="px-2 py-2 text-gray-300">{{ item.size || '—' }}</td>
                <td class="px-2 py-2 text-right font-mono text-gray-300">{{ num(item.inventory_stock) }}</td>
                <td class="px-2 py-2 text-right font-mono whitespace-nowrap">
                  <span v-if="item.handed == null" class="text-gray-600">—</span>
                  <span v-else-if="item.handed === 0" class="text-[11px] font-sans font-bold uppercase tracking-wide text-gray-400">{{ es ? 'No entregado' : 'Not handed' }}</span>
                  <template v-else>
                    <span class="text-gray-200">{{ item.handed }}</span>
                    <p v-if="item.handover_sold" class="text-[10px] font-sans text-gray-500">{{ es ? 'vendió' : 'sold' }} {{ item.handover_sold }}</p>
                  </template>
                </td>
                <td class="px-2 py-2 text-right font-mono" :class="(item.difference ?? 0) < 0 ? 'text-red-300' : (item.difference ?? 0) > 0 ? 'text-amber-200' : 'text-gray-300'">
                  {{ num(item.shop_stock) }}
                </td>
                <td class="px-2 py-2 text-right font-mono whitespace-nowrap" :class="Number(item.value_at_risk) ? 'text-red-300' : 'text-gray-600'">
                  {{ Number(item.value_at_risk) ? money(Number(item.value_at_risk)) : '—' }}
                </td>
                <td class="px-2 py-2 text-xs text-gray-300 max-w-[16rem]">{{ item.comments || '—' }}</td>
                <td class="px-2 py-2 text-xs max-w-[16rem]" :class="item.notes ? 'text-gold-300' : 'text-gray-600'">{{ item.notes || '—' }}</td>
                <td class="px-2 py-2 min-w-[18rem]">
                  <!-- Write or edit -->
                  <template v-if="isEditing(item)">
                    <textarea
                      v-model="drafts[item.id]"
                      :rows="isPending(item) ? 1 : 3"
                      :placeholder="isLoss(item) ? (es ? '¿Qué pasó con estas piezas?' : 'What happened to these pieces?') : (es ? 'Opcional' : 'Optional')"
                      class="w-full resize-y rounded-lg border bg-gray-900 px-2 py-1 text-xs text-white placeholder-gray-600"
                      :class="isLoss(item) && isPending(item) ? 'border-red-500/50' : 'border-gold-400/50'"
                      :disabled="savingIds.has(item.id)"
                      @keydown.enter.exact.prevent="saveOne(item)"
                      @keydown.esc="cancelEdit(item)"
                    />
                    <div v-if="isDirty(item) || editing.has(item.id)" class="mt-1 flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        class="rounded-md bg-gold-400 px-2 py-0.5 text-[11px] font-bold text-black disabled:opacity-40"
                        :disabled="!(drafts[item.id] ?? '').trim() || savingIds.has(item.id)"
                        @click="saveOne(item)"
                      >
                        {{ savingIds.has(item.id) ? (es ? 'Guardando…' : 'Saving…') : (es ? 'Guardar' : 'Save') }}
                      </button>
                      <button type="button" class="rounded-md px-2 py-0.5 text-[11px] font-semibold text-gray-400 hover:text-white" @click="cancelEdit(item)">
                        {{ es ? 'Cancelar' : 'Cancel' }}
                      </button>
                      <span v-if="isDirty(item)" class="text-[10px] text-amber-300">{{ es ? 'Sin guardar' : 'Unsaved' }}</span>
                    </div>
                  </template>
                  <!-- Saved -->
                  <template v-else>
                    <p class="whitespace-pre-wrap text-xs text-gray-200">{{ item.justification }}</p>
                    <p class="mt-0.5 text-[10px] text-gray-600">
                      {{ item.justifier?.full_name || 'Admin' }} · {{ when(item.justified_at) }}
                    </p>
                    <div class="mt-1 flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        class="rounded-md border border-gray-700 px-2 py-0.5 text-[11px] font-semibold text-gray-300 hover:border-gold-400 hover:text-gold-400"
                        @click="startEdit(item)"
                      >
                        {{ es ? 'Editar' : 'Edit' }}
                      </button>
                      <button
                        type="button"
                        class="rounded-md border border-gray-800 px-2 py-0.5 text-[11px] font-semibold text-gray-500 hover:border-red-500/50 hover:text-red-300"
                        :disabled="savingIds.has(item.id)"
                        @click="askDeleteJustification(item)"
                      >
                        {{ es ? 'Borrar' : 'Delete' }}
                      </button>
                    </div>
                  </template>
                  <!-- Change history: every earlier text, restorable -->
                  <button
                    v-if="item.history?.length"
                    type="button"
                    class="mt-1 text-[10px] font-semibold text-gray-500 hover:text-white"
                    @click="toggleHistory(item.id)"
                  >
                    {{ es ? 'Historial' : 'History' }} ({{ item.history.length }}) {{ historyOpen.has(item.id) ? '▲' : '▼' }}
                  </button>
                  <ul v-if="historyOpen.has(item.id) && item.history?.length" class="mt-1 space-y-1 border-l border-gray-800 pl-2">
                    <li v-for="entry in item.history" :key="entry.id" class="text-[11px]">
                      <p class="text-gray-500">
                        <span class="font-bold" :class="entry.action === 'delete' ? 'text-red-300' : 'text-gray-400'">{{ es ? ACTION[entry.action].es : ACTION[entry.action].en }}</span>
                        · {{ entry.changer?.full_name || 'Admin' }} · {{ when(entry.changed_at) }}
                      </p>
                      <p v-if="entry.old_text" class="text-gray-500">
                        {{ es ? 'Antes' : 'Before' }}: <span class="text-gray-400 line-through decoration-gray-600">{{ entry.old_text }}</span>
                        <button
                          v-if="entry.old_text.trim() !== (item.justification ?? '').trim()"
                          type="button"
                          class="ml-1 font-semibold text-gold-400 hover:text-gold-300 disabled:opacity-50"
                          :disabled="savingIds.has(item.id)"
                          @click="restoreText(item, entry.old_text)"
                        >
                          {{ es ? 'Restaurar' : 'Restore' }}
                        </button>
                      </p>
                    </li>
                  </ul>
                </td>
              </tr>
              <tr v-if="!visibleItems.length">
                <td colspan="13" class="px-3 py-10 text-center text-sm text-gray-500">
                  {{ es ? 'Nada que mostrar con estos filtros.' : 'Nothing to show with these filters.' }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="text-xs text-gray-600">
          {{ es
            ? 'Guardar (o Enter) guarda la justificación; Shift+Enter agrega una línea y Esc cancela. Cada cambio o borrado queda en el historial de la fila y se puede restaurar. Selecciona varias filas para justificarlas juntas.'
            : 'Save (or Enter) stores the justification; Shift+Enter adds a line and Esc cancels. Every change or deletion stays in the row history and can be restored. Select several rows to justify them together.' }}
        </p>
        </template>
      </template>
    </template>

    <Teleport to="body">
      <div
        v-if="confirmBox"
        class="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4"
        @click.self="!confirming && (confirmBox = null)"
      >
        <div role="alertdialog" aria-modal="true" class="w-full max-w-md rounded-2xl border border-red-500/40 bg-gray-950 p-5 shadow-2xl">
          <p class="text-[11px] font-bold uppercase tracking-wide text-red-300">⚠ {{ es ? 'Advertencia' : 'Warning' }}</p>
          <h3 class="mt-1 text-lg font-black text-white">{{ confirmBox.title }}</h3>
          <p v-for="(line, i) in confirmBox.body" :key="i" class="mt-2 text-sm" :class="i === 0 ? 'text-gray-200' : 'text-gray-400'">{{ line }}</p>
          <div class="mt-5 flex justify-end gap-2">
            <button
              type="button"
              class="rounded-xl px-4 py-2 text-sm font-semibold text-gray-300 hover:text-white"
              :disabled="confirming"
              @click="confirmBox = null"
            >
              {{ es ? 'Cancelar' : 'Cancel' }}
            </button>
            <button
              type="button"
              class="rounded-xl bg-red-500 px-4 py-2 text-sm font-bold text-white hover:bg-red-400 disabled:opacity-60"
              :disabled="confirming"
              @click="runConfirm"
            >
              {{ confirming ? (es ? 'Un momento…' : 'One moment…') : confirmBox.confirm }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>
