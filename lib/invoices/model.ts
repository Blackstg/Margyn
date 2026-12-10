// Modèle "Factures logisticien" — Lot 1.
// Transforme une ligne brute de facture (invoice_rows) en enregistrement SIGNÉ, puis
// agrège par commande et calcule les totaux justes (avoirs déduits, taxes isolées).
// Fonctions PURES (aucun I/O) → testables hors-ligne contre des données réelles.

export type RawRow = {
  order_name?: string
  date?: string
  total_price?: number | string
  shipping_price?: number | string
  service_price?: number | string
  sku?: string
  isFW?: boolean
}

export type LineType = 'charge' | 'credit' | 'resend'

export type InvoiceLine = {
  raw_order_name: string
  order_key: string
  line_type: LineType
  line_date: string | null
  total: number      // signé, tel que dans le fichier
  shipping: number   // signé (×-1 si avoir)
  service: number    // signé (×-1 si avoir)
  duties: number     // total - shipping - service (après signature)
  sku: string | null
  is_fw: boolean
}

const num = (v: unknown): number => {
  const x = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(',', '.'))
  return Number.isFinite(x) ? x : 0
}
const r2 = (x: number): number => Math.round(x * 100) / 100

// Numéro normalisé : suffixe après le premier tiret retiré, espaces retirés. Ex. "#33381-resend" → "#33381".
export function normalizeOrderKey(name: string): string {
  return String(name).split('-')[0].replace(/\s/g, '')
}

// credit si total < 0 ; resend si le nom contient « resend » ; sinon charge.
export function classifyLine(name: string, total: number): LineType {
  if (total < 0) return 'credit'
  if (/resend/i.test(String(name))) return 'resend'
  return 'charge'
}

export function toInvoiceLine(row: RawRow): InvoiceLine {
  const raw = String(row.order_name ?? '').trim()
  const total = num(row.total_price)
  const line_type = classifyLine(raw, total)
  const sign = line_type === 'credit' ? -1 : 1
  const shipping = sign * num(row.shipping_price)
  const service = sign * num(row.service_price)
  return {
    raw_order_name: raw,
    order_key: normalizeOrderKey(raw),
    line_type,
    line_date: row.date ? String(row.date) : null,
    total,
    shipping,
    service,
    duties: Math.round((total - shipping - service) * 1e6) / 1e6,
    sku: row.sku ? String(row.sku) : null,
    is_fw: !!row.isFW,
  }
}

export type Totals = {
  lines: number
  orders: number        // nombre de order_key distincts
  credits: number
  resends: number
  netTotal: number      // = netShipping + netService + netDuties
  netShipping: number
  netService: number
  netDuties: number     // "Taxes"
  resendsTotal: number
  costPerOrder: number  // netTotal / orders distincts
}

export function aggregate(lines: InvoiceLine[]): Totals {
  const orders = new Set<string>()
  let netTotal = 0, netShipping = 0, netService = 0, netDuties = 0, resendsTotal = 0
  let credits = 0, resends = 0
  for (const l of lines) {
    orders.add(l.order_key)
    netTotal += l.total
    netShipping += l.shipping
    netService += l.service
    netDuties += l.duties
    if (l.line_type === 'credit') credits += 1
    if (l.line_type === 'resend') { resends += 1; resendsTotal += l.total }
  }
  return {
    lines: lines.length,
    orders: orders.size,
    credits,
    resends,
    netTotal: r2(netTotal),
    netShipping: r2(netShipping),
    netService: r2(netService),
    netDuties: r2(netDuties),
    resendsTotal: r2(resendsTotal),
    costPerOrder: orders.size ? r2(netTotal / orders.size) : 0,
  }
}
