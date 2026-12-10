// Suivi RÉEL d'une commande pour le prompt SAV (au lieu du seul statut Shopify
// « Expédiée ») :
//  • Mōom / Krom : table carrier_tracking (cache 17Track/GOFO qui alimente la page
//    /tracking/{brand}) — étape, dernier événement, livraison estimée, transporteur.
//  • Bowa : tournée du module Delivery (delivery_stops + delivery_tours).
// Règle permanente : ne jamais révéler l'origine Chine ni YunExpress au client
// (prettyPlace / localCarrier).
import { createAdminClient } from '@/lib/supabase'
import { localCarrier, prettyPlace, isChinaLoc, frLabel } from '@/lib/tracking/display'

interface TrackRow {
  tracking_number: string
  order_name:      string | null
  carrier:         string | null
  status:          string | null
  step:            number | null
  delivered:       boolean | null
  eta_from:        string | null
  eta_to:          string | null
  events:          { date?: string | null; label?: string | null; location?: string | null; code?: string | null }[] | null
  updated_at:      string | null
}

const STATUS_FR: Record<string, string> = {
  InfoReceived: 'Étiquette créée, colis pas encore pris en charge',
  InTransit:    'En cours d\'acheminement',
  Delivered:    'Livré',
  Exception:    'Incident transporteur (à vérifier)',
  Expired:      'Suivi expiré (plus de mise à jour)',
  NotFound:     'Suivi pas encore disponible chez le transporteur',
}

const fmt = (iso: string | null | undefined) => {
  if (!iso) return null
  const d = new Date(iso)
  return isNaN(d.getTime()) ? null : d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })
}

/** Lignes de suivi transporteur (pur, testable). */
export function trackingLines(rows: TrackRow[]): string[] {
  const out: string[] = []
  for (const r of rows) {
    const carrier = localCarrier(r.carrier)
    const status  = r.delivered ? 'Livré' : (STATUS_FR[r.status ?? ''] ?? 'Statut inconnu')
    // Dernier événement visible (le plus récent d'abord), jamais localisé en Chine.
    const ev = (r.events ?? []).find(e => e?.label && !isChinaLoc(e.location ?? null) && !/chin|shenzhen|guangzhou|hong kong/i.test(e.label ?? ''))
    const evPlace = ev ? prettyPlace(ev.location ?? null) : null
    const eta = r.eta_from || r.eta_to ? [fmt(r.eta_from), fmt(r.eta_to)].filter(Boolean).join(' – ') : null
    out.push(
      `- Suivi Steero du colis ${r.tracking_number} : ${status}`
      + (carrier ? `, transporteur ${carrier}` : '')
      + (ev ? `, dernière étape « ${frLabel(ev.label ?? '')} »${ev.date ? ` le ${fmt(ev.date)}` : ''}${evPlace ? ` (${evPlace})` : ''}` : '')
      + (eta ? `, livraison estimée ${eta}` : '')
      + (r.updated_at ? ` [suivi actualisé le ${fmt(r.updated_at)}]` : ''),
    )
  }
  return out
}

export async function getTrackingLines(brand: string, orderNumber: string, trackingNumbers: string[] = []): Promise<string[]> {
  if (brand !== 'moom' && brand !== 'krom') return []
  try {
    const sb = createAdminClient()
    const cols = 'tracking_number, order_name, carrier, status, step, delivered, eta_from, eta_to, events, updated_at'
    const { data: byOrder } = await sb.from('carrier_tracking').select(cols).eq('brand', brand).eq('order_name', orderNumber)
    const rows = (byOrder ?? []) as TrackRow[]
    const missing = trackingNumbers.filter(n => n && !rows.some(r => r.tracking_number === n))
    if (missing.length) {
      const { data: byNum } = await sb.from('carrier_tracking').select(cols).in('tracking_number', missing)
      rows.push(...((byNum ?? []) as TrackRow[]))
    }
    if (!rows.length) return ['- Suivi Steero : aucun suivi transporteur enregistré pour cette commande']
    return trackingLines(rows)
  } catch (e) {
    console.warn('[SAV] getTrackingLines échoué:', e)
    return []
  }
}

// ─── Bowa : tournée de livraison ─────────────────────────────────────────────

interface StopRow {
  status:         string | null
  passage_date:   string | null
  delivered_at:   string | null
  created_at:     string | null
  tour: { name: string | null; planned_date: string | null; status: string | null } | null
}

const STOP_FR: Record<string, string> = {
  pending:   'à livrer',
  delivered: 'livrée',
  partial:   'livrée partiellement (reste à livrer)',
  failed:    'échec de livraison, à replanifier',
}
const TOUR_FR: Record<string, string> = {
  planned:     'planifiée',
  in_progress: 'en cours',
  completed:   'terminée',
}

/** Lignes « tournée » Bowa (pur, testable). La plus récente d'abord. */
export function deliveryLines(stops: StopRow[]): string[] {
  if (!stops.length) return ['- Planning Delivery : commande dans aucune tournée (pas encore planifiée)']
  const sorted = [...stops].sort((a, b) => (b.tour?.planned_date ?? b.created_at ?? '').localeCompare(a.tour?.planned_date ?? a.created_at ?? ''))
  return sorted.slice(0, 3).map((s, i) =>
    `- ${i === 0 ? 'Planning Delivery' : 'Passage précédent'} : tournée « ${s.tour?.name?.trim() ?? '?'} »`
    + (s.tour?.planned_date ? ` prévue le ${fmt(s.tour.planned_date)}` : '')
    + (s.tour?.status ? ` (tournée ${TOUR_FR[s.tour.status] ?? s.tour.status})` : '')
    + `, commande ${STOP_FR[s.status ?? ''] ?? s.status ?? '?'}`
    + (s.delivered_at ? `, livrée le ${fmt(s.delivered_at)}` : s.passage_date ? `, passage le ${fmt(s.passage_date)}` : ''),
  )
}

export async function getDeliveryLines(orderNumber: string): Promise<string[]> {
  try {
    const sb = createAdminClient()
    const { data } = await sb.from('delivery_stops')
      .select('status, passage_date, delivered_at, created_at, tour:delivery_tours(name, planned_date, status)')
      .eq('order_name', orderNumber)
    return deliveryLines((data ?? []) as unknown as StopRow[])
  } catch (e) {
    console.warn('[SAV] getDeliveryLines échoué:', e)
    return []
  }
}

/** Lignes de suivi à ajouter au bloc commande, selon la marque. */
export async function shipmentLines(brand: string, orderNumber: string, trackingNumbers: string[]): Promise<string[]> {
  if (brand === 'bowa') return getDeliveryLines(orderNumber)
  return getTrackingLines(brand, orderNumber, trackingNumbers)
}
