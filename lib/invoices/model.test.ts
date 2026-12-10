import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { toInvoiceLine, aggregate, classifyLine, normalizeOrderKey, type RawRow } from './model.ts'

// Argent : égalité au centime (le float peut dériver de <0,005 sur 1 600 lignes).
const money = (actual: number, expected: number, msg: string) =>
  assert.ok(Math.abs(actual - expected) < 0.005, `${msg}: ${actual} ≠ ${expected}`)

const fixture = (name: string): RawRow[] =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`./__fixtures__/${name}.json`, import.meta.url)), 'utf8'))

// ── §8.1 : totaux de novembre 2026 (Mōom), sur une copie des données réelles ──
test('§8.1 totaux novembre 2026 Mōom', () => {
  const lines = fixture('moom-2026-11').map(toInvoiceLine)
  const t = aggregate(lines)
  assert.equal(t.lines, 1655, 'lignes')
  assert.equal(t.orders, 1538, 'commandes distinctes')
  assert.equal(t.credits, 47, 'avoirs')
  assert.equal(t.resends, 27, 'resends')
  money(t.netTotal, 41790.02, 'net total')
  money(t.netShipping, 31097.11, 'transport net')
  money(t.netService, 3150.90, 'prépa nette')
  money(t.netDuties, 7542.01, 'taxes')
  money(t.resendsTotal, 358.90, 'total resends')
  money(t.costPerOrder, 27.17, 'coût par commande')
})

// ── Classification et signature (règles §3.1) ──
test('classification des lignes', () => {
  assert.equal(classifyLine('#33381', 24.1), 'charge')
  assert.equal(classifyLine('#33381-resend', 14.93), 'resend')
  assert.equal(classifyLine('#33381', -24.1), 'credit')       // credit prime sur resend
  assert.equal(classifyLine('#33381-resend', -5.56), 'credit')
  assert.equal(normalizeOrderKey('#33381-resend'), '#33381')
  assert.equal(normalizeOrderKey('# 33381 '), '#33381')
})

test('avoir : shipping/service passent en négatif', () => {
  const credit = toInvoiceLine({ order_name: '#33381', total_price: -24.1, shipping_price: 20, service_price: 4 })
  assert.equal(credit.line_type, 'credit')
  money(credit.shipping, -20, 'shipping signé')
  money(credit.service, -4, 'service signé')
  money(credit.duties, -0.1, 'duties signé')  // -24.1 - (-20) - (-4) = -0.1
})

// ── §8.3 : net par commande (regroupement multi-lignes) ──
test('§8.3 nets par commande', () => {
  const sum = (rows: RawRow[]) => aggregate(rows.map(toInvoiceLine))
  // #33381 : 24,10 / resend 14,93 / 72,74 / −24,10 → net 87,67
  money(sum([
    { order_name: '#33381', total_price: 24.10, shipping_price: 24.10, service_price: 0 },
    { order_name: '#33381-resend', total_price: 14.93, shipping_price: 14.93, service_price: 0 },
    { order_name: '#33381', total_price: 72.74, shipping_price: 72.74, service_price: 0 },
    { order_name: '#33381', total_price: -24.10, shipping_price: 24.10, service_price: 0 },
  ]).netTotal, 87.67, '#33381 net')
  // #33331 : 29,16 ×3 / −29,16 ×2 → net 29,16
  money(sum([
    { order_name: '#33331', total_price: 29.16, shipping_price: 29.16 },
    { order_name: '#33331', total_price: 29.16, shipping_price: 29.16 },
    { order_name: '#33331', total_price: 29.16, shipping_price: 29.16 },
    { order_name: '#33331', total_price: -29.16, shipping_price: 29.16 },
    { order_name: '#33331', total_price: -29.16, shipping_price: 29.16 },
  ]).netTotal, 29.16, '#33331 net')
  // #33977 : 12,93 / 14,57 / −14,57 / 14,57 / −5,56 / −7,37 → net 14,57
  money(sum([
    { order_name: '#33977', total_price: 12.93, shipping_price: 12.93 },
    { order_name: '#33977', total_price: 14.57, shipping_price: 14.57 },
    { order_name: '#33977', total_price: -14.57, shipping_price: 14.57 },
    { order_name: '#33977', total_price: 14.57, shipping_price: 14.57 },
    { order_name: '#33977', total_price: -5.56, shipping_price: 5.56 },
    { order_name: '#33977', total_price: -7.37, shipping_price: 7.37 },
  ]).netTotal, 14.57, '#33977 net')
})
