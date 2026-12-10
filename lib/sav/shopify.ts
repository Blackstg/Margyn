// ─── Shopify client — SAV multi-marque (Mōom, Bowa, Krom) ────────────────────
// Identifiants : tenant_integrations (base) sinon SHOPIFY_<MARQUE>_SHOP /
// SHOPIFY_<MARQUE>_ACCESS_TOKEN (via shopifyCreds, partagé avec le reste de Steero).
import type { SavBrand } from './zendesk'
import { shopifyCreds } from '@/lib/tenant/integrations'

export type ShopBrand = SavBrand | 'krom'

async function shopCreds(brand: ShopBrand): Promise<{ shop: string | undefined; token: string | undefined }> {
  const { shop, token } = await shopifyCreds(brand)
  return { shop, token }
}

function baseUrl(shop: string | undefined) {
  return `https://${shop}/admin/api/2024-01`
}

function authHeadersFor(token: string | undefined): Record<string, string> {
  return {
    'X-Shopify-Access-Token': token!,
    'Content-Type': 'application/json',
  }
}

export interface OrderProduct {
  name:     string
  quantity: number
  price:    string
}

export interface OrderFulfillment {
  carrier:            string | null
  tracking_number:    string | null
  tracking_url:       string | null
  estimated_delivery: string | null
  created_at:         string | null
}

export interface OrderSummary {
  order_number: string
  created_at:   string
  status_fr:    string
  total:        string | null
}

export interface MoomOrder {
  order_number:       string
  status_fr:          string
  financial_status_fr: string
  // 1er fulfillment (champs historiques, gardés pour l'UI) — voir `fulfillments` pour tous
  carrier:            string | null
  tracking_number:    string | null
  tracking_url:       string | null
  estimated_delivery: string | null
  products:           OrderProduct[]
  created_at:         string
  fulfillments?:      OrderFulfillment[]
  // Comment la commande a été trouvée : n° cité par le client, ou e-mail
  matched_by?:        'numero_cite' | 'email'
  // Autres commandes récentes du même e-mail (hors celle-ci)
  other_orders?:      OrderSummary[]
}

const FULFILLMENT_STATUS_FR: Record<string, string> = {
  fulfilled:   'Expédiée',
  partial:     'Partiellement expédiée',
  unfulfilled: 'En préparation',
  restocked:   'Remboursée / restockée',
}

const FINANCIAL_STATUS_FR: Record<string, string> = {
  paid:             'Payée',
  pending:          'En attente de paiement',
  refunded:         'Remboursée',
  partially_refunded: 'Partiellement remboursée',
  voided:           'Annulée',
  authorized:       'Autorisée',
}

// ─── Catalog search ───────────────────────────────────────────────────────────
// Searches Shopify products by title fragment. Returns up to 5 matches with
// their variants and prices — used to price-check modification requests.

export interface CatalogProduct {
  title:    string
  variants: Array<{ title: string; price: string }>
}

export async function searchCatalog(query: string, brand: ShopBrand = 'moom'): Promise<CatalogProduct[]> {
  if (!query.trim()) return []
  const { shop, token } = await shopCreds(brand)
  // Shopify title search does partial matching — send the first 100 chars
  const url = `${baseUrl(shop)}/products.json?title=${encodeURIComponent(query.slice(0, 100))}&limit=5&fields=id,title,variants`
  try {
    const res = await fetch(url, { headers: authHeadersFor(token), cache: 'no-store' })
    if (!res.ok) {
      console.warn(`[Shopify/SAV] searchCatalog "${query}" — ${res.status}`)
      return []
    }
    const data = await res.json() as {
      products: Array<{ title: string; variants: Array<{ title: string; price: string }> }>
    }
    return (data.products ?? []).map(p => ({
      title:    p.title,
      variants: (p.variants ?? []).map(v => ({ title: v.title, price: v.price })),
    }))
  } catch (err) {
    console.warn('[Shopify/SAV] searchCatalog error:', err)
    return []
  }
}

// ─── Name matching helpers ────────────────────────────────────────────────────

/** Normalise un nom : minuscules, sans accents, sans ponctuation */
function normalizeName(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // retire les diacritiques
    .replace(/[^a-z0-9\s]/g, '')
    .trim()
}

/**
 * Vérifie qu'au moins un mot du nom du client Shopify se retrouve
 * dans le texte du message (ou vice-versa). Tolérance sur accents/casse.
 */
function nameApproximatelyMatches(shopifyCustomer: ShopifyCustomer | undefined, messageText: string): boolean {
  if (!shopifyCustomer) return true // pas de client connu → on accepte
  const fullName = `${shopifyCustomer.first_name ?? ''} ${shopifyCustomer.last_name ?? ''}`.trim()
  if (!fullName) return true

  const normalizedMsg  = normalizeName(messageText)
  const normalizedName = normalizeName(fullName)

  // Un seul mot du nom suffit (prénom OU nom de famille)
  const words = normalizedName.split(/\s+/).filter(w => w.length >= 3)
  return words.some(word => normalizedMsg.includes(word))
}

