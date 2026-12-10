import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeClassification } from './parse'

const CATS = ['suivi_livraison', 'retour_remboursement', 'autre'] as const

test('JSON valide, même entouré de ```json', () => {
  const r = normalizeClassification('```json\n{"category":"suivi_livraison","action":"auto_reply","confidence":0.9,"reason":"ok","needs_decision":false,"decision_options":[]}\n```', CATS, 'autre')
  assert.equal(r.category, 'suivi_livraison')
  assert.equal(r.action, 'auto_reply')
  assert.equal(r.needs_decision, false)
})

test('texte autour du JSON', () => {
  const r = normalizeClassification('Voici : {"category":"retour_remboursement","action":"escalate","confidence":0.7,"reason":"x"} merci', CATS, 'autre')
  assert.equal(r.category, 'retour_remboursement')
})

test('JSON invalide → autre + décision humaine, pas d’exception', () => {
  const r = normalizeClassification('je ne sais pas', CATS, 'autre')
  assert.equal(r.category, 'autre')
  assert.equal(r.needs_decision, true)
  assert.equal(r.action, 'escalate')
  assert.deepEqual(r.decision_options?.map(o => o.key), ['libre'])
})

test('catégorie inconnue → autre + décision humaine', () => {
  const r = normalizeClassification('{"category":"COMPLEXE","action":"auto_reply","confidence":0.95}', CATS, 'autre')
  assert.equal(r.category, 'autre')
  assert.equal(r.needs_decision, true)
  assert.match(r.reason, /COMPLEXE/)
})

test('needs_decision sans options → option libre ajoutée ; confiance bornée', () => {
  const r = normalizeClassification('{"category":"autre","action":"escalate","confidence":7,"needs_decision":true}', CATS, 'autre')
  assert.equal(r.confidence, 1)
  assert.deepEqual(r.decision_options?.map(o => o.key), ['libre'])
})
