// Charge le cache « Retour en stock » (Supabase) et calcule statuts + KPIs + vues.
// SERVER ONLY. Lecture seule, aucune écriture Klaviyo/Shopify.
import { createAdminClient } from '@/lib/supabase'
import { computeStatuses, type Req, type EmailEv, type OrderEv, type ReqStatus, type BisStatus } from '@/lib/bis/status'

export type RequestRow = {
  event_id: string
  product_id: string | null
  product_name: string | null
  variant_id: string | null
  variant_name: string | null
  email: string | null
  requested_at: string
  status: BisStatus
  emailed_at: string | null
  ordered_at: string | null
  order_name: string | null
  order_value: number | null
  ambiguous: boolean
  price: number | null
  stock: number | null
  image: string | null
}

export type VariantAgg = { variant_id: string | null; variant_name: string | null; pending: number; prevenus: number; commandes: number; last_request_at: string | null; total: number; stock: number | null; price: number | null; image: string | null; potential: number }
export type ProductAgg = { product_id: string | null; product_name: string | null; pending: number; prevenus: number; commandes: number; last_request_at: string | null; total: number; potential: number; image: string | null; variants: VariantAgg[] }
export type Funnel = { demandes: number; prevenus: number; ouverts: number; cliques: number; commandes: number }

export type BisData = {
  synced_at: string | null
  kpis: { requests: number; emailed: number; openRate: number | null; clickRate: number | null; orders: number; revenue: number }
  funnel: Funnel
  pending: { count: number; potential: number }
  products: ProductAgg[]
  requests: RequestRow[]
}

async function loadAll<T>(table: string, cols: string, brand: string): Promise<T[]> {
  const db = createAdminClient()
  const out: T[] = []
  for (let off = 0; ; off += 1000) {
    const { data } = await db.from(table).select(cols).eq('brand', brand).range(off, off + 999)
    const page = (data ?? []) as T[]
    out.push(...page)
    if (page.length < 1000) break
  }
  return out
}

const inPeriod = (iso: string | null, sinceMs: number) => !!iso && new Date(iso).getTime() >= sinceMs

