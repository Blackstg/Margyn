// Calcul PUR du statut de chaque demande « Retour en stock », à partir des événements
// Klaviyo (inscription, e-mails du flow, commandes attribuées). Testé (status.test.ts).
//
// Point clé vérifié sur les vraies données : les événements « Received/Opened/Clicked
// Email » du flow ne portent PAS la variante. On rattache donc un e-mail à une demande
// PAR PROFIL + ORDRE CHRONOLOGIQUE. Quand c'est ambigu (même profil, plusieurs demandes
// encore en attente au moment de l'envoi), on ne devine pas → statut « À vérifier ».
// Les commandes, elles, portent la variante (line_items) → on peut rattacher « A commandé »
// à la bonne demande même en cas d'ambiguïté e-mail.

export type BisStatus = 'en_attente' | 'prevenu' | 'ouvert' | 'clique' | 'commande' | 'a_verifier'

export const STATUS_LABEL: Record<BisStatus, string> = {
  en_attente: 'En attente',
  prevenu: 'Prévenu',
  ouvert: 'Ouvert',
  clique: 'Cliqué',
  commande: 'A commandé',
  a_verifier: 'À vérifier',
}

export type Req = {
  event_id: string
  profile_id: string
  variant_id: string | null
  requested_at: string          // ISO
}
export type EmailEv = {
  profile_id: string
  kind: 'received' | 'opened' | 'clicked'
  occurred_at: string           // ISO
}
export type OrderEv = {
  profile_id: string
  occurred_at: string           // ISO
  value: number
  variants: string[]            // variant_id présents dans la commande
  name?: string | null          // n° de commande (ex. #34669)
}

export type ReqStatus = {
  event_id: string
  status: BisStatus
  emailed_at: string | null
  opened_at: string | null
  clicked_at: string | null
  ordered_at: string | null
  order_value: number | null
  order_name: string | null
  ambiguous: boolean
}

const t = (iso: string) => new Date(iso).getTime()

// Calcule le statut de toutes les demandes. `emails`/`orders` = déjà filtrés au flow.
export function computeStatuses(requests: Req[], emails: EmailEv[], orders: OrderEv[]): Map<string, ReqStatus> {
  const out = new Map<string, ReqStatus>()
  for (const r of requests) {
    out.set(r.event_id, { event_id: r.event_id, status: 'en_attente', emailed_at: null, opened_at: null, clicked_at: null, ordered_at: null, order_value: null, order_name: null, ambiguous: false })
  }

  // Regroupe par profil.
  const byProfile = new Map<string, Req[]>()
  for (const r of requests) { const a = byProfile.get(r.profile_id) ?? []; a.push(r); byProfile.set(r.profile_id, a) }
  const emailsByProfile = new Map<string, EmailEv[]>()
  for (const e of emails) { const a = emailsByProfile.get(e.profile_id) ?? []; a.push(e); emailsByProfile.set(e.profile_id, a) }
  const ordersByProfile = new Map<string, OrderEv[]>()
  for (const o of orders) { const a = ordersByProfile.get(o.profile_id) ?? []; a.push(o); ordersByProfile.set(o.profile_id, a) }

  for (const [profile, reqsRaw] of byProfile) {
    const reqs = [...reqsRaw].sort((a, b) => t(a.requested_at) - t(b.requested_at))
    const st = (r: Req) => out.get(r.event_id)!
    const received = (emailsByProfile.get(profile) ?? []).filter(e => e.kind === 'received').sort((a, b) => t(a.occurred_at) - t(b.occurred_at))
    const opened = (emailsByProfile.get(profile) ?? []).filter(e => e.kind === 'opened').sort((a, b) => t(a.occurred_at) - t(b.occurred_at))
    const clicked = (emailsByProfile.get(profile) ?? []).filter(e => e.kind === 'clicked').sort((a, b) => t(a.occurred_at) - t(b.occurred_at))

    // 1) Rattacher chaque « Received » à une demande par ordre chrono.
    for (const e of received) {
      const pending = reqs.filter(r => st(r).emailed_at == null && st(r).status !== 'a_verifier' && t(r.requested_at) <= t(e.occurred_at))
      if (pending.length === 0) continue                       // e-mail sans demande en attente → ignoré
      if (pending.length === 1) {
        const s = st(pending[0]); s.status = 'prevenu'; s.emailed_at = e.occurred_at
      } else {
        // Ambigu : plusieurs demandes en attente au moment de l'envoi → on ne devine pas.
        for (const r of pending) { const s = st(r); s.status = 'a_verifier'; s.ambiguous = true; if (s.emailed_at == null) s.emailed_at = e.occurred_at }
      }
    }

    // 2) Ouvertures / clics : seulement si le profil a UNE seule demande prévenue (sinon ambigu → on ne devine pas).
    const cleanlyNotified = reqs.filter(r => st(r).emailed_at != null && !st(r).ambiguous)
    const applyEngagement = (evs: EmailEv[], field: 'opened_at' | 'clicked_at', status: BisStatus) => {
      if (cleanlyNotified.length !== 1) return
      const r = cleanlyNotified[0]; const s = st(r)
      const ev = evs.find(e => t(e.occurred_at) >= t(s.emailed_at!))
      if (!ev) return
      s[field] = ev.occurred_at
      // ordre de gravité : clique > ouvert > prevenu
      if (status === 'ouvert' && (s.status === 'prevenu')) s.status = 'ouvert'
      if (status === 'clique' && (s.status === 'prevenu' || s.status === 'ouvert')) s.status = 'clique'
    }
    applyEngagement(opened, 'opened_at', 'ouvert')
    applyEngagement(clicked, 'clicked_at', 'clique')

    // 3) Commandes attribuées au flow : la commande PORTE la variante → rattachement fiable
    //    (même si l'e-mail était ambigu). Il faut une commande APRÈS l'e-mail de la demande.
    const pOrders = (ordersByProfile.get(profile) ?? []).sort((a, b) => t(a.occurred_at) - t(b.occurred_at))
    for (const o of pOrders) {
      const cands = reqs.filter(r =>
        r.variant_id != null && o.variants.includes(r.variant_id) &&
        st(r).emailed_at != null && t(o.occurred_at) >= t(st(r).emailed_at!) &&
        st(r).status !== 'commande')
      if (cands.length === 0) continue
      // la plus anciennement prévenue d'abord
      cands.sort((a, b) => t(st(a).emailed_at!) - t(st(b).emailed_at!))
      const s = st(cands[0])
      s.status = 'commande'; s.ordered_at = o.occurred_at; s.order_value = o.value; s.order_name = o.name ?? null; s.ambiguous = false
    }
  }

  return out
}
