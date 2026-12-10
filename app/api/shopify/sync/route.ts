import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { shopifyCreds } from '@/lib/tenant/integrations'

export const maxDuration = 60
import {
  fetchOrders,
  fetchProducts,
  computeMetrics,
  loadSteeroCosts,
  loadPrivateSalePrices,
  normalizeProducts,
  normalizeVariants,
  aggregateProductSales,
  type ShopifyConfig,
} from '@/lib/shopify'
import { recordStockSnapshots } from '@/lib/reorder/snapshots'

// ─── Supabase admin client (service role) ────────────────────────────────────

function getSupabase() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  )
}

// ─── Store configs ────────────────────────────────────────────────────────────

const BRANDS = ['bowa', 'moom', 'krom', 'yone']

// Construit les configs Shopify depuis tenant_integrations (DB-first + fallback env).
async function buildStores(brands: string[]): Promise<ShopifyConfig[]> {
  const list = await Promise.all(brands.map(async (brand) => {
    const c = await shopifyCreds(brand)
    return c.shop && c.token ? { shop: c.shop, accessToken: c.token, brand } as ShopifyConfig : null
  }))
  return list.filter((s): s is ShopifyConfig => s !== null)
}

// ─── Auth guard ───────────────────────────────────────────────────────────────

function isAuthorized(req: NextRequest): boolean {
  const header = req.headers.get('authorization') ?? ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : header
  return token === process.env.CRON_SECRET
}

// ─── Cron entry-point (GET) ───────────────────────────────────────────────────

// Vercel cron jobs send GET requests — sync the last 48 h (yesterday + today)
export async function GET(req: NextRequest) {
  const today      = new Date()
  const twoDaysAgo = new Date(today)
  twoDaysAgo.setDate(twoDaysAgo.getDate() - 1)

  const url = new URL(req.url)
  url.searchParams.set('from', fmtDate(twoDaysAgo))
  url.searchParams.set('to',   fmtDate(today))

  return POST(new NextRequest(url, { headers: req.headers }))
}