export async function loadBisData(brand: string, opts: { periodDays?: number } = {}): Promise<BisData> {
  const db = createAdminClient()
  const periodDays = opts.periodDays ?? 30
  const sinceMs = Date.now() - periodDays * 86400_000

  type RReq = { event_id: string; profile_id: string | null; email: string | null; product_id: string | null; product_name: string | null; variant_id: string | null; variant_name: string | null; price: number | string | null; requested_at: string }
  type REmail = { profile_id: string | null; kind: 'received' | 'opened' | 'clicked'; occurred_at: string }
  type ROrder = { profile_id: string | null; occurred_at: string; value: number | string | null; variants: { variant_id: string | null }[] | null; order_name: string | null }
  type RVar = { shopify_variant_id: string; stock_quantity: number | null; sell_price: number | string | null; image_url: string | null }

  const [reqs, emails, orders, variants, metaRes] = await Promise.all([
    loadAll<RReq>('bis_requests', 'event_id,profile_id,email,product_id,product_name,variant_id,variant_name,price,requested_at', brand),
    loadAll<REmail>('bis_email_events', 'profile_id,kind,occurred_at', brand),
    loadAll<ROrder>('bis_orders', 'profile_id,occurred_at,value,variants,order_name', brand),
    loadAll<RVar>('product_variants', 'shopify_variant_id,stock_quantity,sell_price,image_url', brand),
    db.from('bis_sync_meta').select('last_synced_at').eq('brand', brand).maybeSingle(),
  ])

  // Stock / prix / image par variante, depuis les données Shopify déjà présentes dans Steero.
  const varMap = new Map<string, { stock: number | null; price: number | null; image: string | null }>()
  for (const v of variants) varMap.set(v.shopify_variant_id, { stock: v.stock_quantity ?? null, price: v.sell_price != null ? Number(v.sell_price) : null, image: v.image_url })

  // Statuts (globaux, toutes périodes).
  const reqIn: Req[] = reqs.map(r => ({ event_id: r.event_id, profile_id: r.profile_id ?? '', variant_id: r.variant_id, requested_at: r.requested_at }))
  const emailIn: EmailEv[] = emails.filter(e => e.profile_id).map(e => ({ profile_id: e.profile_id!, kind: e.kind, occurred_at: e.occurred_at }))
  const orderIn: OrderEv[] = orders.filter(o => o.profile_id).map(o => ({
    profile_id: o.profile_id!, occurred_at: o.occurred_at, value: Number(o.value) || 0,
    variants: (o.variants ?? []).map(v => v.variant_id).filter((v): v is string => !!v), name: o.order_name,
  }))
  const statuses = computeStatuses(reqIn, emailIn, orderIn)

  // Vue par demande.
  const requests: RequestRow[] = reqs.map(r => {
    const s = statuses.get(r.event_id) as ReqStatus
    const vinfo = r.variant_id ? varMap.get(r.variant_id) : undefined
    const price = vinfo?.price ?? (r.price != null ? Number(r.price) : null)
    return {
      event_id: r.event_id, product_id: r.product_id, product_name: r.product_name,
      variant_id: r.variant_id, variant_name: r.variant_name, email: r.email, requested_at: r.requested_at,
      status: s.status, emailed_at: s.emailed_at, ordered_at: s.ordered_at, order_name: s.order_name, order_value: s.order_value, ambiguous: s.ambiguous,
      price, stock: vinfo?.stock ?? null, image: vinfo?.image ?? null,
    }
  }).sort((a, b) => new Date(b.requested_at).getTime() - new Date(a.requested_at).getTime())

  // Étapes atteintes (pour funnel + colonnes « Prévenus / Commandes »). a_verifier = e-mail parti.
  const reachedPrevenu = (st: BisStatus) => st === 'prevenu' || st === 'ouvert' || st === 'clique' || st === 'commande' || st === 'a_verifier'
  const reachedOuvert  = (st: BisStatus) => st === 'ouvert' || st === 'clique' || st === 'commande'
  const reachedClique  = (st: BisStatus) => st === 'clique' || st === 'commande'

  // Vue par produit → coloris.
  const prodMap = new Map<string, ProductAgg>()
  for (const r of requests) {
    const pk = r.product_id ?? r.product_name ?? '—'
    let p = prodMap.get(pk)
    if (!p) { p = { product_id: r.product_id, product_name: r.product_name, pending: 0, prevenus: 0, commandes: 0, last_request_at: null, total: 0, potential: 0, image: null, variants: [] }; prodMap.set(pk, p) }
    p.total++
    if (r.status === 'en_attente') { p.pending++; p.potential += r.price ?? 0 }
    if (reachedPrevenu(r.status)) p.prevenus++
    if (r.status === 'commande') p.commandes++
    if (!p.image && r.image) p.image = r.image
    if (!p.last_request_at || new Date(r.requested_at) > new Date(p.last_request_at)) p.last_request_at = r.requested_at
    const vk = r.variant_id ?? r.variant_name ?? '—'
    let v = p.variants.find(x => (x.variant_id ?? x.variant_name ?? '—') === vk)
    if (!v) { v = { variant_id: r.variant_id, variant_name: r.variant_name, pending: 0, prevenus: 0, commandes: 0, last_request_at: null, total: 0, stock: r.stock, price: r.price, image: r.image, potential: 0 }; p.variants.push(v) }
    v.total++
    if (r.status === 'en_attente') { v.pending++; v.potential += r.price ?? 0 }
    if (reachedPrevenu(r.status)) v.prevenus++
    if (r.status === 'commande') v.commandes++
    if (!v.last_request_at || new Date(r.requested_at) > new Date(v.last_request_at)) v.last_request_at = r.requested_at
  }
  const products = [...prodMap.values()].sort((a, b) => b.pending - a.pending || b.total - a.total)
  for (const p of products) p.variants.sort((a, b) => b.pending - a.pending || b.total - a.total)

  // Entonnoir : cohorte des demandes de la période, par étape atteinte.
  const cohort = requests.filter(r => inPeriod(r.requested_at, sinceMs))
  const funnel: Funnel = {
    demandes: cohort.length,
    prevenus: cohort.filter(r => reachedPrevenu(r.status)).length,
    ouverts: cohort.filter(r => reachedOuvert(r.status)).length,
    cliques: cohort.filter(r => reachedClique(r.status)).length,
    commandes: cohort.filter(r => r.status === 'commande').length,
  }

  // Indicateurs de décision (état courant, toutes périodes).
  const pendingReqs = requests.filter(r => r.status === 'en_attente')
  const pending = { count: pendingReqs.length, potential: Math.round(pendingReqs.reduce((s, r) => s + (r.price ?? 0), 0) * 100) / 100 }

  // KPIs sur la période.
  const emailedInPeriod = emails.filter(e => e.kind === 'received' && inPeriod(e.occurred_at, sinceMs)).length
  const openedInPeriod = emails.filter(e => e.kind === 'opened' && inPeriod(e.occurred_at, sinceMs)).length
  const clickedInPeriod = emails.filter(e => e.kind === 'clicked' && inPeriod(e.occurred_at, sinceMs)).length
  const orderedReqs = requests.filter(r => r.status === 'commande' && inPeriod(r.ordered_at, sinceMs))
  const kpis = {
    requests: cohort.length,
    emailed: emailedInPeriod,
    openRate: emailedInPeriod ? openedInPeriod / emailedInPeriod : null,
    clickRate: emailedInPeriod ? clickedInPeriod / emailedInPeriod : null,
    orders: orderedReqs.length,
    revenue: Math.round(orderedReqs.reduce((s, r) => s + (r.order_value ?? 0), 0) * 100) / 100,
  }

  return { synced_at: (metaRes.data?.last_synced_at as string | null) ?? null, kpis, funnel, pending, products, requests }
}
