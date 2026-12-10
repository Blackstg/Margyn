import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'

// Route de données live (Shopify/Supabase) — jamais de pré-génération statique au build.
export const dynamic = 'force-dynamic'

function getAdmin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  )
}

type Zone = 'nord-est' | 'nord-ouest' | 'sud-est' | 'sud-ouest'

const ZONE_MAP: Record<string, Zone> = {
  '08':'nord-est','10':'nord-est','51':'nord-est','52':'nord-est','54':'nord-est',
  '55':'nord-est','57':'nord-est','67':'nord-est','68':'nord-est','88':'nord-est',
  '70':'nord-est','90':'nord-est','25':'nord-est','39':'nord-est','71':'nord-est',
  '21':'nord-est','89':'nord-est','58':'nord-est','02':'nord-est','60':'nord-est',
  '80':'nord-est','59':'nord-est','62':'nord-est',
  '75':'nord-ouest','77':'nord-ouest','78':'nord-ouest','91':'nord-ouest','92':'nord-ouest',
  '93':'nord-ouest','94':'nord-ouest','95':'nord-ouest','27':'nord-ouest','76':'nord-ouest',
  '14':'nord-ouest','50':'nord-ouest','61':'nord-ouest','72':'nord-ouest','53':'nord-ouest',
  '44':'nord-ouest','49':'nord-ouest','85':'nord-ouest','56':'nord-ouest','29':'nord-ouest',
  '22':'nord-ouest','35':'nord-ouest','45':'nord-ouest','28':'nord-ouest','41':'nord-ouest',
  '37':'nord-ouest','36':'nord-ouest','18':'nord-ouest','03':'nord-ouest',
  '01':'sud-est','38':'sud-est','73':'sud-est','74':'sud-est','69':'sud-est',
  '42':'sud-est','43':'sud-est','63':'sud-est','15':'sud-est','07':'sud-est',
  '26':'sud-est','84':'sud-est','04':'sud-est','05':'sud-est','06':'sud-est',
  '83':'sud-est','13':'sud-est','30':'sud-est','34':'sud-est','48':'sud-est',
  '12':'sud-est','81':'sud-est','82':'sud-est','31':'sud-est','09':'sud-est',
  '66':'sud-est','11':'sud-est',
  '64':'sud-ouest','65':'sud-ouest','32':'sud-ouest','40':'sud-ouest','47':'sud-ouest',
  '33':'sud-ouest','24':'sud-ouest','46':'sud-ouest','19':'sud-ouest','23':'sud-ouest',
  '87':'sud-ouest','16':'sud-ouest','17':'sud-ouest','86':'sud-ouest','79':'sud-ouest',
}

function detectZone(zip: string): Zone {
  const dept = (zip || '').replace(/\D/g, '').slice(0, 2).padStart(2, '0')
  return ZONE_MAP[dept] ?? 'nord-ouest'
}

// ─── Orders to log for diagnostic purposes ───────────────────────────────────
const DEBUG_ORDER_NAMES = new Set(['#9990', '#10009', '#9997', '#9917', '#9767', '#9759', '#9740', '#9728', '#9718'])

// ─── Internal / sample order detection ───────────────────────────────────────
// "interne" tag or Bowa/Steero staff → always skip
// "echantillons" tag alone does NOT mean fully internal: Hao's logistics team also
// tags accessory-only orders (vis, colle) with this tag. We let those through and
// rely on item-level filtering to catch pure-sample orders (all items filtered by
// isSample → panel_details empty → skip).
const INTERNAL_TAGS   = /interne/i
const INTERNAL_NAMES  = /m[oō]om|mooom|steero/i

function isInternalOrder(tags: string, customerName: string, email: string): boolean {
  if (INTERNAL_TAGS.test(tags))          return true
  if (INTERNAL_NAMES.test(customerName)) return true
  if (INTERNAL_NAMES.test(email))        return true
  return false
}

