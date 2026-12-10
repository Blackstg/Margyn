import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { rebuildInvoiceModel } from '@/lib/invoices/rebuild'
import { computeAndStore } from '@/app/api/factures-logisticien/audit/route'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

function getAdmin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  )
}

export async function GET(req: NextRequest) {
  const month = req.nextUrl.searchParams.get('month')
  const brand = req.nextUrl.searchParams.get('brand') ?? 'moom'
  const admin = getAdmin()

  if (month) {
    // Full data for a specific month (used when loading from history chips)
    const { data } = await admin
      .from('logistician_invoice_summaries')
      .select('*')
      .eq('brand', brand)
      .eq('month', month)
      .maybeSingle()
    return NextResponse.json({ summary: data ?? null })
  }

  // Summary list for history chips
  const { data } = await admin
    .from('logistician_invoice_summaries')
    .select('month, fw_count, fw_total, normal_total, double_billing_count, anomaly_count')
    .eq('brand', brand)
    .order('month', { ascending: true })
  return NextResponse.json({ summaries: data ?? [] })
}

export async function POST(req: NextRequest) {
  const body = await req.json()
  const brand = req.nextUrl.searchParams.get('brand') ?? body?.brand ?? 'moom'
  const admin = getAdmin()
  // Ne pas stocker un éventuel `brand` du body à côté : on force la valeur résolue.
  const { brand: _ignore, ...rest } = body ?? {}
  void _ignore
  await admin
    .from('logistician_invoice_summaries')
    .upsert({ ...rest, brand }, { onConflict: 'month,brand' })
  // Régénère la projection signée invoice_lines/invoice_orders (Lot 1) via le modèle testé.
  let rebuild: unknown = null
  try { rebuild = await rebuildInvoiceModel(brand) } catch (e) { rebuild = { error: (e as Error).message } }
  // Fige l'audit « coût attendu » (Lot 3) du mois importé (best-effort, non bloquant).
  let audit: unknown = null
  if (body?.month) {
    try { audit = await computeAndStore(brand, String(body.month)) } catch (e) { audit = { error: (e as Error).message } }
  }
  return NextResponse.json({ ok: true, rebuild, audit })
}
