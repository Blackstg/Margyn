// Coût ATTENDU d'une commande (Lot 3). Fonctions PURES, testables.
// « Attendu » = modèle empirique du mois : le transport suit le poids (régression)
// et la médiane par profil zone×taille ; la prépa suit un petit barème par articles.
// Le surcoût d'une commande = facturé − attendu. Une commande fractionnée a un
// transport au-dessus de l'attendu (= vrai surcoût de fractionnement, pas « net − 1ʳᵉ charge »).

export type Zone = 'FR' | 'UE' | 'CH' | 'DOM' | 'X'

const EU_NONFR = new Set([
  'BE', 'DE', 'NL', 'ES', 'IT', 'PT', 'AT', 'LU', 'IE', 'DK', 'SE', 'FI', 'PL', 'CZ', 'HU',
  'RO', 'BG', 'HR', 'SK', 'SI', 'EE', 'LV', 'LT', 'GR', 'CY', 'MT',
])
const DOM_CC = new Set(['RE', 'GP', 'MQ', 'GF', 'YT'])

export function zoneOf(cc: string): Zone {
  if (cc === 'FR') return 'FR'
  if (cc === 'CH') return 'CH'
  if (EU_NONFR.has(cc)) return 'UE'
  if (DOM_CC.has(cc)) return 'DOM'
  return 'X'
}

export function sizeKey(items: number): 1 | 2 | 4 {
  return items <= 1 ? 1 : items <= 3 ? 2 : 4
}

