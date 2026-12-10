// Moteur d'anomalies "par commande" — Lot 2. Fonctions PURES, pilotées par les cas
// d'acceptation §8.3/§8.4. Ne dépend PAS de Shopify (R3–R6 / J3–J5 = lots suivants).
//
// Règles implémentées :
//   R1 Double facturation (rouge) : après appariement des avoirs, >1 charge hors resend,
//      ET aucun avoir non apparié. Montant = somme des charges en trop (net − 1ʳᵉ charge).
//   R2 Avoir incomplet (rouge)    : un avoir ne correspond à aucune charge / somme de charges.
//      Montant = |avoir non apparié| (⚠ définition de « l'écart » à confirmer).
//   J1 Refacturation plus chère (orange) : rebill_delta > 1 $. Montant = rebill_delta.
//   J2 Envoi fractionné (orange)  : n_resends ≥ 1. Montant = total des resends (§4.3/§8.3).
//
// Les commandes "envoi fractionné" (is_split) ne déclenchent PAS R1/R2 (§4.6).

export type OrderLine = {
  line_type: 'charge' | 'credit' | 'resend'
  total: number          // signé
  line_date: string | null
  is_fw?: boolean         // ligne « entrepôt France » (origin = France) → colis de fractionnement
  invoice_month?: string  // mois de la facture (autoritaire pour grouper ; sinon dérivé de line_date)
}

export type Level = 'red' | 'orange'
export type Rule = 'R1' | 'R2' | 'J1' | 'J2'
export type Anomaly = { rule: Rule; level: Level; amount: number }

export type OrderAnalysis = {
  net_total: number
  first_charge: number | null
  rebill_delta: number
  resends_total: number
  n_charges: number
  n_credits: number
  n_resends: number
  is_split: boolean
  split_surcout: number     // net_total − first_charge (métrique du bandeau fractionnés)
  anomalies: Anomaly[]
}

const r2 = (x: number): number => Math.round(x * 100) / 100
const TOL = 0.10

// Sous-ensemble de `pool` dont la somme ≈ target (≤ 0,10 $). Renvoie les index, ou null.
function findSubset(pool: number[], target: number, tol = TOL): number[] | null {
  const n = pool.length
  if (n === 0 || n > 16) return null
  for (let mask = 1; mask < (1 << n); mask++) {
    let s = 0
    for (let i = 0; i < n; i++) if (mask & (1 << i)) s += pool[i]
    if (Math.abs(s - target) <= tol) {
      const idx: number[] = []
      for (let i = 0; i < n; i++) if (mask & (1 << i)) idx.push(i)
      return idx
    }
  }
  return null
}

// Apparie avoirs ↔ charges (3 passes : 1-1 exact, avoir↔somme de charges, charge↔somme d'avoirs).
function reconcile(charges: { v: number; date: string | null }[], credits: number[]) {
  const ch = charges.map((c) => ({ ...c, used: false }))
  const cr = credits.map((v) => ({ v, used: false }))

  for (const c of cr) {
    const m = ch.find((x) => !x.used && Math.abs(x.v - c.v) <= TOL)
    if (m) { m.used = true; c.used = true }
  }
  for (const c of cr.filter((x) => !x.used)) {
    const free = ch.filter((x) => !x.used)
    const sub = findSubset(free.map((x) => x.v), c.v)
    if (sub) { sub.forEach((i) => { free[i].used = true }); c.used = true }
  }
  for (const chg of ch.filter((x) => !x.used)) {
    const free = cr.filter((x) => !x.used)
    const sub = findSubset(free.map((x) => x.v), chg.v)
    if (sub) { sub.forEach((i) => { free[i].used = true }); chg.used = true }
  }
  return {
    uncancelledCharges: ch.filter((x) => !x.used),
    cancelledCharges: ch.filter((x) => x.used).map((x) => x.v),
    uncancelledCredits: cr.filter((x) => !x.used).map((x) => x.v),
  }
}

