import { test } from 'node:test'
import assert from 'node:assert/strict'
import { computeStatuses, type Req, type EmailEv, type OrderEv } from './status.ts'

const req = (id: string, profile: string, variant: string, at: string): Req => ({ event_id: id, profile_id: profile, variant_id: variant, requested_at: at })
const rec = (p: string, at: string): EmailEv => ({ profile_id: p, kind: 'received', occurred_at: at })
const opn = (p: string, at: string): EmailEv => ({ profile_id: p, kind: 'opened', occurred_at: at })
const clk = (p: string, at: string): EmailEv => ({ profile_id: p, kind: 'clicked', occurred_at: at })
const ord = (p: string, at: string, variants: string[], value = 50): OrderEv => ({ profile_id: p, occurred_at: at, variants, value })

test('en attente : inscrit, aucun e-mail', () => {
  const m = computeStatuses([req('r1', 'p1', 'V1', '2026-12-04T10:00:00Z')], [], [])
  assert.equal(m.get('r1')!.status, 'en_attente')
  assert.equal(m.get('r1')!.emailed_at, null)
})

test('demande importée le 4 déc. sans e-mail reste En attente', () => {
  // date = date d'import, traitée normalement
  const m = computeStatuses([req('r1', 'p1', 'V1', '2026-12-04T04:21:53Z')], [], [])
  assert.equal(m.get('r1')!.status, 'en_attente')
})

test('prévenu puis ouvert puis cliqué', () => {
  const r = [req('r1', 'p1', 'V1', '2026-12-04T10:00:00Z')]
  const prevenu = computeStatuses(r, [rec('p1', '2026-12-10T08:00:00Z')], [])
  assert.equal(prevenu.get('r1')!.status, 'prevenu')
  assert.equal(prevenu.get('r1')!.emailed_at, '2026-12-10T08:00:00Z')

  const ouvert = computeStatuses(r, [rec('p1', '2026-12-10T08:00:00Z'), opn('p1', '2026-12-10T09:00:00Z')], [])
  assert.equal(ouvert.get('r1')!.status, 'ouvert')
  assert.equal(ouvert.get('r1')!.opened_at, '2026-12-10T09:00:00Z')

  const clique = computeStatuses(r, [rec('p1', '2026-12-10T08:00:00Z'), opn('p1', '2026-12-10T09:00:00Z'), clk('p1', '2026-12-10T09:05:00Z')], [])
  assert.equal(clique.get('r1')!.status, 'clique')
  assert.equal(clique.get('r1')!.clicked_at, '2026-12-10T09:05:00Z')
})

test('a commandé : commande (variante) après l’e-mail', () => {
  const r = [req('r1', 'p1', 'V1', '2026-12-04T10:00:00Z')]
  const m = computeStatuses(r, [rec('p1', '2026-12-10T08:00:00Z')], [ord('p1', '2026-12-10T12:00:00Z', ['V1'], 120)])
  assert.equal(m.get('r1')!.status, 'commande')
  assert.equal(m.get('r1')!.ordered_at, '2026-12-10T12:00:00Z')
  assert.equal(m.get('r1')!.order_value, 120)
})

test('commande AVANT l’e-mail → pas « a commandé » (reste prévenu)', () => {
  const r = [req('r1', 'p1', 'V1', '2026-12-04T10:00:00Z')]
  const m = computeStatuses(r, [rec('p1', '2026-12-10T08:00:00Z')], [ord('p1', '2026-12-09T12:00:00Z', ['V1'])])
  assert.equal(m.get('r1')!.status, 'prevenu')
})

test('commande d’une AUTRE variante n’attribue pas', () => {
  const r = [req('r1', 'p1', 'V1', '2026-12-04T10:00:00Z')]
  const m = computeStatuses(r, [rec('p1', '2026-12-10T08:00:00Z')], [ord('p1', '2026-12-11T12:00:00Z', ['V2'])])
  assert.equal(m.get('r1')!.status, 'prevenu')
})

test('même profil, 2 demandes de variantes différentes en attente au même e-mail → À vérifier', () => {
  const r = [req('r1', 'p1', 'V1', '2026-12-04T10:00:00Z'), req('r2', 'p1', 'V2', '2026-12-04T10:05:00Z')]
  // un seul e-mail reçu alors que les deux sont en attente → ambigu
  const m = computeStatuses(r, [rec('p1', '2026-12-10T08:00:00Z')], [])
  assert.equal(m.get('r1')!.status, 'a_verifier')
  assert.equal(m.get('r2')!.status, 'a_verifier')
  assert.ok(m.get('r1')!.ambiguous && m.get('r2')!.ambiguous)
})

test('ambiguïté levée par la commande (variante connue)', () => {
  const r = [req('r1', 'p1', 'V1', '2026-12-04T10:00:00Z'), req('r2', 'p1', 'V2', '2026-12-04T10:05:00Z')]
  const m = computeStatuses(r, [rec('p1', '2026-12-10T08:00:00Z')], [ord('p1', '2026-12-10T12:00:00Z', ['V2'], 80)])
  // r2 (variante commandée) devient « a commandé », non ambigu ; r1 reste à vérifier
  assert.equal(m.get('r2')!.status, 'commande')
  assert.equal(m.get('r2')!.ambiguous, false)
  assert.equal(m.get('r1')!.status, 'a_verifier')
})

test('même variante, 2 demandes à des dates différentes : la 2e demande (après l’e-mail) reste en attente', () => {
  // r1 inscrit avant l’e-mail → prévenu ; r2 inscrit APRÈS l’e-mail → pas couvert par cet e-mail
  const r = [req('r1', 'p1', 'V1', '2026-12-04T10:00:00Z'), req('r2', 'p1', 'V1', '2026-12-15T10:00:00Z')]
  const m = computeStatuses(r, [rec('p1', '2026-12-10T08:00:00Z')], [])
  assert.equal(m.get('r1')!.status, 'prevenu')
  assert.equal(m.get('r2')!.status, 'en_attente')
})

test('deux demandes, e-mails séparés dans le temps → chacune prévenue sans ambiguïté', () => {
  // r1 en attente, e-mail1 (seule en attente) → r1 prévenu ; puis r2 arrive, e-mail2 → r2 prévenu
  const r = [req('r1', 'p1', 'V1', '2026-12-04T10:00:00Z'), req('r2', 'p1', 'V2', '2026-12-12T10:00:00Z')]
  const emails = [rec('p1', '2026-12-10T08:00:00Z'), rec('p1', '2026-12-14T08:00:00Z')]
  const m = computeStatuses(r, emails, [])
  assert.equal(m.get('r1')!.status, 'prevenu')
  assert.equal(m.get('r2')!.status, 'prevenu')
  assert.equal(m.get('r1')!.ambiguous, false)
  assert.equal(m.get('r2')!.ambiguous, false)
})
