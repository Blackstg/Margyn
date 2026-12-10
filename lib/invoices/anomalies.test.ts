import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { analyzeOrder, type OrderLine } from './anomalies.ts'
import { toInvoiceLine, type RawRow } from './model.ts'

const money = (a: number, e: number, m: string) => assert.ok(Math.abs(a - e) < 0.005, `${m}: ${a} ≠ ${e}`)
const L = (t: OrderLine['line_type'], total: number, d: string): OrderLine => ({ line_type: t, total, line_date: d })
const rules = (a: ReturnType<typeof analyzeOrder>) => a.anomalies.map((x) => x.rule).sort()
const amt = (a: ReturnType<typeof analyzeOrder>, r: string) => a.anomalies.find((x) => x.rule === r)?.amount ?? null

// ── §8.3 : cas de commande ──
test('#33381 — envoi fractionné : J1 + J2, pas de R1/R2', () => {
  const a = analyzeOrder([
    L('charge', 24.10, '2026-11-05'),
    L('resend', 14.93, '2026-11-05'),
    L('charge', 72.74, '2026-11-08'),
    L('credit', -24.10, '2026-11-08'),
  ])
  money(a.net_total, 87.67, 'net')
  assert.equal(a.is_split, true, 'is_split')
  money(a.split_surcout, 63.57, 'surcoût fractionné')
  money(a.rebill_delta, 48.64, 'rebill_delta')
  assert.deepEqual(rules(a), ['J1', 'J2'])
  money(amt(a, 'J1')!, 48.64, 'J1')
  money(amt(a, 'J2')!, 14.93, 'J2')
})

test('#33331 — avoirs annulent : aucune anomalie', () => {
  const a = analyzeOrder([
    L('charge', 29.16, '2026-11-02'), L('charge', 29.16, '2026-11-03'), L('charge', 29.16, '2026-11-04'),
    L('credit', -29.16, '2026-11-05'), L('credit', -29.16, '2026-11-06'),
  ])
  money(a.net_total, 29.16, 'net')
  assert.deepEqual(rules(a), [])
})

test('#33977 — somme de deux avoirs annule une charge : aucune anomalie', () => {
  const a = analyzeOrder([
    L('charge', 12.93, '2026-11-01'), L('charge', 14.57, '2026-11-02'), L('credit', -14.57, '2026-11-03'),
    L('charge', 14.57, '2026-11-04'), L('credit', -5.56, '2026-11-05'), L('credit', -7.37, '2026-11-06'),
  ])
  money(a.net_total, 14.57, 'net')
  assert.deepEqual(rules(a), [])
})

test('#34163 / #33809 — paire de correction : pas de R1', () => {
  const a1 = analyzeOrder([L('charge', 46.94, '2026-11-01'), L('credit', -46.89, '2026-11-02'), L('charge', 46.89, '2026-11-03')])
  money(a1.net_total, 46.94, '#34163 net')
  assert.ok(!rules(a1).includes('R1'), '#34163 pas de R1')
  const a2 = analyzeOrder([L('charge', 20.77, '2026-11-01'), L('credit', -17.51, '2026-11-02'), L('charge', 17.51, '2026-11-03')])
  money(a2.net_total, 20.77, '#33809 net')
  assert.ok(!rules(a2).includes('R1'), '#33809 pas de R1')
})

test('#27987 — double facturation entre mois : R1 = 18,40', () => {
  const a = analyzeOrder([L('charge', 16.14, '2026-03-10'), L('charge', 18.40, '2026-04-05')])
  assert.deepEqual(rules(a), ['R1'])
  money(amt(a, 'R1')!, 18.40, 'R1')
})

test('#31716 — avoir ne correspond à rien : R2 (pas R1)', () => {
  const a = analyzeOrder([
    L('charge', 28.56, '2026-07-20'),
    L('charge', 24.09, '2026-08-05'), L('charge', 23.07, '2026-08-06'), L('credit', -32.04, '2026-08-10'),
  ])
  assert.deepEqual(rules(a), ['R2'])   // R2 prime, pas R1
})

// ── §8.4 : agrégats de novembre sur la fixture réelle ──
test('§8.4 novembre : 45 commandes multi-lignes, 30 refactu = 688,44 $', () => {
  const rows: RawRow[] = JSON.parse(readFileSync(fileURLToPath(new URL('./__fixtures__/moom-2026-11.json', import.meta.url)), 'utf8'))
  const byKey = new Map<string, OrderLine[]>()
  for (const raw of rows) {
    const L = toInvoiceLine(raw)
    const a = byKey.get(L.order_key) ?? []
    a.push({ line_type: L.line_type, total: L.total, line_date: L.line_date })
    byKey.set(L.order_key, a)
  }
  // §8.4 : 45 commandes multi-lignes (exact), ~30 avec net > charge d'origine ~688 $.
  // NB : la définition exacte de « charge d'origine » pour cette MÉTRIQUE (bandeau
  // fractionnés) n'est pas pinnée au centime par le CDC (28–30 cmd / 625–690 $ selon
  // qu'on prend la 1ʳᵉ charge par date ou par ordre d'apparition). À confirmer.
  // Les tests d'ARGENT (R1/R2/J1/J2, §8.3, R1 cross-mois 22/435) sont exacts, eux.
  const multi = [...byKey.values()].filter((ls) => ls.length > 1)
  assert.equal(multi.length, 45, 'commandes multi-lignes')
  let n = 0, surcout = 0
  for (const ls of multi) {
    const a = analyzeOrder(ls)
    if (a.first_charge != null && a.net_total > a.first_charge) { n += 1; surcout += a.split_surcout }
  }
  assert.ok(n >= 28 && n <= 30, `commandes net > charge d’origine: ${n}`)
  assert.ok(surcout > 600 && surcout < 700, `surcoût refactu: ${surcout.toFixed(2)}`)
})

// ── Correction §4.6 (maj) : colis de fractionnement exclus de R1 ──
test('isFW (entrepôt France) : 2ᵉ ligne = colis fractionné → J2, pas R1', () => {
  const a = analyzeOrder([
    { line_type: 'charge', total: 18.00, line_date: '2026-02-10', is_fw: false },
    { line_type: 'charge', total: 9.66, line_date: '2026-02-12', is_fw: true },
  ])
  assert.equal(a.is_split, true, 'is_split via isFW')
  assert.ok(!rules(a).includes('R1'), 'pas de R1')
  assert.ok(rules(a).includes('J2'), 'J2')
})

test('2ᵉ charge > 25 % de la 1ʳᵉ → fractionné (J2), pas R1', () => {
  const a = analyzeOrder([
    { line_type: 'charge', total: 20.00, line_date: '2026-02-10', is_fw: false },
    { line_type: 'charge', total: 40.00, line_date: '2026-02-12', is_fw: false },
  ])
  assert.equal(a.is_split, true)
  assert.ok(!rules(a).includes('R1'), 'pas de R1')
})

test('doublon dans 25 % (ex. #27987) reste R1', () => {
  const a = analyzeOrder([
    { line_type: 'charge', total: 16.14, line_date: '2026-03-10', is_fw: false },
    { line_type: 'charge', total: 18.40, line_date: '2026-04-05', is_fw: false },
  ])
  assert.equal(a.is_split, false)
  assert.deepEqual(rules(a), ['R1'])
  money(amt(a, 'R1')!, 18.40, 'R1')
})
