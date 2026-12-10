// GET /api/factures-logisticien/anomalies?brand=moom
// Détecte les anomalies PAR COMMANDE (tous mois confondus) via le moteur Lot 2 :
// R1/R2 (rouge, à réclamer), J1/J2 (orange, à justifier). Remplace les anciens types
// high_shipping/high_service/suspicious (faux positifs, écart à la moyenne).
import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase'
import { analyzeOrder, type OrderLine, type Rule } from '@/lib/invoices/anomalies'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

type DbLine = { order_key: string; invoice_month: string; raw_order_name: string; line_type: string; total: string | number; line_date: string | null; is_fw: boolean | null }

const RULE_LABEL: Record<Rule, string> = {
  R1: 'Double facturation', R2: 'Avoir incomplet',
  J1: 'Refacturation plus chère', J2: 'Envoi fractionné',
}

export async function GET(req: NextRequest) {
  const brand = req.nextUrl.searchParams.get('brand') ?? 'moom'
  const db = createAdminClient()

  // Toutes les lignes (paginées : piège PostgREST max-rows=1000).
  const lines: DbLine[] = []
  for (let off = 0; ; off += 1000) {
    const { data } = await db.from('invoice_lines')
      .select('order_key, invoice_month, raw_order_name, line_type, total, line_date, is_fw')
      .eq('brand', brand).range(off, off + 999)
    const page = (data ?? []) as DbLine[]
    lines.push(...page)
    if (page.length < 1000) break
  }

  const byKey = new Map<string, DbLine[]>()
  for (const l of lines) { const a = byKey.get(l.order_key) ?? []; a.push(l); byKey.set(l.order_key, a) }

  type AnoOrder = { order_key: string; months: string[]; net: number; amount: number; is_split: boolean }
  const groups = new Map<Rule, AnoOrder[]>()
  let splitCount = 0, splitSurcout = 0
  const push = (rule: Rule, o: AnoOrder) => { const a = groups.get(rule) ?? []; a.push(o); groups.set(rule, a) }

  for (const [key, ls] of byKey) {
    const ol: OrderLine[] = ls.map((l) => ({ line_type: l.line_type as OrderLine['line_type'], total: Number(l.total), line_date: l.line_date, is_fw: !!l.is_fw, invoice_month: l.invoice_month }))
    const a = analyzeOrder(ol)
    const months = [...new Set(ls.map((l) => l.invoice_month))].sort()
    if (a.is_split) { splitCount += 1; splitSurcout += a.split_surcout }
    for (const an of a.anomalies) {
      push(an.rule, { order_key: key, months, net: a.net_total, amount: an.amount, is_split: a.is_split })
    }
  }

  const r2 = (x: number) => Math.round(x * 100) / 100
  const result = (['R1', 'R2', 'J1', 'J2'] as Rule[]).map((rule) => {
    const orders = (groups.get(rule) ?? []).sort((a, b) => b.amount - a.amount)
    return {
      rule, label: RULE_LABEL[rule], level: rule.startsWith('R') ? 'red' : 'orange',
      count: orders.length, total: r2(orders.reduce((s, o) => s + o.amount, 0)), orders,
    }
  }).filter((g) => g.count > 0)

  const claim = r2(result.filter((g) => g.level === 'red').reduce((s, g) => s + g.total, 0))
  const potential = r2(result.filter((g) => g.level === 'orange').reduce((s, g) => s + g.total, 0))

  return NextResponse.json({
    brand,
    claim, claimOrders: result.filter((g) => g.level === 'red').reduce((s, g) => s + g.count, 0),
    potential, potentialOrders: result.filter((g) => g.level === 'orange').reduce((s, g) => s + g.count, 0),
    splits: { count: splitCount, surcout: r2(splitSurcout), avg: splitCount ? r2(splitSurcout / splitCount) : 0 },
    groups: result,
  }, { headers: { 'Cache-Control': 'no-store' } })
}