export function median(a: number[]): number {
  if (!a.length) return 0
  const s = [...a].sort((x, y) => x - y)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

export type AuditInput = {
  order: string
  ship: number          // transport facturé (net, sur la commande)
  serv: number          // prépa facturée (net)
  weight_g: number
  items: number
  zone: Zone
  is_split: boolean     // envoi fractionné (détecté via invoice_lines)
}

export type MonthModel = {
  n: number
  intercept: number
  slope: number
  r2: number
  segMedianShip: Record<string, number>   // "zone|size" → médiane transport (commandes NON fractionnées)
  zoneMedianShip: Record<string, number>  // "zone" → médiane transport (repli)
}

// Barème prépa attendu : 1 $ + 0,47 $/article, plafonné à 4 $ (observé chez Hao).
export function expectedServ(items: number): number {
  return Math.min(4, 1 + 0.47 * Math.max(0, items))
}

// Construit le modèle du mois à partir des commandes NON fractionnées (sinon le
// surcoût de fractionnement gonflerait la baseline « attendue »).
export function buildMonthModel(rows: AuditInput[]): MonthModel {
  const base = rows.filter(r => !r.is_split && r.zone !== 'X')
  const wt = base.filter(r => r.weight_g > 0 && r.ship > 0)
  const xs = wt.map(r => r.weight_g / 1000)
  const ys = wt.map(r => r.ship)
  const n = xs.length
  const mx = n ? xs.reduce((s, v) => s + v, 0) / n : 0
  const my = n ? ys.reduce((s, v) => s + v, 0) / n : 0
  const sxx = xs.reduce((s, v) => s + (v - mx) ** 2, 0)
  const sxy = xs.reduce((s, v, i) => s + (v - mx) * (ys[i] - my), 0)
  const slope = sxx ? sxy / sxx : 0
  const intercept = my - slope * mx
  const ssTot = ys.reduce((s, v) => s + (v - my) ** 2, 0)
  const ssRes = ys.reduce((s, v, i) => s + (v - (intercept + slope * xs[i])) ** 2, 0)
  const r2 = ssTot ? 1 - ssRes / ssTot : 0

  const segBuckets: Record<string, number[]> = {}
  const zoneBuckets: Record<string, number[]> = {}
  for (const r of base) {
    if (!(r.ship > 0)) continue
    ;(segBuckets[`${r.zone}|${sizeKey(r.items)}`] ??= []).push(r.ship)
    ;(zoneBuckets[r.zone] ??= []).push(r.ship)
  }
  const segMedianShip: Record<string, number> = {}
  for (const [k, arr] of Object.entries(segBuckets)) if (arr.length >= 3) segMedianShip[k] = median(arr)
  const zoneMedianShip: Record<string, number> = {}
  for (const [k, arr] of Object.entries(zoneBuckets)) zoneMedianShip[k] = median(arr)

  return { n, intercept, slope, r2, segMedianShip, zoneMedianShip }
}

// Transport attendu : le plus élevé entre (médiane du profil / zone) et (modèle poids).
// On ne descend jamais sous le modèle poids positif — un colis lourd coûte au moins ça.
export function expectedShip(o: { zone: Zone; items: number; weight_g: number }, model: MonthModel): number {
  const seg = model.segMedianShip[`${o.zone}|${sizeKey(o.items)}`]
  const zoneMed = model.zoneMedianShip[o.zone] ?? 0
  const base = seg ?? zoneMed
  const byWeight = o.weight_g > 0 ? Math.max(0, model.intercept + model.slope * (o.weight_g / 1000)) : 0
  return Math.max(base, byWeight)
}

export type OrderAudit = {
  order: string
  zone: Zone
  is_split: boolean
  items: number
  kg: number
  ship: number
  serv: number
  expShip: number
  expServ: number
  overShip: number    // max(0, ship − expShip)
  overServ: number    // max(0, serv − expServ)
  over: number        // overShip + overServ
}

export function auditOrder(o: AuditInput, model: MonthModel): OrderAudit {
  const expShip = expectedShip(o, model)
  const expServ = expectedServ(o.items)
  const overShip = Math.max(0, o.ship - expShip)
  const overServ = Math.max(0, o.serv - expServ)
  return {
    order: o.order, zone: o.zone, is_split: o.is_split, items: o.items, kg: o.weight_g / 1000,
    ship: o.ship, serv: o.serv, expShip, expServ, overShip, overServ, over: overShip + overServ,
  }
}

export type AuditThresholds = { ship: number; serv: number }
export const DEFAULT_THRESHOLDS: AuditThresholds = { ship: 8, serv: 3 }

export type MonthAudit = {
  orders: number
  withWeight: number
  weightCoverage: number
  // Surfacturation (commandes NON fractionnées au-dessus de l'attendu), hors Suisse (douane légitime).
  surchargeStrong: number
  surchargeCh: number
  // Fractionnement : surcoût transport+prépa des commandes fractionnées vs attendu pour UNE expédition.
  splitSurcharge: number
  splitCount: number
  details: OrderAudit[]   // commandes avec surcoût > 0, triées desc
}

// Audite tout un mois : construit le modèle puis calcule surfacturation + fractionnement.
export function auditMonth(rows: AuditInput[], thr: AuditThresholds = DEFAULT_THRESHOLDS): { model: MonthModel; audit: MonthAudit } {
  const model = buildMonthModel(rows)
  const inZone = rows.filter(r => r.zone !== 'X')
  const withWeight = inZone.filter(r => r.weight_g > 0).length

  let surchargeStrong = 0, surchargeCh = 0, splitSurcharge = 0, splitCount = 0
  const details: OrderAudit[] = []
  for (const r of inZone) {
    const a = auditOrder(r, model)
    if (r.is_split) {
      splitCount++
      if (a.over > 0) { splitSurcharge += a.over; details.push(a) }
      continue
    }
    // Surfacturation : on ne retient que les écarts significatifs (seuils), comme l'audit historique.
    const sig = (a.overShip >= thr.ship ? a.overShip : 0) + (a.overServ >= thr.serv ? a.overServ : 0)
    if (sig > 0) {
      if (r.zone === 'CH') surchargeCh += sig
      else surchargeStrong += sig
      details.push({ ...a, over: sig })
    }
  }
  details.sort((x, y) => y.over - x.over)
  const r2 = (x: number) => Math.round(x * 100) / 100
  return {
    model,
    audit: {
      orders: inZone.length, withWeight, weightCoverage: inZone.length ? withWeight / inZone.length : 0,
      surchargeStrong: r2(surchargeStrong), surchargeCh: r2(surchargeCh),
      splitSurcharge: r2(splitSurcharge), splitCount,
      details,
    },
  }
}
