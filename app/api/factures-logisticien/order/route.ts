// GET /api/factures-logisticien/order?brand=moom&key=%2333381
// Historique complet d'une commande : toutes ses lignes (tous mois), dans l'ordre + solde.
import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const brand = req.nextUrl.searchParams.get('brand') ?? 'moom'
  const key = req.nextUrl.searchParams.get('key')
  if (!key) return NextResponse.json({ error: 'key requis' }, { status: 400 })
  const db = createAdminClient()
  const { data } = await db.from('invoice_lines')
    .select('invoice_month, raw_order_name, line_type, line_date, total, shipping, service, duties, is_fw, origin, fx_rate')
    .eq('brand', brand).eq('order_key', key)
    .order('line_date', { ascending: true, nullsFirst: true }).order('invoice_month', { ascending: true })
  type Raw = { invoice_month: string; raw_order_name: string; line_type: string; line_date: string | null; total: number | string; shipping: number | string; service: number | string; duties: number | string; is_fw: boolean | null; origin: string | null; fx_rate: number | string }
  const raw = (data ?? []) as Raw[]
  const lines = raw.map((r) => ({
    invoice_month: r.invoice_month, raw_order_name: r.raw_order_name, line_type: r.line_type, line_date: r.line_date,
    total: Number(r.total), shipping: Number(r.shipping), service: Number(r.service), duties: Number(r.duties),
    is_fw: !!r.is_fw, origin: r.origin,
  }))
  const net = Math.round(lines.reduce((s, r) => s + r.total, 0) * 100) / 100
  const fx = raw.length ? Number(raw[0].fx_rate) || 0.92 : 0.92
  return NextResponse.json({ key, net, fx, lines }, { headers: { 'Cache-Control': 'no-store' } })
}
