// Récupération groupée des commandes Shopify d'un mois (poids / articles / pays / port client).
// Partagé par l'audit de contestation et l'audit « coût attendu » stocké (Lot 3).
// `needed` = noms de commandes facturées → on arrête la pagination dès qu'elles sont
// toutes trouvées (évite de parcourir tout le mois Shopify sur les gros volumes).

export type ShopOrder = { name: string; weight_g: number; items: number; cc: string; cust_ship_eur: number }

export async function fetchMonthShopify(
  month: string, shop: string, token: string, needed?: Set<string>,
): Promise<Record<string, ShopOrder>> {
  const [y, m] = month.split('-')
  const from = `${y}-${m.padStart(2, '0')}-01T00:00:00Z`
  const to = new Date(parseInt(y), parseInt(m), 1).toISOString().slice(0, 10) + 'T00:00:00Z'
  const fields = 'name,total_weight,line_items,shipping_address,shipping_lines'

  const out: Record<string, ShopOrder> = {}
  let pageInfo: string | null = null
  let first = true
  do {
    const url = first
      ? `https://${shop}/admin/api/2024-01/orders.json?${new URLSearchParams({ status: 'any', created_at_min: from, created_at_max: to, limit: '250', fields })}`
      : `https://${shop}/admin/api/2024-01/orders.json?limit=250&fields=${fields}&page_info=${pageInfo}`
    first = false
    let res: Response
    try {
      res = await fetch(url, { headers: { 'X-Shopify-Access-Token': token }, signal: AbortSignal.timeout(25000) })
    } catch { break }
    if (!res.ok) break
    const { orders } = (await res.json()) as {
      orders: Array<{
        name: string; total_weight?: number
        line_items?: Array<{ quantity?: number }>
        shipping_address?: { country_code?: string } | null
        shipping_lines?: Array<{ price?: string }>
      }>
    }
    for (const o of orders ?? []) {
      out[o.name] = {
        name: o.name,
        weight_g: o.total_weight ?? 0,
        items: (o.line_items ?? []).reduce((s, li) => s + (li.quantity ?? 1), 0),
        cc: o.shipping_address?.country_code ?? '',
        cust_ship_eur: (o.shipping_lines ?? []).reduce((s, x) => s + parseFloat(x.price ?? '0'), 0),
      }
    }
    if (needed && needed.size && [...needed].every(n => out[n])) break
    const link = res.headers.get('Link') ?? ''
    const next = link.match(/<[^>]+[?&]page_info=([^&>]+)[^>]*>;\s*rel="next"/)
    pageInfo = next ? next[1] : null
  } while (pageInfo)
  return out
}