// ─── Line-item filters ────────────────────────────────────────────────────────
const isSample = (title: string) => /échantillon|echantillon|sample/i.test(title)
// Shopify gratuity line item ("Tip" / "Pourboire") — not a physical product, must
// never appear in the loading list (e.g. order #10229).
const isTip = (title: string) => /^\s*(tip|pourboire|gratuit[ée]|gratuity)\s*$/i.test(title)
// Items that are not physical goods to load/deliver.
const isNonGoods = (title: string) => isSample(title) || isTip(title)
// Only actual advertising panels count toward the 100-slot tour capacity.
// Colles, accessories and other consumables are in panel_details for the
// loading list but must not inflate the panel_count.
const isPanel    = (title: string) => /panneau/i.test(title)
// Stonepanel ("Stonepanel™ | Feuille de pierre") : livré par CAMION (jamais La
// Poste), MAIS ne prend pas de place dans le camion → ne compte PAS dans les 100
// panneaux de capacité. Compté à part dans les stats.
const isStonepanel = (title: string) => /stonepanel|feuille\s*de\s*pierre/i.test(title)
// Accessoires LONGS/encombrants (profilés ~240 cm) : PAS de panneau, mais ne
// peuvent PAS partir par La Poste → doivent être livrés par le camion (tournée).
// Ex. « Akupanel | Tasseau de finition », « Extpanel | Tasseau d'angle ».
const isBulkyAccessory = (title: string) => /tasseau|profil[ée]?s?\b|baguette|plinthe|corniche|liteau|lambourde|angle/i.test(title)
// Exterior panels: packaged 4/box → ceil(qty/4) slots
const isExtPanel = (title: string) => /extpanel|ext[_\s-]?panel/i.test(title)
// Akupanel 60 (60×60 cm): 2 panels = 1 slot → ceil(qty/2) slots
const isAkupanel60 = (title: string) => /akupanel.{0,10}60/i.test(title)
const panelSlots = (title: string, qty: number) => {
  if (isExtPanel(title))   return Math.ceil(qty / 4)
  if (isAkupanel60(title)) return Math.ceil(qty / 2)
  return qty
}

// ─── Shopify types ─────────────────────────────────────────────────────────────

interface ShopifyFulfillmentLineItem {
  id: string
  quantity: number
}

interface ShopifyFulfillment {
  id:         string
  status:     string
  line_items: ShopifyFulfillmentLineItem[]
}

interface ShopifyLineItem {
  id:               string
  title:            string
  variant_title:    string | null
  quantity:         number
  current_quantity: number  // remaining after refunds + fulfillments
  sku:              string
  variant_id:       number | null
}

interface ShopifyShippingAddress {
  first_name: string
  last_name:  string
  address1:   string
  address2:   string
  city:       string
  zip:        string
  phone:      string | null
  latitude:   number | null
  longitude:  number | null
}

interface ShopifyOrder {
  id:               string
  name:             string
  email:            string
  phone:            string | null
  created_at:       string
  tags:             string
  shipping_address: ShopifyShippingAddress | null
  billing_address:  ShopifyShippingAddress | null
  customer:         { phone?: string | null; default_address?: { phone?: string | null } | null } | null
  line_items:       ShopifyLineItem[]
  fulfillments:     ShopifyFulfillment[]
}

// Le téléphone Shopify peut vivre à 5 endroits ; l'admin affiche souvent celui du
// client alors que shipping_address.phone est vide → le livreur ne l'avait pas.
// On cascade sur toutes les sources pour toujours en trouver un s'il existe.
function pickPhone(order: ShopifyOrder, addr: ShopifyShippingAddress | null): string {
  return (
    addr?.phone?.trim() ||
    order.phone?.trim() ||
    order.billing_address?.phone?.trim() ||
    order.customer?.phone?.trim() ||
    order.customer?.default_address?.phone?.trim() ||
    ''
  )
}

// ─── Shopify fetch (unfulfilled + partial in parallel) ────────────────────────
// Bug 3 fix: include fulfillment_status=partial so preorders with one shipped
// accessory don't disappear from the list.

