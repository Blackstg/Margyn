// Enregistre la grille de prix d'une vente privée (issue du CSV Choose) puis
// recalcule les jours concernés : le CA Choose de chaque jour est reconstitué à
// partir des commandes Shopify à 0 € taguées « choose » × cette grille.
// POST { brand, source, prices: [{ variant_id, sku, product_title, price_ttc, payout_ht }], from, to }
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@supabase/auth-helpers-nextjs'
import { effectiveBrands } from '@/lib/access'
import { createAdminClient } from '@/lib/supabase'
import { POST as syncPOST } from '@/app/api/shopify/sync/route'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

async function allowed(req: NextRequest, brand: string): Promise<boolean> {
  try {
    const sb = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { cookies: { getAll() { return req.cookies.getAll() }, setAll() {} } })
    const { data: { user } } = await sb.auth.getUser()
    return !!user && (effectiveBrands(user.user_metadata?.role, user.user_metadata?.brands) as string[]).includes(brand)
  } catch { return false }
}

const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)

type Price = { variant_id: number | string; sku?: string; product_title?: string; price_ttc: number; payout_ht: number }

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({})) as { brand?: string; source?: string; prices?: Price[]; from?: string; to?: string }
  const brand = body.brand ?? ''
  if (!brand || !(await allowed(req, brand))) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 })
  const source = body.source || 'Choose'
  const prices = (body.prices ?? []).filter(p => Number(p.variant_id) > 0 && p.payout_ht > 0)

  const admin = createAdminClient()
  if (prices.length) {
    const { error } = await admin.from('private_sale_prices').upsert(prices.map(p => ({
      brand, source, variant_id: Number(p.variant_id), sku: p.sku || null, product_title: p.product_title || null,
      price_ttc: p.price_ttc, payout_ht: p.payout_ht, updated_at: new Date().toISOString(),
    })), { onConflict: 'brand,source,variant_id' })
    if (error) return NextResponse.json({ error: `Grille de prix : ${error.message}` }, { status: 500 })
  }

  // Recalcule les jours de la vente (synchro Shopify de la marque sur la période).
  let resync: unknown = null
  if (isDay(body.from) && isDay(body.to)) {
    const url = `https://steero.io/api/shopify/sync?brand=${encodeURIComponent(brand)}&from=${body.from}&to=${body.to}`
    const res = await syncPOST(new NextRequest(url, { method: 'POST', headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }))
    resync = await res.json().catch(() => null)
    if (!res.ok) return NextResponse.json({ error: 'Recalcul des jours impossible', resync }, { status: 502 })
  }

  // Résultat : CA reconstitué par jour sur la période
  const { data: days } = isDay(body.from) && isDay(body.to)
    ? await admin.from('daily_snapshots').select('date, private_sales_ca, private_sales_ttc, private_sales_count, private_sales_unpriced')
        .eq('brand', brand).gte('date', body.from).lte('date', body.to).order('date')
    : { data: [] }
  return NextResponse.json({ saved: prices.length, days: days ?? [] })
}
