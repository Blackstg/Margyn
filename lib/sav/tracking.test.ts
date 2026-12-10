import { test } from 'node:test'
import assert from 'node:assert/strict'
import { trackingLines, deliveryLines } from './tracking'

test('trackingLines : statut, transporteur local, dernière étape hors Chine, jamais YunExpress', () => {
  const [line] = trackingLines([{
    tracking_number: '6A08395910621', order_name: '#34589', carrier: 'YunExpress + Colis Prive(Colis Privé)',
    status: 'InTransit', step: 4, delivered: false, eta_from: null, eta_to: null, updated_at: '2026-12-10T05:27:34Z',
    events: [
      { date: '2026-12-09T08:00:00+08:00', label: 'Departed from Shenzhen', location: 'SHENZHEN, CN' },
      { date: '2026-12-08T10:00:00+01:00', label: 'Votre colis est en transit sur nos plateformes logistiques.', location: 'FR' },
    ],
  }])
  assert.match(line, /En cours d'acheminement/)
  assert.match(line, /transporteur Colis Privé/)
  assert.doesNotMatch(line, /yunexpress|shenzhen|chine|china/i)
  assert.match(line, /plateformes logistiques/)
})

test('trackingLines : livré', () => {
  const [line] = trackingLines([{ tracking_number: 'X', order_name: '#1', carrier: 'Colissimo', status: 'Delivered', step: 5, delivered: true, eta_from: null, eta_to: null, events: [], updated_at: null }])
  assert.match(line, /: Livré, transporteur Colissimo/)
})

test('deliveryLines : tournée la plus récente en premier, statut en français', () => {
  const lines = deliveryLines([
    { status: 'failed', passage_date: '2026-11-20', delivered_at: null, created_at: '2026-11-10T00:00:00Z', tour: { name: 'Nord', planned_date: '2026-11-20', status: 'completed' } },
    { status: 'pending', passage_date: null, delivered_at: null, created_at: '2026-12-01T00:00:00Z', tour: { name: 'Lundi 14 décembre 2026 - NORD EST', planned_date: '2026-12-14', status: 'planned' } },
  ])
  assert.match(lines[0], /^- Planning Delivery : tournée « Lundi 14 décembre 2026 - NORD EST » prévue le 14 décembre \(tournée planifiée\), commande à livrer$/)
  assert.match(lines[1], /Passage précédent .* échec de livraison, à replanifier/)
})

test('deliveryLines : commande dans aucune tournée', () => {
  assert.match(deliveryLines([])[0], /aucune tournée/)
})