/** Extrait le premier numéro de commande mentionné dans un texte (#28491, 28491…) */
function extractOrderNumber(text: string): string | null {
  return extractOrderNumbers(text)[0] ?? null
}

/**
 * Numéros de commande candidats cités dans les textes, dans l'ordre (le 1er texte
 * est prioritaire : dernier message du client, puis sujet). 4 à 6 chiffres,
 * précédés ou non de « # ». Les nombres collés à d'autres chiffres, les montants
 * (12,50) et les n° de ticket Zendesk précédés de « demande précédente » sont ignorés.
 */
export function extractOrderNumbers(...texts: (string | null | undefined)[]): string[] {
  const out: string[] = []
  for (const t of texts) {
    if (!t) continue
    const clean = t.replace(/demande pr[ée]c[ée]dente\s*#\d+/gi, '').replace(/previous request\s*#\d+/gi, '')
    for (const m of clean.matchAll(/(?<![\d.,])#?(\d{4,6})(?![\d.,]\d)/g)) {
      if (!out.includes(m[1])) out.push(m[1])
    }
  }
  return out
}

// ─── Order search ─────────────────────────────────────────────────────────────

const ORDER_FIELDS = 'order_number,fulfillment_status,financial_status,fulfillments,line_items,created_at,customer,email,total_price'

async function fetchOrders(brand: ShopBrand, query: string): Promise<ShopifyOrder[]> {
  const { shop, token } = await shopCreds(brand)
  if (!shop || !token) return []
  const res = await fetch(`${baseUrl(shop)}/orders.json?${query}&status=any&fields=${ORDER_FIELDS}`, { headers: authHeadersFor(token), cache: 'no-store' })
  if (!res.ok) throw new Error(`[Shopify/SAV] orders ${res.status}: ${await res.text()}`)
  const data = await res.json() as { orders?: ShopifyOrder[] }
  return data.orders ?? []
}

/**
 * Commande à fournir au modèle, dans cet ordre :
 *  1) numéro cité dans le DERNIER message ou le sujet (contrôle : même e-mail que
 *     le demandeur, ou nom du client retrouvé dans le fil) ;
 *  2) sinon la commande la plus récente parmi les 5 dernières de l'e-mail.
 * Tous les fulfillments sont renvoyés, et les autres commandes de l'e-mail en résumé.
 */
export async function getOrderContext(
  email: string,
  texts: { lastMessage?: string | null; subject?: string | null; thread?: string | null },
  brand: ShopBrand = 'moom',
): Promise<MoomOrder | null> {
  const byEmail = email ? await fetchOrders(brand, `email=${encodeURIComponent(email)}&limit=5`).catch(() => [] as ShopifyOrder[]) : []
  const nameText = [texts.lastMessage, texts.subject, texts.thread].filter(Boolean).join('\n')

  let chosen: ShopifyOrder | null = null
  let matched: MoomOrder['matched_by'] = 'email'
  for (const num of extractOrderNumbers(texts.lastMessage, texts.subject).slice(0, 3)) {
    // Déjà parmi les commandes de l'e-mail ? (pas d'appel supplémentaire)
    const own = byEmail.find(o => String(o.order_number) === num)
    if (own) { chosen = own; matched = 'numero_cite'; break }
    const [o] = await fetchOrders(brand, `name=${encodeURIComponent(`#${num}`)}&limit=1`).catch(() => [] as ShopifyOrder[])
    if (!o) continue
    const sameEmail = !!email && !!o.email && o.email.toLowerCase() === email.toLowerCase()
    if (sameEmail || nameApproximatelyMatches(o.customer, nameText)) { chosen = o; matched = 'numero_cite'; break }
    console.warn(`[Shopify/SAV] Commande #${num} citée mais ni l'e-mail ni le nom ne correspondent — ignorée`)
  }
  if (!chosen) chosen = byEmail[0] ?? null
  if (!chosen) return null

  const formatted = formatOrder(chosen)
  formatted.matched_by = matched
  const others = byEmail.filter(o => o.order_number !== chosen!.order_number)
  if (others.length) {
    formatted.other_orders = others.map(o => ({
      order_number: `#${o.order_number}`,
      created_at:   o.created_at,
      status_fr:    FULFILLMENT_STATUS_FR[o.fulfillment_status ?? 'unfulfilled'] ?? o.fulfillment_status ?? 'Inconnue',
      total:        o.total_price ?? null,
    }))
  }
  return formatted
}

// Ancienne recherche (e-mail d'abord, 1 seule commande) — gardée pour la route
// de test admin. Le SAV utilise getOrderContext.
export async function getMostRecentOrder(
  email: string,
  messageBody?: string,
  brand: ShopBrand = 'moom',
): Promise<MoomOrder | null> {
  const { shop, token } = await shopCreds(brand)
  // ── Tentative 1 : recherche par email ──────────────────────────────────────
  const url1 = `${baseUrl(shop)}/orders.json?email=${encodeURIComponent(email)}&status=any&limit=1&fields=${ORDER_FIELDS}`
  const res1 = await fetch(url1, { headers: authHeadersFor(token), cache: 'no-store' })
  if (!res1.ok) throw new Error(`[Shopify/SAV] getMostRecentOrder ${res1.status}: ${await res1.text()}`)

  const data1 = await res1.json() as { orders: ShopifyOrder[] }
  if (data1.orders && data1.orders.length > 0) {
    return formatOrder(data1.orders[0])
  }

  // ── Tentative 2 : recherche par numéro de commande (si mentionné) ──────────
  if (!messageBody) return null

  const orderNum = extractOrderNumber(messageBody)
  if (!orderNum) {
    console.log('[Shopify/SAV] Aucun numéro de commande détecté dans le message')
    return null
  }

  console.log(`[Shopify/SAV] Email introuvable — tentative par numéro de commande #${orderNum}`)

  const url2 = `${baseUrl(shop)}/orders.json?name=${encodeURIComponent(`#${orderNum}`)}&status=any&limit=1&fields=${ORDER_FIELDS}`
  const res2 = await fetch(url2, { headers: authHeadersFor(token), cache: 'no-store' })
  if (!res2.ok) {
    console.warn(`[Shopify/SAV] Recherche par numéro — ${res2.status}`)
    return null
  }

  const data2 = await res2.json() as { orders: ShopifyOrder[] }
  if (!data2.orders || data2.orders.length === 0) {
    console.log(`[Shopify/SAV] Commande #${orderNum} introuvable`)
    return null
  }

  const order = data2.orders[0]

  // Vérification approximative du nom client
  if (!nameApproximatelyMatches(order.customer, messageBody)) {
    console.warn(
      `[Shopify/SAV] Commande #${orderNum} trouvée mais nom client ne correspond pas` +
      ` (${order.customer?.first_name} ${order.customer?.last_name})`
    )
    return null
  }

  console.log(
    `[Shopify/SAV] Commande #${orderNum} trouvée via numéro` +
    ` (${order.customer?.first_name} ${order.customer?.last_name})`
  )
  return formatOrder(order)
}

// Récupère une commande par son NUMÉRO (ex. 10530), sans vérification de nom —
// utilisé par la recherche SAV pour retrouver la commande même sans ticket.
export async function getOrderByNumber(orderNum: string, brand: ShopBrand = 'moom'): Promise<MoomOrder | null> {
  const n = orderNum.replace(/^#/, '').trim()
  if (!/^\d+$/.test(n)) return null
  const { shop, token } = await shopCreds(brand)
  const url = `${baseUrl(shop)}/orders.json?name=${encodeURIComponent(`#${n}`)}&status=any&limit=1&fields=${ORDER_FIELDS}`
  const res = await fetch(url, { headers: authHeadersFor(token), cache: 'no-store' }).catch(() => null)
  if (!res || !res.ok) return null
  const data = await res.json() as { orders?: ShopifyOrder[] }
  return data.orders && data.orders.length > 0 ? formatOrder(data.orders[0]) : null
}

// ─── Internal types ───────────────────────────────────────────────────────────

interface ShopifyFulfillment {
  tracking_company: string | null
  tracking_number:  string | null
  tracking_url:     string | null
  estimated_delivery_at: string | null
  created_at?:      string | null
}

interface ShopifyLineItem {
  title:    string
  quantity: number
  price:    string
}

interface ShopifyCustomer {
  first_name: string | null
  last_name:  string | null
  email:      string | null
}

interface ShopifyOrder {
  order_number:       number
  fulfillment_status: string | null
  financial_status:   string
  fulfillments:       ShopifyFulfillment[]
  line_items:         ShopifyLineItem[]
  created_at:         string
  customer?:          ShopifyCustomer
  email?:             string | null
  total_price?:       string | null
}

const fmtDay = (iso: string | null | undefined) => iso
  ? new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })
  : null

function formatOrder(o: ShopifyOrder): MoomOrder {
  const fulfillment = o.fulfillments?.[0] ?? null

  return {
    order_number:        `#${o.order_number}`,
    status_fr:           FULFILLMENT_STATUS_FR[o.fulfillment_status ?? 'unfulfilled'] ?? o.fulfillment_status ?? 'Inconnue',
    financial_status_fr: FINANCIAL_STATUS_FR[o.financial_status] ?? o.financial_status,
    carrier:             fulfillment?.tracking_company ?? null,
    tracking_number:     fulfillment?.tracking_number ?? null,
    tracking_url:        fulfillment?.tracking_url ?? null,
    estimated_delivery:  fulfillment?.estimated_delivery_at
      ? new Date(fulfillment.estimated_delivery_at).toLocaleDateString('fr-FR', {
          day: 'numeric', month: 'long', year: 'numeric',
        })
      : null,
    products: o.line_items.map((li) => ({
      name:     li.title,
      quantity: li.quantity,
      price:    li.price,
    })),
    created_at: o.created_at,
    fulfillments: (o.fulfillments ?? []).map(f => ({
      carrier:            f.tracking_company ?? null,
      tracking_number:    f.tracking_number ?? null,
      tracking_url:       f.tracking_url ?? null,
      estimated_delivery: fmtDay(f.estimated_delivery_at),
      created_at:         f.created_at ?? null,
    })),
  }
}
