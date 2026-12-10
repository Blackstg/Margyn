// Reconstruit la projection invoice_lines + invoice_orders à partir des résumés
// importés (logistician_invoice_summaries), via le modèle pur testé. Rejouable :
// on vide puis on réinsère pour la marque. Appelé à chaque import et pour la migration.
import { createAdminClient } from '@/lib/supabase'
import { toInvoiceLine, type RawRow, type InvoiceLine } from '@/lib/invoices/model'

const r2 = (x: number): number => Math.round(x * 100) / 100

// Taux USD→EUR du mois (figé), même logique que shippingCost.eurRate (1er du mois suivant).
const rateCache = new Map<string, number>()
export async function eurRateFor(month: string): Promise<number> {
  const hit = rateCache.get(month); if (hit != null) return hit
  const [y, m] = month.split('-').map(Number)
  const date = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`
  let rate = 0.92
  try {
    const r = await fetch(`https://api.frankfurter.dev/v1/${date}?from=USD&to=EUR`, { next: { revalidate: 86400 } })
    if (r.ok) rate = ((await r.json()) as { rates?: { EUR?: number } }).rates?.EUR ?? 0.92
  } catch { /* 0.92 */ }
  rateCache.set(month, rate); return rate
}

export async function rebuildInvoiceModel(brand: string): Promise<{ brand: string; lines: number; orders: number }> {
  const db = createAdminClient()
  const { data: sums } = await db.from('logistician_invoice_summaries').select('id, month, invoice_rows').eq('brand', brand)

  type Row = { month: string; L: InvoiceLine }
  const rows: Row[] = []
  const lineRecords: Record<string, unknown>[] = []
  for (const s of (sums ?? []) as { id: string; month: string; invoice_rows?: RawRow[] | null }[]) {
    const fx = await eurRateFor(s.month)
    for (const raw of (s.invoice_rows ?? [])) {
      if (!raw.order_name || String(raw.order_name).trim() === '') continue
      const L = toInvoiceLine(raw)
      rows.push({ month: s.month, L })
      lineRecords.push({
        brand, invoice_month: s.month, raw_order_name: L.raw_order_name, order_key: L.order_key,
        line_type: L.line_type, line_date: L.line_date, total: L.total, shipping: L.shipping,
        service: L.service, duties: L.duties, sku: L.sku, is_fw: L.is_fw,
        origin: L.is_fw ? 'France' : null,   // isFW = entrepôt France
        fx_rate: fx, source_summary_id: s.id,
      })
    }
  }

  // Lignes (rejouable)
  await db.from('invoice_lines').delete().eq('brand', brand)
  for (let i = 0; i < lineRecords.length; i += 800) {
    const { error } = await db.from('invoice_lines').insert(lineRecords.slice(i, i + 800))
    if (error) throw new Error(`invoice_lines insert: ${error.message}`)
  }

  // Vue par commande
  const byKey = new Map<string, Row[]>()
  for (const r of rows) { const a = byKey.get(r.L.order_key) ?? []; a.push(r); byKey.set(r.L.order_key, a) }
  const orderRecords: Record<string, unknown>[] = []
  for (const [key, rs] of byKey) {
    const charges = rs.filter(r => r.L.line_type === 'charge')
    const firstCharge = charges.slice().sort((a, b) => (a.L.line_date ?? '').localeCompare(b.L.line_date ?? ''))[0]?.L.total ?? null
    const resendTotal = rs.filter(r => r.L.line_type === 'resend').reduce((s, r) => s + r.L.total, 0)
    const netTotal = rs.reduce((s, r) => s + r.L.total, 0)
    orderRecords.push({
      brand, order_key: key,
      months: [...new Set(rs.map(r => r.month))].sort(),
      n_charges: charges.length,
      n_credits: rs.filter(r => r.L.line_type === 'credit').length,
      n_resends: rs.filter(r => r.L.line_type === 'resend').length,
      net_total: r2(netTotal),
      net_shipping: r2(rs.reduce((s, r) => s + r.L.shipping, 0)),
      net_service: r2(rs.reduce((s, r) => s + r.L.service, 0)),
      net_duties: r2(rs.reduce((s, r) => s + r.L.duties, 0)),
      first_charge: firstCharge,
      rebill_delta: firstCharge != null ? r2(netTotal - firstCharge - resendTotal) : null,
    })
  }
  await db.from('invoice_orders').delete().eq('brand', brand)
  for (let i = 0; i < orderRecords.length; i += 800) {
    const { error } = await db.from('invoice_orders').insert(orderRecords.slice(i, i + 800))
    if (error) throw new Error(`invoice_orders insert: ${error.message}`)
  }

  return { brand, lines: lineRecords.length, orders: orderRecords.length }
}
