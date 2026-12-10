import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  zoneOf, sizeKey, expectedServ, buildMonthModel, expectedShip, auditMonth,
  type AuditInput,
} from './expectedCost.ts'

// Base « propre » : transport = 2 + 3 $/kg pour des commandes FR non fractionnées.
function cleanFR(n: number, kgStart = 0.5): AuditInput[] {
  return Array.from({ length: n }, (_, i) => {
    const kg = kgStart + i * 0.1
    return { order: `#${1000 + i}`, ship: 2 + 3 * kg, serv: 2, weight_g: kg * 1000, items: 2, zone: 'FR' as const, is_split: false }
  })
}

test('zoneOf / sizeKey', () => {
  assert.equal(zoneOf('FR'), 'FR')
  assert.equal(zoneOf('CH'), 'CH')
  assert.equal(zoneOf('DE'), 'UE')
  assert.equal(zoneOf('RE'), 'DOM')
  assert.equal(zoneOf('US'), 'X')
  assert.equal(sizeKey(1), 1)
  assert.equal(sizeKey(3), 2)
  assert.equal(sizeKey(9), 4)
})

test('expectedServ : 1 + 0.47/article, plafonné à 4', () => {
  assert.equal(expectedServ(0), 1)
  assert.ok(Math.abs(expectedServ(1) - 1.47) < 1e-9)
  assert.equal(expectedServ(20), 4)
})

test('buildMonthModel récupère la pente/ordonnée du transport', () => {
  const m = buildMonthModel(cleanFR(12))
  assert.ok(Math.abs(m.slope - 3) < 0.01, `slope=${m.slope}`)
  assert.ok(Math.abs(m.intercept - 2) < 0.05, `intercept=${m.intercept}`)
  assert.ok(m.r2 > 0.99)
  // transport attendu pour 1 kg ≈ 5
  assert.ok(Math.abs(expectedShip({ zone: 'FR', items: 2, weight_g: 1000 }, m) - 5) < 0.3)
})

test('commande fractionnée : surcoût = facturé − attendu (pas net − 1ʳᵉ charge)', () => {
  const rows = cleanFR(12)
  // #33381 : 0,5 kg, transport facturé 79,01 (10,50 + 60,58 + 7,93), prépa 13,60.
  rows.push({ order: '#33381', ship: 79.01, serv: 13.60, weight_g: 500, items: 2, zone: 'FR', is_split: true })
  const { model, audit } = auditMonth(rows)
  const exp = expectedShip({ zone: 'FR', items: 2, weight_g: 500 }, model) + expectedServ(2)
  // Surcoût de fractionnement attendu ≈ (79,01 + 13,60) − exp ; largement positif.
  assert.equal(audit.splitCount, 1)
  assert.ok(audit.splitSurcharge > 70, `split=${audit.splitSurcharge}`)
  assert.ok(Math.abs(audit.splitSurcharge - (79.01 + 13.60 - exp)) < 0.01)
  // La commande fractionnée ne doit PAS alimenter la surfacturation « sans réserve ».
  assert.equal(audit.surchargeStrong, 0)
})

test('surfacturation : seuil 8 $ transport, Suisse à part', () => {
  const rows = cleanFR(30)
  // Commande FR lourde (3 kg → attendu ≈ 11) nettement au-dessus (+15) → surfacturation strong.
  rows.push({ order: '#A', ship: 2 + 3 * 3 + 15, serv: 2, weight_g: 3000, items: 2, zone: 'FR', is_split: false })
  // Commande FR juste +5 → sous le seuil 8, ignorée.
  rows.push({ order: '#B', ship: 2 + 3 * 3 + 5, serv: 2, weight_g: 3000, items: 2, zone: 'FR', is_split: false })
  // Base CH propre (médiane ≈ 5) + une CH surfacturée → compte en chTotal, pas en strong.
  for (let i = 0; i < 4; i++) rows.push({ order: `#ch${i}`, ship: 5, serv: 2, weight_g: 1000, items: 2, zone: 'CH', is_split: false })
  rows.push({ order: '#C', ship: 25, serv: 2, weight_g: 1000, items: 2, zone: 'CH', is_split: false })
  const { audit } = auditMonth(rows)
  assert.ok(audit.surchargeStrong >= 13 && audit.surchargeStrong <= 16, `strong=${audit.surchargeStrong}`)
  assert.ok(audit.surchargeCh >= 18, `ch=${audit.surchargeCh}`)
  assert.ok(audit.details.some(d => d.order === '#A'))
  assert.ok(!audit.details.some(d => d.order === '#B'))
})
