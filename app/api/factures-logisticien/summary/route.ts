// GET /api/factures-logisticien/summary?brand=moom&month=2026-11
// Totaux SIGNÉS du mois (transport/prépa/taxes, avoirs déduits), commandes distinctes,
// coût par commande, écart au mois précédent, ratio dans le CA. Lit la projection
// invoice_lines (Lot 1). Montants en USD + équivalent EUR (taux figé du mois).
import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase'
import { aggregate, type InvoiceLine } from '@/lib/invoices/model'

export const dynamic = 'force-dynamic'

type LineRow = { order_key: string; line_type: string; total: string | number; shipping: string | number; service: string | number; duties: string | number; fx_rate: string | number | null }

const toLine = (r: LineRow): InvoiceLine => ({
  raw_order_name: '', order_key: r.order_key, line_type: r.line_type as InvoiceLine['line_type'],
  line_date: null, total: Number(r.total), shipping: Number(r.shipping), service: Number(r.service),
  duties: Number(r.duties), sku: null, is_fw: false,
})

function prevMonth(m: string): string {
  const [y, mm] = m.split('-').map(Number)
  return mm === 1 ? `${y - 1}-12` : `${y}-${String(mm - 1).padStart(2, '0')}`
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams
  const brand = sp.get('brand') ?? 'moom'
  const month = sp.get('month')
  if (!month) return NextResponse.json({ error: 'month requis' }, { status: 400 })
  const db = createAdminClient()

  const load = async (m: string) => {
    // Pagination (piège PostgREST max-rows=1000 : nov a 1 655 lignes).
    const rows: LineRow[] = []
    for (let from = 0; ; from += 1000) {
      const { data } = await db.from('invoice_lines')
        .select('order_key, line_type, total, shipping, service, duties, fx_rate')
        .eq('brand', brand).eq('invoice_month', m)
        .range(from, from + 999)
      const page = (data ?? []) as LineRow[]
      rows.push(...page)
      if (page.length < 1000) break
    }
    const t = aggregate(rows.map(toLine))
    const fx = rows.length ? Number(rows[0].fx_rate) || 0.92 : 0.92
    return { t, fx }
  }

  const cur = await load(month)
  const prev = await load(prevMonth(month))

  // CA du mois en EUR — MÊME définition que la page Marges : somme de product_sales.revenue
  // (lignes revenue>0), paginée (piège PostgREST max-rows=1000). NE PAS utiliser
  // daily_snapshots.total_sales (définition différente → 121 596 € vs 114 005 € en nov).
  const from = `${month}-01`
  const [y, mm] = month.split('-').map(Number)
  const to = `${month}-${String(new Date(y, mm, 0).getDate()).padStart(2, '0')}`
  let caEur = 0
  for (let off = 0; ; off += 1000) {
    const { data } = await db.from('product_sales').select('revenue')
      .eq('brand', brand).gte('date', from).lte('date', to).gt('revenue', 0)
      .range(off, off + 999)
    const page = (data ?? []) as { revenue: number | null }[]
    caEur += page.reduce((s, r) => s + (Number(r.revenue) || 0), 0)
    if (page.length < 1000) break
  }

  const eur = (usd: number, fx: number) => Math.round(usd * fx * 100) / 100
  const livraisonEur = eur(cur.t.netTotal, cur.fx)

  return NextResponse.json({
    brand, month, fx: cur.fx,
    usd: cur.t,
    eur: {
      netTotal: eur(cur.t.netTotal, cur.fx),
      netShipping: eur(cur.t.netShipping, cur.fx),
      netService: eur(cur.t.netService, cur.fx),
      netDuties: eur(cur.t.netDuties, cur.fx),
      costPerOrder: cur.t.orders ? Math.round((cur.t.netTotal * cur.fx / cur.t.orders) * 100) / 100 : 0,
    },
    prev: { netTotal: prev.t.netTotal, costPerOrder: prev.t.costPerOrder, orders: prev.t.orders },
    ca: { eur: Math.round(caEur), ratio: caEur > 0 ? livraisonEur / caEur : null },
  }, { headers: { 'Cache-Control': 'no-store' } })
}