async function fetchShopifyOrders(shop: string, token: string): Promise<ShopifyOrder[]> {
  const fields =
    'id,name,email,phone,created_at,tags,shipping_address,billing_address,customer,line_items,fulfillments'

  async function paginate(fulfillmentStatus: string): Promise<ShopifyOrder[]> {
    const result: ShopifyOrder[] = []
    let url: string | null =
      `https://${shop}/admin/api/2024-01/orders.json` +
      `?status=open&fulfillment_status=${fulfillmentStatus}&limit=250&fields=${fields}`

    while (url) {
      const fetchRes: Response = await fetch(url, {
        headers: { 'X-Shopify-Access-Token': token },
        cache: 'no-store',
      })
      if (!fetchRes.ok) throw new Error(`Shopify ${fulfillmentStatus} ${fetchRes.status}`)
      const data = await fetchRes.json() as { orders?: ShopifyOrder[] }
      result.push(...(data.orders ?? []))
      const linkHeader: string | null = fetchRes.headers.get('Link')
      url = linkHeader ? linkHeader.match(/<([^>]+)>;\s*rel="next"/)?.[1] ?? null : null
    }
    return result
  }

  const [unfulfilled, partial] = await Promise.all([
    paginate('unfulfilled'),
    paginate('partial'),
  ])

  // Deduplicate (an order can't appear in both, but be safe)
  const seen = new Set<string>()
  return [...unfulfilled, ...partial].filter((o) =>
    seen.has(o.id) ? false : (seen.add(o.id), true)
  )
}

// ─── Remaining quantities ─────────────────────────────────────────────────────
// current_quantity is provided by Shopify and already accounts for both
// partial fulfillments AND refunds. Using it avoids the bug where a refund
// (e.g. 5 → 4 panels) was invisible because refunds only appear in
// refunds[], not fulfillments[].

function remainingLineItems(order: ShopifyOrder): ShopifyLineItem[] {
  return order.line_items
    .map((li) => ({ ...li, quantity: li.current_quantity }))
    .filter((li) => li.quantity > 0)
}

// ─── Variant data batch fetch ─────────────────────────────────────────────────

async function fetchVariantData(
  shop: string, token: string, variantIds: number[]
): Promise<{ stock: Map<number, number>; skus: Map<number, string> }> {
  const stock = new Map<number, number>()
  const skus  = new Map<number, string>()
  if (variantIds.length === 0) return { stock, skus }

  const chunks: number[][] = []
  for (let i = 0; i < variantIds.length; i += 250) chunks.push(variantIds.slice(i, i + 250))

  await Promise.all(chunks.map(async (chunk) => {
    const res = await fetch(
      `https://${shop}/admin/api/2024-01/variants.json?ids=${chunk.join(',')}&fields=id,sku,inventory_quantity`,
      { headers: { 'X-Shopify-Access-Token': token } }
    )
    if (!res.ok) return
    const { variants } = await res.json() as {
      variants?: { id: number; sku: string; inventory_quantity: number }[]
    }
    for (const v of variants ?? []) {
      stock.set(v.id, v.inventory_quantity)
      if (v.sku?.trim()) skus.set(v.id, v.sku.trim())
    }
  }))

  return { stock, skus }
}

// ─── Main handler ─────────────────────────────────────────────────────────────

