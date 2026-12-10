import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lastClientMessage, followUpTicketId } from './thread'

const c = (author_type: 'client' | 'agent', body: string, created_at: string) => ({ author_type, body, created_at })

test('lastClientMessage : prend le DERNIER message client, pas le premier', () => {
  const thread = [
    c('client', 'Où est ma commande ?', '2026-12-01T10:00:00Z'),
    c('agent', 'Elle est expédiée.', '2026-12-02T10:00:00Z'),
    c('client', 'Je ne l’ai toujours pas reçue, je veux être remboursée.', '2026-12-08T10:00:00Z'),
  ]
  assert.equal(lastClientMessage(thread, 'Où est ma commande ?'), 'Je ne l’ai toujours pas reçue, je veux être remboursée.')
})

test('lastClientMessage : ordre du fil non trié', () => {
  const thread = [
    c('client', 'récent', '2026-12-08T10:00:00Z'),
    c('client', 'ancien', '2026-12-01T10:00:00Z'),
  ]
  assert.equal(lastClientMessage(thread, 'x'), 'récent')
})

test('lastClientMessage : repli sur la description si fil vide ou sans message client', () => {
  assert.equal(lastClientMessage([], 'description'), 'description')
  assert.equal(lastClientMessage(undefined, 'description'), 'description')
  assert.equal(lastClientMessage([c('agent', 'Bonjour', '2026-12-01T10:00:00Z')], 'description'), 'description')
})

test('followUpTicketId : ticket de suivi Zendesk (FR et EN)', () => {
  assert.equal(followUpTicketId('Ceci est un suivi concernant votre demande précédente #20176 Forwarded request'), 20176)
  assert.equal(followUpTicketId(null, 'This is a follow-up to your previous request #12345'), 12345)
  assert.equal(followUpTicketId('Ma commande #34589 n’est pas arrivée'), null)
})