export function analyzeOrder(lines: OrderLine[]): OrderAnalysis {
  const monthOf = (l: OrderLine) => l.invoice_month ?? (l.line_date ?? '').slice(0, 7)
  const chargeLines = lines.filter((l) => l.line_type === 'charge')
    .map((l) => ({ v: l.total, date: l.line_date, fw: !!l.is_fw, month: monthOf(l) }))
  const credits = lines.filter((l) => l.line_type === 'credit').map((l) => Math.abs(l.total))
  const resends = lines.filter((l) => l.line_type === 'resend')

  const net_total = r2(lines.reduce((s, l) => s + l.total, 0))
  const resends_total = r2(resends.reduce((s, l) => s + l.total, 0))
  const firstCharge = chargeLines.slice().sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''))[0]?.v ?? null
  const split_surcout = firstCharge != null ? r2(net_total - firstCharge) : 0

  // Colis de fractionnement (§4.6, mise à jour) = une ligne resend, OU une charge SECONDAIRE
  // DANS LE MÊME MOIS (même envoi) qui est isFW (entrepôt France) ou s'écarte de >25 % de la
  // 1ʳᵉ charge de ce mois. Une charge seule dans son mois (même isFW) n'est PAS un colis
  // supplémentaire → un doublon entre mois reste R1 (ex. #28153 : mars 7,36 isFW + avril 7,66).
  const byMonth = new Map<string, typeof chargeLines>()
  for (const c of chargeLines) { const a = byMonth.get(c.month) ?? []; a.push(c); byMonth.set(c.month, a) }
  const splitCharges = new Set<typeof chargeLines[number]>()
  for (const cs of byMonth.values()) {
    const primary = cs[0]
    for (let i = 1; i < cs.length; i++) {
      const c = cs[i]
      const divergent = primary.v > 0 && Math.abs(c.v - primary.v) / primary.v > 0.25
      if (c.fw || divergent) splitCharges.add(c)
    }
  }
  const is_split = resends.length >= 1 || splitCharges.size > 0

  // R1/R2 : on reconcilie les charges HORS colis de fractionnement avec les avoirs.
  const r1charges = chargeLines.filter((c) => !splitCharges.has(c))
  const { uncancelledCharges, uncancelledCredits } = reconcile(r1charges, credits)

  // Rebill (J1) : reconcilie TOUTES les charges → la charge restante dépasse la plus grande annulée.
  const rb = reconcile(chargeLines, credits)
  const uncancelledSum = rb.uncancelledCharges.reduce((s, x) => s + x.v, 0)
  const maxCancelled = rb.cancelledCharges.length ? Math.max(...rb.cancelledCharges) : 0
  const rebill_delta = rb.cancelledCharges.length ? Math.max(0, r2(uncancelledSum - maxCancelled)) : 0

  const anomalies: Anomaly[] = []

  // Rouge : R2 prime si un avoir reste non apparié, sinon R1 si >1 charge restante.
  if (!is_split) {
    if (uncancelledCredits.length > 0) {
      const amount = r2(uncancelledCredits.reduce((s, v) => s + v, 0))
      anomalies.push({ rule: 'R2', level: 'red', amount })
    } else if (uncancelledCharges.length > 1) {
      const kept = uncancelledCharges.slice().sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''))[0].v
      const amount = r2(uncancelledCharges.reduce((s, x) => s + x.v, 0) - kept)
      anomalies.push({ rule: 'R1', level: 'red', amount })
    }
  }

  // Orange — pas affiché si la commande a déjà une anomalie rouge (§4.3).
  if (anomalies.length === 0) {
    if (rebill_delta > 1) anomalies.push({ rule: 'J1', level: 'orange', amount: rebill_delta })
    // J2 « Envoi fractionné » : TOUTE commande fractionnée (⇒ compteur J2 = bandeau fractionnés).
    // Montant = surcoût du fractionnement hors part déjà comptée en J1 (rebill) → #33381 :
    // 63,57 − 48,64 = 14,93 (resend) ; colis France isFW sans rebill : le surcoût entier.
    if (is_split) anomalies.push({ rule: 'J2', level: 'orange', amount: Math.max(0, r2(split_surcout - rebill_delta)) })
  }

  return {
    net_total, first_charge: firstCharge, rebill_delta, resends_total,
    n_charges: chargeLines.length, n_credits: credits.length, n_resends: resends.length,
    is_split, split_surcout, anomalies,
  }
}
