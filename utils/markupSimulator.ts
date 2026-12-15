/** What the Ganancia % popup works on: an Inventario line or a Skateshop product. */
export interface MarkupTarget {
  title: string
  subtitle?: string
  /** Wholesale cost per piece; null when unknown. */
  unitCost: number | null
  /** Shipping per piece, on top of the cost. */
  shipping?: number
  /** Sale price today. */
  price: number | null
  /** Markup today as a fraction (0.7 = cost × 1.7); derived from the price when missing. */
  markup?: number | null
  stock?: number
  /** Pieces bought (Inventario only). */
  pieces?: number
  /** Where today's price comes from. */
  source: 'excel' | 'app' | 'shop'
  /** source 'app': the Excel's own values, shown next to the app price. */
  excelPrice?: number | null
  excelMarkup?: number | null
}

/** As in the Excel: price = cost × (1 + %), rounded up to a price you can charge. */
export function priceForMarkup(unitCost: number, markupPercent: number): { exact: number; price: number } {
  const exact = unitCost * (1 + markupPercent / 100)
  return { exact, price: Math.ceil(exact / 10) * 10 }
}

/** Today's markup in whole percent: the stored one, or the one the price implies. */
export function currentMarkupPercent(target: MarkupTarget): number {
  if (target.markup != null) return Math.round(target.markup * 100)
  if (target.price && target.unitCost) return Math.round((target.price / target.unitCost - 1) * 100)
  return 0
}
