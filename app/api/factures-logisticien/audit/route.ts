// Audit « coût attendu » par mois, FIGÉ (stocké dans invoice_audit_monthly).
//   POST ?month=YYYY-MM     → calcule (join Shopify + modèle) et upsert le mois
//   POST ?all=1            → recalcule tous les mois présents dans invoice_lines
//   GET  ?month=YYYY-MM    → renvoie l'audit stocké du mois
//   GET                    → renvoie la liste (résumé) de tous les mois stockés
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { analyzeOrder, type OrderLine } from '@/lib/invoices/anomalies'
import { fetchMonthShopify } from '@/lib/invoices/shopifyJoin'
import { auditMonth, zoneOf, type AuditInput } from '@/lib/invoices/expectedCost'
import { eurRateFor } from '@/lib/invoices/rebuild'
import { shopifyCreds } from '@/lib/invoices/brandShopify'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

function admin() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
}

type DbLine = { order_key: string; invoice_month: string; line_type: string; total: string | number; shipping: string | number; service: string | number; line_date: string | null; is_fw: boolean | null }

async function allLines(db: ReturnType<typeof admin>, brand: string): Promise<DbLine[]> {
  const out: DbLine[] = []
  for (let off = 0; ; off += 1000) {
    const { data } = await db.from('invoice_lines')
      .select('order_key, invoice_month, line_type, total, shipping, service, line_date, is_fw')
      .eq('brand', brand).range(off, off + 999)
    const page = (data ?? []) as DbLine[]
    out.push(...page)
    if (page.length < 1000) break
  }
  return out
}

// Calcule et stocke l'audit d'UN mois. Renvoie le résumé stocké.
export async function computeAndStore(brand: string, month: string, lines?: DbLine[]) {
  const db = admin()
  const all = lines ?? await allLines(db, brand)

  // is_split par commande (toutes périodes, via le moteur d'anomalies) + transport/prépa NET du mois.
  const byKey = new Map<string, DbLine[]>()
  for (const l of all) { const a = byKey.get(l.order_key) ?? []; a.push(l); byKey.set(l.order_key, a) }

  const monthBilled = new Map<string, { ship: number; serv: number }>()
  const splitSet = new Set<string>()
  for (const [key, ls] of byKey) {
    const ol: OrderLine[] = ls.map(l => ({ line_type: l.line_type as OrderLine['line_type'], total: Number(l.total), line_date: l.line_date, is_fw: !!l.is_fw, invoice_month: l.invoice_month }))
    if (analyzeOrder(ol).is_split) splitSet.add(key)
    const mLines = ls.filter(l => l.invoice_month === month)
    if (mLines.length) {
      monthBilled.set(key, {
        ship: mLines.reduce((s, l) => s + Number(l.shipping), 0),
        serv: mLines.reduce((s, l) => s + Number(l.service), 0),
      })
    }
  }
  if (monthBilled.size === 0) return null

  const { shop: SHOP, token: TOKEN } = shopifyCreds(brand)
  const shop = await fetchMonthShopify(month, SHOP, TOKEN, new Set(monthBilled.keys()))
  const inputs: AuditInput[] = []
  for (const [key, b] of monthBilled) {
    const s = shop[key]
    if (!s) continue
    inputs.push({ order: key, ship: b.ship, serv: b.serv, weight_g: s.weight_g, items: s.items, zone: zoneOf(s.cc), is_split: splitSet.has(key) })
  }

  const { model, audit } = auditMonth(inputs)
  const usd_eur = await eurRateFor(month)
  const row = {
    brand, month, usd_eur,
    orders: audit.orders, with_weight: audit.withWeight, weight_coverage: audit.weightCoverage,
    surcharge_strong: audit.surchargeStrong, surcharge_ch: audit.surchargeCh,
    split_surcharge: audit.splitSurcharge, split_count: audit.splitCount,
    details: { model: { intercept: model.intercept, slope: model.slope, r2: model.r2 }, orders: audit.details.slice(0, 120) },
    computed_at: new Date().toISOString(),
  }
  await db.from('invoice_audit_monthly').upsert(row, { onConflict: 'brand,month' })
  return row
}

export async function POST(req: NextRequest) {
  const brand = req.nextUrl.searchParams.get('brand') ?? 'moom'
  const month = req.nextUrl.searchParams.get('month')
  const all = req.nextUrl.searchParams.get('all')

  if (all) {
    const db = admin()
    const lines = await allLines(db, brand)
    const months = [...new Set(lines.map(l => l.invoice_month))].sort()
    const done: string[] = []
    for (const m of months) {
      try { const r = await computeAndStore(brand, m, lines); if (r) done.push(m) } catch { /* skip */ }
    }
    return NextResponse.json({ ok: true, computed: done })
  }

  if (!month) return NextResponse.json({ error: 'month ou all requis' }, { status: 400 })
  try {
    const row = await computeAndStore(brand, month)
    if (!row) return NextResponse.json({ error: 'Aucune ligne pour ce mois' }, { status: 404 })
    return NextResponse.json({ ok: true, audit: row })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}

export async function GET(req: NextRequest) {
  const brand = req.nextUrl.searchParams.get('brand') ?? 'moom'
  const month = req.nextUrl.searchParams.get('month')
  const db = admin()
  if (month) {
    const { data } = await db.from('invoice_audit_monthly').select('*').eq('brand', brand).eq('month', month).maybeSingle()
    return NextResponse.json({ audit: data ?? null }, { headers: { 'Cache-Control': 'no-store' } })
  }
  const { data } = await db.from('invoice_audit_monthly')
    .select('month, usd_eur, orders, weight_coverage, surcharge_strong, surcharge_ch, split_surcharge, split_count, computed_at')
    .eq('brand', brand).order('month', { ascending: true })
  return NextResponse.json({ audits: data ?? [] }, { headers: { 'Cache-Control': 'no-store' } })
}
