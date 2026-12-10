// Coût de livraison d'une période de VENTES (Moom, Krom) : réel facturé par n° de commande,
// prévision selon le contenu du colis pour les commandes pas encore facturées.
//   GET ?brand=moom&from=YYYY-MM-01&to=YYYY-MM-DD[&byMonth=1]
//   → { fulfillment: €, matched, orders, estimated, port, note, months? }
//   months (byMonth=1) : { 'YYYY-MM': { fulfillment, orders, matched } } — mois de VENTE.
// Calcul partagé avec la page Marges : lib/shippingCost.ts.
import { NextRequest, NextResponse } from 'next/server'
import { orderShippingCosts, costNote } from '@/lib/shippingCost'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function GET(req: NextRequest) {
  const brand = req.nextUrl.searchParams.get('brand') ?? ''
  const from  = req.nextUrl.searchParams.get('from') ?? ''
  const to    = req.nextUrl.searchParams.get('to')   ?? ''
  const byMonth = req.nextUrl.searchParams.get('byMonth') === '1'
  const c = from && to ? await orderShippingCosts(brand, from, to) : null
  const orders = c?.byOrder.size ?? 0
  if (!c || orders === 0) return NextResponse.json({ fulfillment: -1, matched: 0, orders: 0 })

  let total = 0, port = 0
  const months: Record<string, { fulfillment: number; orders: number; matched: number }> = {}
  for (const o of c.byOrder.values()) {
    total += o.cost; port += o.port
    if (byMonth) {
      const m = months[o.month] ?? (months[o.month] = { fulfillment: 0, orders: 0, matched: 0 })
      m.fulfillment += o.cost; m.orders++
      if (o.source === 'réel') m.matched++
    }
  }
  for (const m of Object.values(months)) m.fulfillment = Math.round(m.fulfillment)
  return NextResponse.json({
    fulfillment: Math.round(total), matched: c.counts.réel, orders, estimated: orders - c.counts.réel,
    port: Math.round(port), note: costNote(c), ...(byMonth ? { months } : {}),
  })
}