// ─── Handler ──────────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // date range: default to yesterday, override with ?date=YYYY-MM-DD or ?from=...&to=...
  const { searchParams } = new URL(req.url)
  const today = new Date()
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)

  const dateFrom    = searchParams.get('from') ?? searchParams.get('date') ?? fmtDate(yesterday)
  const dateTo      = searchParams.get('to')   ?? searchParams.get('date') ?? fmtDate(yesterday)
  const brandFilter = searchParams.get('brand') // optional: 'bowa' | 'moom'

  const stores  = await buildStores(brandFilter ? [brandFilter] : BRANDS)
  const supabase = getSupabase()
  const results: Record<string, { snapshots: number; products: number; product_sales?: number; error?: string }> = {}

  // Load shipping rates from brand_settings (ignore errors — table may not exist yet)
  const shippingRates: Record<string, number> = {}
  try {
    const { data: settingsRows } = await supabase
      .from('brand_settings')
      .select('brand, shipping_cost_per_order')
    for (const row of settingsRows ?? []) {
      if (row.shipping_cost_per_order > 0) shippingRates[row.brand] = row.shipping_cost_per_order
    }
  } catch { /* table not yet created — fall back to Shopify shipping */ }

  await Promise.all(stores.map(async (store) => {
    try {
      // ── 1. Fetch raw data ──────────────────────────────────────────────────
      // Brouillons : seulement dans product_variants (Réappro « Nouveautés »),
      // jamais dans les métriques ni la table products.
      const [orders, products, drafts] = await Promise.all([
        fetchOrders(store, dateFrom, dateTo),
        fetchProducts(store),
        fetchProducts(store, 'draft'),
      ])

      // ── 2. Compute metrics ─────────────────────────────────────────────────
      const shippingRate = shippingRates[store.brand] ?? 0
      const steeroCosts  = await loadSteeroCosts(supabase, store.brand)
      const privatePrices = await loadPrivateSalePrices(supabase, store.brand)
      const [metrics, normalizedProducts, variantRows] = await Promise.all([
        computeMetrics(store, orders, products, shippingRate, steeroCosts, privatePrices),
        normalizeProducts(store, products),
        normalizeVariants(store, [...products, ...drafts]),
      ])

      // ── 3. Upsert daily_snapshots ──────────────────────────────────────────
      let snapshotCount = 0
      if (metrics.length > 0) {
        const { error } = await supabase
          .from('daily_snapshots')
          .upsert(metrics, { onConflict: 'date,brand' })
        if (error) throw new Error(`daily_snapshots upsert: ${error.message}`)
        snapshotCount = metrics.length
      }

      // ── 4. Upsert products ─────────────────────────────────────────────────
      let productCount = 0
      if (normalizedProducts.length > 0) {
        const rows = normalizedProducts.map((p) => ({
          ...p,
          updated_at: new Date().toISOString(),
        }))
        const { error } = await supabase
          .from('products')
          .upsert(rows, { onConflict: 'shopify_id' })
        if (error) throw new Error(`products upsert: ${error.message}`)
        productCount = normalizedProducts.length
      }

      // ── 5. Upsert product_sales ────────────────────────────────────────────
      const productSalesRows = aggregateProductSales(store, orders, products)
      let productSalesCount = 0
      if (productSalesRows.length > 0) {
        const { error: delError } = await supabase
          .from('product_sales')
          .delete()
          .eq('brand', store.brand)
          .gte('date', dateFrom)
          .lte('date', dateTo)
        if (delError) throw new Error(`product_sales delete: ${delError.message}`)

        const { error: insError } = await supabase
          .from('product_sales')
          .insert(productSalesRows)
        if (insError) throw new Error(`product_sales insert: ${insError.message}`)
        productSalesCount = productSalesRows.length
      }

      // ── 6. Upsert product_variants ─────────────────────────────────────────
      if (variantRows.length > 0) {
        // Rows with cost: full upsert (overwrites cost_price)
        // Rows without cost: omit cost_price so existing value in DB is preserved
        const withCost    = variantRows.filter((v) => v.cost_price != null)
          .map((v) => ({ ...v, updated_at: new Date().toISOString() }))
        const withoutCost = variantRows.filter((v) => v.cost_price == null)
          // eslint-disable-next-line @typescript-eslint/no-unused-vars
          .map(({ cost_price, ...v }) => ({ ...v, updated_at: new Date().toISOString() }))

        if (withCost.length > 0) {
          const { error } = await supabase.from('product_variants').upsert(withCost, { onConflict: 'shopify_variant_id' })
          if (error) throw new Error(`product_variants upsert (with cost): ${error.message}`)
        }
        if (withoutCost.length > 0) {
          const { error } = await supabase.from('product_variants').upsert(withoutCost, { onConflict: 'shopify_variant_id' })
          if (error) throw new Error(`product_variants upsert (without cost): ${error.message}`)
        }

        // Delete variants that no longer exist in Shopify
        const activeIds = variantRows.map((v) => v.shopify_variant_id)
        await supabase
          .from('product_variants')
          .delete()
          .eq('brand', store.brand)
          .not('shopify_variant_id', 'in', `(${activeIds.join(',')})`)
      }

      // ── 7. COGS gap correction ─────────────────────────────────────────────
      // The Shopify batch inventory_items API silently omits cost for some products.
      // After every sync we re-apply the gap using product_variants.cost_price (DB),
      // which includes costs fixed manually (e.g. CaryExplorer via fix-caryexplorer).
      // Gap = max(0, expected_from_variants - batch_cogs) — no double-counting.
      try {
        const { data: dbVariants } = await supabase
          .from('product_variants')
          .select('shopify_product_id, cost_price')
          .eq('brand', store.brand)
          .not('cost_price', 'is', null)

        const costAcc = new Map<string, { sum: number; count: number }>()
        for (const v of dbVariants ?? []) {
          if (!v.shopify_product_id) continue
          const prev = costAcc.get(v.shopify_product_id) ?? { sum: 0, count: 0 }
          costAcc.set(v.shopify_product_id, { sum: prev.sum + v.cost_price, count: prev.count + 1 })
        }
        const avgCostByPid = new Map<string, number>()
        for (const [pid, { sum, count }] of costAcc) avgCostByPid.set(pid, sum / count)

        const { data: salesForRange } = await supabase
          .from('product_sales')
          .select('date, shopify_product_id, quantity')
          .eq('brand', store.brand)
          .gte('date', dateFrom)
          .lte('date', dateTo)
          .not('shopify_product_id', 'is', null)

        const expectedByDate = new Map<string, number>()
        for (const row of salesForRange ?? []) {
          const cost = avgCostByPid.get(row.shopify_product_id!)
          if (cost == null) continue
          expectedByDate.set(row.date, (expectedByDate.get(row.date) ?? 0) + cost * row.quantity)
        }

        const { data: currentSnaps } = await supabase
          .from('daily_snapshots')
          .select('date, cogs, gross_profit')
          .eq('brand', store.brand)
          .gte('date', dateFrom)
          .lte('date', dateTo)

        for (const snap of currentSnaps ?? []) {
          const expected = expectedByDate.get(snap.date) ?? 0
          const gap = Math.max(0, Math.round((expected - snap.cogs) * 100) / 100)
          if (gap > 0) {
            await supabase
              .from('daily_snapshots')
              .update({
                cogs:         Math.round((snap.cogs + gap) * 100) / 100,
                gross_profit: Math.round((snap.gross_profit - gap) * 100) / 100,
              })
              .eq('brand', store.brand)
              .eq('date', snap.date)
          }
        }
      } catch { /* gap correction is best-effort — don't fail the whole sync */ }

      // ── 8. Relevé de stock du jour, par entrepôt (Réappro : ruptures, réceptions) ──
      try { await recordStockSnapshots(supabase, store, products) } catch { /* best-effort */ }

      results[store.brand] ={ snapshots: snapshotCount, products: productCount, product_sales: productSalesCount }
    } catch (err) {
      results[store.brand] = {
        snapshots: 0,
        products: 0,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }))

  const hasErrors = Object.values(results).some((r) => r.error)

  return NextResponse.json(
    {
      ok: !hasErrors,
      range: { from: dateFrom, to: dateTo },
      results,
    },
    { status: hasErrors ? 207 : 200 }
  )
}

// ─── Utils ────────────────────────────────────────────────────────────────────

function fmtDate(d: Date): string {
  return d.toISOString().slice(0, 10)
}