export async function GET() {
  try {
    const shop  = process.env.SHOPIFY_BOWA_SHOP!
    const token = process.env.SHOPIFY_BOWA_ACCESS_TOKEN!

    // Parallel: Shopify orders + Supabase stop data
    const admin = getAdmin()
    const [allOrdersInit, { data: assignedStops }, { data: failedStops }, { data: deliveredStops }, { data: partialStops }] =
      await Promise.all([
        fetchShopifyOrders(shop, token),

        // Stops "déjà pris en charge" = uniquement dans une tournée ENCORE ACTIVE
        // (brouillon / planifiée / en cours) et non failed/partial.
        // Un arrêt resté 'pending' dans une tournée TERMINÉE (ex. #10346 : cliente
        // absente, jamais marqué livré/échoué) ne compte PAS → il revient à planifier
        // au lieu de disparaître dans les limbes.
        admin.from('delivery_stops')
          .select('order_name, delivery_tours!inner(status)')
          .in('delivery_tours.status', ['draft', 'planned', 'in_progress'])
          .neq('status', 'failed')
          .neq('status', 'partial'),

        // Failed stops → needs replan (panel_details pour juger si le reliquat
        // nécessite le camion : panneau/accessoire long vs simple colle/vis)
        admin.from('delivery_stops')
          .select('order_name, panel_details')
          .eq('status', 'failed'),

        // Bug 2 fix (Supabase side): delivered stops with their panel_details so we
        // can subtract already-delivered quantities from the Shopify order total.
        // Includes stops in cancelled tours — if the driver delivered the goods,
        // the items should not reappear in "à planifier".
        admin.from('delivery_stops')
          .select('order_name, panel_details')
          .eq('status', 'delivered'),

        // Partial stops → l'article a été livré en partie (rupture de stock au chargement).
        // On soustrait la qté RÉELLEMENT livrée (partial_delivered) et on fait
        // réapparaître le reliquat dans « à planifier » (badge ⚠ à replanifier).
        admin.from('delivery_stops')
          .select('order_name, partial_delivered')
          .eq('status', 'partial'),
      ])

    console.log(`[delivery/orders] Shopify: ${allOrdersInit.length} orders fetched`)

    // Build sets for quick lookup
    const assignedOrderNames = new Set(
      (assignedStops ?? []).map((s: { order_name: string }) => s.order_name)
    )
    // Failed + partiellement livrées → à replanifier (badge ⚠)
    const replanOrderNames = new Set([
      ...(failedStops  ?? []).map((s: { order_name: string }) => s.order_name),
      ...(partialStops ?? []).map((s: { order_name: string }) => s.order_name),
    ])

    // Une commande partielle/échouée peut avoir été marquée « fulfilled » côté
    // Shopify (ex. #10547 : tasseau non livré mais commande fulfilled) → elle n'est
    // PAS dans le lot Shopify (qui ne prend que unfulfilled/partial) → son reliquat
    // disparaissait. On récupère explicitement ces commandes (status=any) : le
    // reliquat se recalcule ensuite via current_quantity − quantités livrées (Steero).
    // Un reliquat ne justifie une réapparition (via status=any) QUE s'il contient un
    // panneau ou un accessoire LONG (tasseau…). Un reliquat de simple colle/vis ne
    // doit pas ressortir des mois plus tard (ex. #10264 juin : seule la colle non
    // livrée alors que la commande est expédiée sur Shopify).
    const needsTruck = (title: string) => isPanel(title) || isBulkyAccessory(title) || isStonepanel(title)
    const replanNeedsTruck = new Set<string>()
    for (const s of (failedStops ?? []) as { order_name: string; panel_details?: { title?: string }[] }[]) {
      if ((s.panel_details ?? []).some((p) => needsTruck(p.title ?? ''))) replanNeedsTruck.add(s.order_name)
    }
    for (const s of (partialStops ?? []) as { order_name: string; partial_delivered?: { title?: string; qty_ordered?: number; qty_delivered?: number }[] }[]) {
      const undelivered = (s.partial_delivered ?? []).filter((p) => (p.qty_ordered ?? 0) > (p.qty_delivered ?? 0))
      if (undelivered.some((p) => needsTruck(p.title ?? ''))) replanNeedsTruck.add(s.order_name)
    }

    let allOrders = allOrdersInit
    const fetchedNames = new Set(allOrders.map(o => o.name))
    // Seuls les reliquats « camion » sont re-récupérés s'ils manquent (fulfilled Shopify).
    const missingReplan = [...replanOrderNames].filter(n => !fetchedNames.has(n) && replanNeedsTruck.has(n))
    if (missingReplan.length) {
      const extra = await Promise.all(missingReplan.map(async (name) => {
        const num = String(name).replace(/^#/, '')
        const res = await fetch(
          `https://${shop}/admin/api/2024-01/orders.json?status=any&name=${encodeURIComponent('#' + num)}&fields=id,name,email,phone,created_at,tags,shipping_address,billing_address,customer,line_items,fulfillments,cancelled_at`,
          { headers: { 'X-Shopify-Access-Token': token }, cache: 'no-store' },
        ).catch(() => null)
        if (!res || !res.ok) return null
        const o = (await res.json()).orders?.[0] ?? null
        return o && !o.cancelled_at ? o as ShopifyOrder : null
      }))
      allOrders = allOrders.concat(extra.filter((o): o is ShopifyOrder => !!o))
    }

    // Bug 2 fix: map of order_name → { item_key → delivered_qty }
    // item_key = sku if available, else title
    const deliveredQtyMap = new Map<string, Map<string, number>>()
    const addDelivered = (orderName: string, key: string, qty: number) => {
      if (!key || qty <= 0) return
      const byKey = deliveredQtyMap.get(orderName) ?? new Map<string, number>()
      byKey.set(key, (byKey.get(key) ?? 0) + qty)
      deliveredQtyMap.set(orderName, byKey)
    }
    // Stops entièrement livrés → toute la qté planifiée est livrée
    for (const stop of (deliveredStops ?? [])) {
      const details = (stop.panel_details ?? []) as { sku?: string; title?: string; qty?: number }[]
      for (const item of details) {
        addDelivered(stop.order_name, item.sku?.trim() || item.title?.trim() || '', item.qty ?? 0)
      }
    }
    // Stops partiels → seule la qté réellement livrée (qty_delivered) est soustraite ;
    // le reste (qty_ordered − qty_delivered) réapparaît automatiquement à planifier.
    for (const stop of (partialStops ?? [])) {
      const details = (stop.partial_delivered ?? []) as { sku?: string; title?: string; qty_delivered?: number }[]
      for (const item of details) {
        addDelivered(stop.order_name, item.sku?.trim() || item.title?.trim() || '', item.qty_delivered ?? 0)
      }
    }

    // Reliquat « camion » non livré d'après Steero (source de vérité indépendante de
    // l'état Shopify). Si Shopify a marqué la ligne « traitée » alors qu'un tasseau/
    // panneau n'a pas été livré, son current_quantity tombe à 0 et le reliquat
    // disparaissait du planificateur (ex. #11184 : tasseau non livré, commande fulfilled).
    // On mémorise ici la quantité COMMANDÉE des articles « camion » issus des passages
    // partiels/échoués ; en soustrayant le livré (deliveredQtyMap), on réinjecte le
    // reliquat réel même quand Shopify ne le voit plus.
    const orderedTruckByOrder = new Map<string, Map<string, { qty_ordered: number; title: string; sku: string; variant_title: string }>>()
    const addOrderedTruck = (orderName: string, sku: string, title: string, variant_title: string, qtyOrdered: number) => {
      if (!title || !needsTruck(title) || qtyOrdered <= 0) return
      const key  = sku?.trim() || title
      const byKey = orderedTruckByOrder.get(orderName) ?? new Map<string, { qty_ordered: number; title: string; sku: string; variant_title: string }>()
      const cur  = byKey.get(key)
      // qty_ordered est la quantité de la LIGNE de commande, répétée à chaque passage
      // partiel → on garde le max (pas la somme) ; le livré total est soustrait via
      // deliveredQtyMap (qui, lui, cumule bien les qty_delivered de chaque passage).
      byKey.set(key, { qty_ordered: Math.max(cur?.qty_ordered ?? 0, qtyOrdered), title, sku: sku?.trim() ?? '', variant_title: variant_title ?? '' })
      orderedTruckByOrder.set(orderName, byKey)
    }
    for (const s of (partialStops ?? []) as { order_name: string; partial_delivered?: { sku?: string; title?: string; variant_title?: string; qty_ordered?: number }[] }[]) {
      for (const it of (s.partial_delivered ?? [])) addOrderedTruck(s.order_name, it.sku ?? '', it.title ?? '', it.variant_title ?? '', it.qty_ordered ?? 0)
    }
    for (const s of (failedStops ?? []) as { order_name: string; panel_details?: { sku?: string; title?: string; variant_title?: string; qty?: number }[] }[]) {
      for (const it of (s.panel_details ?? [])) addOrderedTruck(s.order_name, it.sku ?? '', it.title ?? '', it.variant_title ?? '', it.qty ?? 0)
    }

    // First pass: build drafts
    type OrderDraft = {
      order_name:        string
      shopify_order_id:  string
      customer_name:     string
      email:             string
      phone:             string
      created_at:        string | null
      is_preorder:       boolean
      is_b2b:            boolean
      is_leroy:          boolean
      is_accessory_only: boolean  // has accessories but no panels → ship via La Poste
      needs_replan:      boolean
      address1:          string
      address2:          string
      city:              string
      zip:               string
      lat:               number | null
      lng:               number | null
      zone:              Zone
      panel_count:       number
      panel_details:     { sku: string; variant_title: string; title: string; qty: number }[]
      _variantIds:       number[]
    }

    // Bug 3 diagnostic: log the specific debug orders as soon as we see them
    const debugSeen = new Set<string>()

    const drafts: OrderDraft[] = []
    for (const order of allOrders) {
      const isDebug = DEBUG_ORDER_NAMES.has(order.name)
      if (isDebug) debugSeen.add(order.name)

      const addr          = order.shipping_address
      const customer_name = addr
        ? `${addr.first_name ?? ''} ${addr.last_name ?? ''}`.trim()
        : order.email ?? ''

      // Bug 1 fix: skip internal/sample orders
      if (isInternalOrder(order.tags ?? '', customer_name, order.email ?? '')) {
        if (isDebug) console.log(`[delivery/orders] ${order.name} → SKIPPED (internal/sample) tags="${order.tags}"`)
        continue
      }

      if (assignedOrderNames.has(order.name)) {
        if (isDebug) console.log(`[delivery/orders] ${order.name} → SKIPPED (already assigned to active tour)`)
        continue
      }

      const zip  = addr?.zip ?? ''
      const zone = detectZone(zip)

      // Bug 2 fix: start from remaining (unshipped) Shopify line items
      const unfulfilled   = remainingLineItems(order)
      const panelUnfulfilled = unfulfilled.filter((li) => !isNonGoods(li.title))

      // Bug 2 fix (Supabase): subtract quantities already delivered in Steero.
      // Un même SKU peut apparaître sur PLUSIEURS lignes (ex. #10171 : 2 lignes
      // A03#Grey300 de 90 et 4). On répartit la quantité livrée ligne par ligne
      // (budget par clé) au lieu de la retirer intégralement de chaque ligne —
      // sinon livrer 90 supprimerait aussi la ligne des 4.
      const deliveredByKey = deliveredQtyMap.get(order.name)
      const remainingByKey = new Map<string, number>(deliveredByKey ? [...deliveredByKey.entries()] : [])
      const panelLineItems = panelUnfulfilled
        .map((li) => {
          const key    = li.sku?.trim() || li.title
          const budget = remainingByKey.get(key) ?? 0
          const used   = Math.min(budget, li.quantity)
          if (used > 0) remainingByKey.set(key, budget - used)
          return { ...li, quantity: li.quantity - used }
        })
        .filter((li) => li.quantity > 0)

      const panel_details = panelLineItems.map((li) => ({
        sku:           li.sku?.trim() ?? '',
        variant_title: li.variant_title?.trim() ?? '',
        title:         li.title,
        qty:           li.quantity,
        _variant_id:   li.variant_id as number | undefined,
      }))

      // Réinjecte les articles « camion » non livrés (relevé Steero) que le reliquat
      // Shopify ne voit plus (commande marquée fulfilled alors qu'un tasseau/panneau
      // reste à livrer). Net = quantité commandée − quantité réellement livrée.
      const orderedTruck = orderedTruckByOrder.get(order.name)
      if (orderedTruck) {
        for (const [key, info] of orderedTruck) {
          const netUndelivered = info.qty_ordered - (deliveredByKey?.get(key) ?? 0)
          if (netUndelivered <= 0) continue
          const existing = panel_details.find((p) => (p.sku?.trim() || p.title) === key)
          if (existing) {
            if (existing.qty < netUndelivered) existing.qty = netUndelivered
          } else {
            panel_details.push({ sku: info.sku, variant_title: info.variant_title, title: info.title, qty: netUndelivered, _variant_id: undefined })
          }
        }
      }

      // panel_count = only actual panneau items (excludes colles, accessories, etc.)
      // Extpanels are packaged 4/box → count ceil(qty/4) slots instead of qty
      // panel_details keeps ALL non-sample items for the loading list
      const panel_count = panel_details
        .filter((p) => isPanel(p.title))
        .reduce((sum, p) => sum + panelSlots(p.title, p.qty), 0)

      // panel_count = 0 means no delivery panels.
      // If panel_details is also empty (all items were samples), skip entirely.
      // If panel_details has items (accessories: colle, vis, etc.), include as
      // accessory_only → will be shipped via La Poste, not put in a tour.
      if (panel_count === 0 && panel_details.length === 0) {
        if (isDebug) console.log(`[delivery/orders] ${order.name} → SKIPPED (only samples, panel_details empty)`)
        continue
      }

      const tagList = (order.tags ?? '').split(',').map((t) => t.trim())

      // Preorder detection (broader regex)
      const is_preorder = tagList.some((tag) =>
        /pr[eé][_\-\s]?commande|pre[_\-\s]?order|préco|preco/i.test(tag)
      )

      // B2B / Leroy Merlin detection
      const is_b2b   = tagList.some((tag) => /^b2b$/i.test(tag))
      const is_leroy = tagList.some((tag) => /leroy/i.test(tag))

      if (isDebug) {
        console.log(
          `[delivery/orders] ${order.name} → INCLUDED` +
          ` | tags="${order.tags}"` +
          ` | is_preorder=${is_preorder}` +
          ` | is_accessory_only=${panel_count === 0}` +
          ` | panel_count=${panel_count}` +
          ` | panel_details=${panel_details.length} items` +
          ` | needs_replan=${replanOrderNames.has(order.name)}` +
          ` | fulfillments=${order.fulfillments?.length ?? 0}` +
          ` | delivered_qty_map=${deliveredByKey ? JSON.stringify(Object.fromEntries(deliveredByKey)) : 'none'}`
        )
      }

      const _variantIds = order.line_items
        .map((li) => li.variant_id)
        .filter((id): id is number => id != null && id > 0)

      drafts.push({
        order_name:        order.name,
        shopify_order_id:  String(order.id),
        customer_name,
        email:             order.email ?? '',
        phone:             pickPhone(order, addr),
        created_at:        order.created_at ?? null,
        is_preorder,
        is_b2b,
        is_leroy,
        // La Poste = 0 panneau ET aucun accessoire encombrant (tasseau/profilé…).
        // Un tasseau seul (ex. reliquat #10573) doit rester en tournée, pas La Poste.
        is_accessory_only: panel_count === 0 && !panel_details.some((p) => isBulkyAccessory(p.title) || isStonepanel(p.title)),
        needs_replan:      replanOrderNames.has(order.name),
        address1:          addr?.address1 ?? '',
        address2:          addr?.address2 ?? '',
        city:              addr?.city ?? '',
        zip,
        // Shopify-provided geocoding — accurate and preferred over re-geocoding the
        // free-text address (which mismatches rural/generic street names, e.g. #10159
        // "ancienne route nationale" landed in dept 21 instead of 62 via Mapbox).
        lat:               typeof addr?.latitude  === 'number' ? addr.latitude  : null,
        lng:               typeof addr?.longitude === 'number' ? addr.longitude : null,
        zone,
        panel_count,
        panel_details,
        _variantIds,
      })
    }

    // Log any debug orders that weren't found in Shopify at all
    for (const name of DEBUG_ORDER_NAMES) {
      if (!debugSeen.has(name)) {
        console.log(`[delivery/orders] ${name} → NOT FOUND in Shopify response (may be closed/fulfilled/archived)`)
      }
    }

    // Batch-fetch inventory + SKU
    const allVariantIds = [...new Set(drafts.flatMap((d) => d._variantIds))]
    const { stock: stockMap, skus: variantSkuMap } = await fetchVariantData(shop, token, allVariantIds)

    // Final response
    const orders = drafts.map(({ _variantIds, ...order }) => {
      const resolvedDetails = (order.panel_details as (typeof order.panel_details[0] & { _variant_id?: number | null })[])
        .map(({ _variant_id, ...d }) => {
          const sku = d.sku || (_variant_id ? variantSkuMap.get(_variant_id) ?? '' : '')
          return { ...d, sku }
        })

      if (!order.is_preorder) {
        return { ...order, panel_details: resolvedDetails, preorder_ready: false }
      }

      const preorderVariantIds = _variantIds.filter((id) => id > 0)
      const ready = preorderVariantIds.length === 0
        ? false
        : preorderVariantIds.every((id) => {
            const qty = stockMap.get(id)
            return qty === undefined || qty > 0
          })

      return { ...order, panel_details: resolvedDetails, preorder_ready: ready }
    })

    // Commandes masquées manuellement (ex. déjà traitées hors Steero mais encore
    // « open » côté Shopify) — on les retire de « à planifier ».
    let visibleOrders = orders
    try {
      const norm = (n: string) => String(n ?? '').replace(/^#/, '').trim()
      const { data: hidden } = await admin.from('delivery_hidden_orders').select('order_name').eq('brand', 'bowa')
      const hiddenSet = new Set((hidden ?? []).map((h) => norm(h.order_name as string)))
      if (hiddenSet.size > 0) visibleOrders = orders.filter((o) => !hiddenSet.has(norm(o.order_name)))
    } catch { /* table absente → on n'exclut rien */ }

    console.log(`[delivery/orders] Returning ${visibleOrders.length} orders (${visibleOrders.filter(o => o.is_preorder).length} preorders)`)
    return NextResponse.json({ orders: visibleOrders })

  } catch (err) {
    console.error('[delivery/orders]', err)
    return NextResponse.json({ orders: [], error: String(err) }, { status: 500 })
  }
}
