import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extractOrderNumbers } from './shopify'
import { orderPromptBlock } from './orderPrompt'

test('extractOrderNumbers : ordre de priorité dernier message puis sujet, sans doublon', () => {
  assert.deepEqual(extractOrderNumbers('Je parle de la commande #34512', 'Commande 34589'), ['34512', '34589'])
  assert.deepEqual(extractOrderNumbers('#34512 et encore #34512'), ['34512'])
})

test('extractOrderNumbers : ignore les montants, les n° longs et le ticket précédent Zendesk', () => {
  assert.deepEqual(extractOrderNumbers('Ceci est un suivi concernant votre demande précédente #20176'), [])
  assert.deepEqual(extractOrderNumbers('montant 1234,50 €'), [])
  assert.deepEqual(extractOrderNumbers('suivi 6A08395910621'), [])
  assert.deepEqual(extractOrderNumbers('commande 1538 Krom'), ['1538'])
})

test('orderPromptBlock : tous les envois et les autres commandes', () => {
  const block = orderPromptBlock({
    order_number: '#34512', status_fr: 'Expédiée', financial_status_fr: 'Payée',
    carrier: 'Colissimo', tracking_number: 'A1', tracking_url: null, estimated_delivery: null,
    products: [{ name: 'MumExplorer', quantity: 1, price: '149.00' }],
    created_at: '2026-12-01T10:00:00Z', matched_by: 'numero_cite',
    fulfillments: [
      { carrier: 'Colissimo', tracking_number: 'A1', tracking_url: null, estimated_delivery: null, created_at: '2026-12-02T10:00:00Z' },
      { carrier: 'La Poste', tracking_number: 'B2', tracking_url: null, estimated_delivery: null, created_at: '2026-12-03T10:00:00Z' },
    ],
    other_orders: [{ order_number: '#34589', created_at: '2026-12-05T10:00:00Z', status_fr: 'En préparation', total: '59.00' }],
  }, ['- Suivi : en transit'])
  assert.match(block, /commande citée par le client/)
  assert.match(block, /Envoi 1\/2 : transporteur Colissimo, n° de suivi A1/)
  assert.match(block, /Envoi 2\/2 : transporteur La Poste, n° de suivi B2/)
  assert.match(block, /- Suivi : en transit/)
  assert.match(block, /#34589 du .* \(En préparation, 59\.00 €\)/)
})

test('orderPromptBlock : jamais YunExpress ni son lien', () => {
  const block = orderPromptBlock({
    order_number: '#1', status_fr: 'Expédiée', financial_status_fr: 'Payée', carrier: 'YunExpress', tracking_number: 'YT1',
    tracking_url: 'https://www.yuntrack.com/parcelTracking?id=YT1', estimated_delivery: null, products: [], created_at: '2026-12-01T10:00:00Z',
    fulfillments: [{ carrier: 'YunExpress', tracking_number: 'YT1', tracking_url: 'https://www.yuntrack.com/parcelTracking?id=YT1', estimated_delivery: null, created_at: null }],
  })
  assert.doesNotMatch(block, /yunexpress|yuntrack/i)
  assert.match(block, /transporteur non renseigné, n° de suivi YT1/)
})

test('orderPromptBlock : aucune commande', () => {
  assert.match(orderPromptBlock(null), /Aucune commande trouvée/)
})
