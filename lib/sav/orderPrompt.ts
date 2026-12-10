// Bloc « commande » injecté dans le prompt de génération (Mōom, Bowa, Krom).
// Pur (pas d'appel réseau) → testable.
import type { MoomOrder } from './shopify'
import { localCarrier } from '@/lib/tracking/display'

// Jamais YunExpress (ni son lien) dans ce qui est montré au modèle : transporteur local seulement.
const carrierName = (c: string | null | undefined) => localCarrier(c ?? null)
const safeUrl = (u: string | null | undefined) => (u && !/yunexpress|yuntrack/i.test(u) ? u : null)

const fmtDay = (iso: string | null | undefined) => iso
  ? new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })
  : null

export function orderPromptBlock(order: MoomOrder | null | undefined, extraLines: string[] = []): string {
  if (!order) return 'Aucune commande trouvée pour ce client (ni par numéro cité, ni par e-mail).'

  const how = order.matched_by === 'numero_cite'
    ? 'commande citée par le client'
    : 'commande la plus récente de son e-mail'
  const lines = [
    `Commande du client (${how}) :`,
    `- Numéro : ${order.order_number}`,
    `- Date de commande : ${fmtDay(order.created_at) ?? 'Non renseignée'}`,
    `- Statut livraison (Shopify) : ${order.status_fr}`,
    `- Statut paiement : ${order.financial_status_fr}`,
    `- Produits : ${order.products.map(p => `${p.quantity}× ${p.name} (${p.price}€)`).join(', ') || 'Non renseignés'}`,
  ]

  const fs = order.fulfillments ?? (order.tracking_number || order.carrier
    ? [{ carrier: order.carrier, tracking_number: order.tracking_number, tracking_url: order.tracking_url, estimated_delivery: order.estimated_delivery, created_at: null }]
    : [])
  if (fs.length === 0) {
    lines.push('- Expédition : aucun envoi enregistré pour l\'instant')
  } else {
    fs.forEach((f, i) => {
      const label = fs.length > 1 ? `- Envoi ${i + 1}/${fs.length}` : '- Envoi'
      const url = safeUrl(f.tracking_url)
      lines.push(`${label} : transporteur ${carrierName(f.carrier) ?? 'non renseigné'}, n° de suivi ${f.tracking_number ?? 'non disponible'}`
        + (url ? `, URL ${url}` : '')
        + (f.created_at ? `, expédié le ${fmtDay(f.created_at)}` : '')
        + (f.estimated_delivery ? `, livraison estimée ${f.estimated_delivery}` : ''))
    })
  }

  lines.push(...extraLines)

  if (order.other_orders?.length) {
    lines.push('Autres commandes récentes du même e-mail :')
    for (const o of order.other_orders) {
      lines.push(`- ${o.order_number} du ${fmtDay(o.created_at)} (${o.status_fr}${o.total ? `, ${o.total} €` : ''})`)
    }
  }
  return lines.join('\n')
}
