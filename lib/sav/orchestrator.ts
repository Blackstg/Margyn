// ─── SAV Orchestrator — Mōom ──────────────────────────────────────────────────
// Ties together Zendesk + Shopify + Claude classifier/reply generator.
// Two modes:
//   - Semi-auto (default): classify + draft reply, return for human validation
//   - Auto: classify + draft + post reply immediately (for high-confidence auto_reply)

import { getNewTickets, getRequesterEmail, postReply, escalateTicket, tagTicket, ticketHasTag, getTicketComments, fetchTicketContext } from './zendesk'
import type { SavBrand, CommentItem } from './zendesk'
import { getOrderContext } from './shopify'
import { classifyTicket, generateReply, detectPhishing } from './classifier'
import { lastClientMessage, followUpTicketId } from './thread'
import type { TicketCategory, ReplyAction, DecisionOption } from './classifier'
import type { MoomOrder } from './shopify'
import { createAdminClient } from '@/lib/supabase'
import { recordGeneration, reusableGeneration, lastClientAt } from './generations'
import type { ClassificationResult } from './classifier'

// ─── Raw ticket (fast list, no AI) ───────────────────────────────────────────

export interface RawTicketItem {
  ticket_id:    number
  subject:      string
  description:  string
  created_at:   string
  updated_at:   string
  status:       'new' | 'open' | 'pending'
  requester_id: number
  is_reopened?: boolean  // true if client replied after our last action
  requester_name?:  string
  requester_email?: string
}

export async function getRawTicketList(brand: SavBrand = 'moom'): Promise<RawTicketItem[]> {
  const [tickets, processedMap] = await Promise.all([getNewTickets(brand), getProcessedMap(brand)])

  const fresh = tickets.filter(t => {
    const processedAt = processedMap.get(t.id)
    // Never processed → always show
    if (!processedAt) return true
    // Processed before → only re-show if ticket was updated AFTER our last action
    // (= client replied since we sent our response)
    return new Date(t.updated_at) > new Date(processedAt)
  })

  console.log(
    `[SAV] getRawTicketList: ${tickets.length} Zendesk, ${processedMap.size} traités en DB, ` +
    `${fresh.length} à afficher (dont ${fresh.filter(t => processedMap.has(t.id)).length} ré-ouverts par le client)`
  )

  return fresh.map(t => ({
    ticket_id:    t.id,
    subject:      t.subject,
    description:  t.description,
    created_at:   t.created_at,
    updated_at:   t.updated_at,
    status:       t.status as 'new' | 'open' | 'pending',
    requester_id: t.requester_id,
    is_reopened:  processedMap.has(t.id) && new Date(t.updated_at) > new Date(processedMap.get(t.id)!),
    requester_name:  t.requester_name,
    requester_email: t.requester_email,
  }))
}

// ─── Processed tickets filter ─────────────────────────────────────────────────
// Map<ticketId, processed_at> des tickets déjà traités par Steero pour la marque.
// Un ticket réapparaît si updated_at > processed_at (le client a répondu depuis).

async function getProcessedMap(brand: SavBrand = 'moom'): Promise<Map<number, string>> {
  const sb = createAdminClient()
  const { data, error } = await sb
    .from('sav_processed_tickets')
    .select('ticket_id, processed_at')
    .eq('brand', brand)
  if (error) {
    // Erreur visible dans les logs ; on affiche alors toute la file plutôt que rien.
    console.error(`[SAV] getProcessedMap ${brand} — lecture sav_processed_tickets échouée : ${error.message}`)
    return new Map()
  }
  return new Map((data as { ticket_id: number; processed_at: string }[]).map(r => [r.ticket_id, r.processed_at]))
}

/**
 * Marque le ticket comme traité (il sort de la file jusqu'à la prochaine réponse
 * du client). Renvoie le message d'erreur, ou null : l'appelant le fait remonter
 * (avant : erreur ignorée → table vide depuis avril 2026).
 */
export async function markTicketProcessed(
  ticketId: number,
  action:   'sent' | 'escalated' | 'archived',
  brand: SavBrand = 'moom',
): Promise<string | null> {
  const { error } = await createAdminClient().from('sav_processed_tickets').upsert(
    { ticket_id: ticketId, brand, action, processed_at: new Date().toISOString() },
    { onConflict: 'brand,ticket_id' },
  )
  if (error) {
    console.error(`[SAV] markTicketProcessed #${ticketId} (${brand}) échoué : ${error.message}`)
    return `Ticket envoyé mais non marqué comme traité : ${error.message}`
  }
  return null
}

export interface ProcessedTicket {
  ticket_id:      number
  subject:        string
  description:    string
  created_at:     string
  status:         'new' | 'open' | 'pending'
  requester_id:   number
  customer_email: string
  category:       TicketCategory
  action:         ReplyAction
  confidence:     number
  reason:         string
  order:          MoomOrder | null
  draft_reply:    string
  solved:         boolean
  situation_detectee?: string
  partnership_email_sent?: boolean
  is_phishing?:   boolean
  phishing_signals?: string[]
  needs_decision?:   boolean
  decision_options?: DecisionOption[]
  generation_id?:    string | null   // génération affichée (traçabilité, étape 2)
  reused?:           boolean         // brouillon rechargé depuis sav_generations (pas d'appel au modèle)
}

// ─── Sage-femme detection ─────────────────────────────────────────────────────
// Returns true if the ticket seems to be from a midwife / medical professional.
// These partnership requests are handled separately (not forwarded to Pauline).

const SAGE_FEMME_KEYWORDS = [
  'sage-femme', 'sage femme', 'sages-femmes', 'sages femmes',
  'midwife', 'midwifery', 'profession de santé', 'professionnel de santé',
  'infirmière', 'infirmier', 'puéricultrice', 'puériculteur',
  'maternité', 'maternite', 'obstétrique', 'obstetrique',
  'cabinet médical', 'cabinet medical', 'clinique', 'hôpital', 'hopital',
]

function isSageFemme(subject: string, description: string): boolean {
  const text = `${subject} ${description}`.toLowerCase()
  return SAGE_FEMME_KEYWORDS.some((kw) => text.includes(kw))
}

// ─── Partnership email ────────────────────────────────────────────────────────
// Forwards partnership requests to Pauline via Resend (same provider used for
// delivery emails). Fire-and-forget — failure is logged but does not block.

// Destinataire du transfert partenariat, PAR MARQUE. `null` = pas de transfert
// auto (on ne route surtout PAS vers la boîte d'une autre marque).
// Transfert auto des demandes de partenariat DÉSACTIVÉ (à la demande) : les
// partenariats sont désormais traités MANUELLEMENT dans le SAV. Pour réactiver
// une marque, remettre son destinataire : { from, to, label }.
const PARTNERSHIP_ROUTING: Record<SavBrand, { from: string; to: string; label: string } | null> = {
  moom: null, // anciennement → pauline@moom-paris.co
  bowa: null, // anciennement → clemence@bowa-concept.com
}

// Tag Zendesk d'idempotence : une fois le transfert fait, on ne le refait pas
// même si l'agent ré-ouvre le ticket (l'envoi vit dans processOneTicket).
const PARTNERSHIP_TAG = 'partenariat_transmis'

async function sendPartnershipEmail(
  brand:       SavBrand,
  ticketId:    number,
  subject:     string,
  description: string,
  fromEmail:   string,
): Promise<boolean> {
  const route = PARTNERSHIP_ROUTING[brand]
  if (!route) {
    console.log(`[SAV] #${ticketId} partenariat ${brand} — aucun destinataire configuré, transfert ignoré`)
    return false
  }

  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) {
    console.warn('[SAV] RESEND_API_KEY not set — partnership email skipped')
    return false
  }

  // Idempotence : déjà transmis ? on ne renvoie pas.
  try {
    if (await ticketHasTag(ticketId, PARTNERSHIP_TAG, brand)) {
      console.log(`[SAV] #${ticketId} partenariat déjà transmis (tag présent) — envoi ignoré`)
      return true
    }
  } catch { /* lecture tags échouée → on continue, best-effort */ }

  const emailSubject = `Demande partenariat à étudier — ${subject}`
  const emailHtml = `
<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px">
  <h2 style="color:#1a1a2e;margin-bottom:4px">Nouvelle demande de partenariat</h2>
  <p style="color:#6b6b63;margin-top:0">Reçue via Zendesk SAV ${route.label} — expéditeur : <strong>${fromEmail}</strong></p>
  <hr style="border:none;border-top:1px solid #e8e8e4;margin:16px 0">
  <p style="color:#1a1a2e;white-space:pre-wrap;line-height:1.6">${description.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>
  <hr style="border:none;border-top:1px solid #e8e8e4;margin:16px 0">
  <p style="color:#9b9b93;font-size:12px">Envoyé automatiquement par Steero · SAV ${route.label}</p>
</div>`

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from:    route.from,
      to:      route.to,
      reply_to: fromEmail,
      subject: emailSubject,
      html:    emailHtml,
    }),
  })

  if (!res.ok) {
    console.error(`[SAV] Partnership email failed: ${res.status} ${await res.text()}`)
    return false
  }

  // Marque le ticket comme transmis (idempotence) — best-effort.
  try { await tagTicket(ticketId, [PARTNERSHIP_TAG], brand) } catch { /* non bloquant */ }

  console.log(`[SAV] Partnership email sent (${brand} → ${route.to}) for ticket "${subject}"`)
  return true
}

// ─── processPendingTickets ────────────────────────────────────────────────────
// Fetches new Zendesk tickets, classifies each, fetches Shopify order,
// generates a draft reply. Returns all processed tickets for review.

export async function processPendingTickets(brand: SavBrand = 'moom'): Promise<ProcessedTicket[]> {
  const [tickets, processedMap] = await Promise.all([getNewTickets(brand), getProcessedMap(brand)])

  const fresh = tickets.filter(t => {
    const processedAt = processedMap.get(t.id)
    if (!processedAt) return true
    return new Date(t.updated_at) > new Date(processedAt)
  })
  console.log(`[SAV] getNewTickets=${tickets.length}, déjà traités=${processedMap.size}, à traiter=${fresh.length}`)
  if (fresh.length === 0) return []

  // Process at most 3 tickets concurrently to avoid hammering Zendesk's rate limit
  // (trial plan: ~10 req/min). Each ticket makes 2+ Zendesk calls, so 3 in parallel
  // ≈ 6 simultaneous Zendesk requests — safe without triggering 429s.
  const CONCURRENCY = 3
  const results: PromiseSettledResult<ProcessedTicket>[] = []
  for (let i = 0; i < fresh.length; i += CONCURRENCY) {
    const batch = fresh.slice(i, i + CONCURRENCY)
    const batchResults = await Promise.allSettled(
      batch.map(ticket => processOneTicket(ticket.id, ticket.subject, ticket.description, ticket.created_at, ticket.requester_id, ticket.status as 'new' | 'open' | 'pending', brand))
    )
    results.push(...batchResults)
    if (i + CONCURRENCY < fresh.length) {
      // Small pause between batches to give Zendesk's rate limit window time to recover
      await new Promise(r => setTimeout(r, 500))
    }
  }

  results
    .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    .forEach((r, i) => console.error(`[SAV] ticket[${i}] failed:`, r.reason))

  return results
    .filter((r): r is PromiseFulfilledResult<ProcessedTicket> => r.status === 'fulfilled')
    .map((r) => r.value)
}

export async function processOneTicket(
  ticketId:    number,
  subject:     string,
  description: string,
  createdAt:   string,
  requesterId: number,
  ticketStatus: 'new' | 'open' | 'pending' = 'open',
  brand: SavBrand = 'moom',
  userEmail: string | null = null,
): Promise<ProcessedTicket> {
  // 1) Email du demandeur + fil complet AVANT de classifier : la classification
  //    porte sur le DERNIER message du client (ticket.description = le premier).
  const [emailResult, commentsResult] = await Promise.allSettled([
    getRequesterEmail(requesterId, brand),
    getTicketComments(ticketId, requesterId, brand),
  ])
  if (emailResult.status === 'rejected') throw new Error(`[SAV] getRequesterEmail failed: ${emailResult.reason}`)
  const email = emailResult.value
  let comments: CommentItem[] | undefined
  if (commentsResult.status === 'fulfilled') {
    comments = commentsResult.value
    console.log(`[SAV] processOneTicket #${ticketId} — ${comments.length} commentaire(s) récupéré(s)`)
  } else {
    console.warn(`[SAV] processOneTicket #${ticketId} — getTicketComments échoué:`, commentsResult.reason)
  }
  const lastMsg = lastClientMessage(comments, description)

  // 2) Ticket « de suivi » (« Ceci est un suivi concernant votre demande précédente
  //    #X ») : on charge le ticket X pour comprendre la situation avant de classer.
  const prevId = followUpTicketId(subject, description, lastMsg)
  const prevContext = prevId ? await fetchTicketContext(prevId, brand).catch(() => null) : null

  // ─── Phishing fast-path (avant tout appel au modèle) ──────────────────────
  const phishing = detectPhishing(email, subject, `${description}\n${lastMsg}`)
  if (phishing) {
    console.warn(`[SAV] Phishing détecté ticket #${ticketId} — signaux:`, phishing.signals)
    tagTicket(ticketId, ['phishing'], brand).catch((err) =>
      console.error('[SAV] tagTicket phishing failed:', err)
    )
    return {
      ticket_id:       ticketId,
      subject,
      description,
      created_at:      createdAt,
      status:          ticketStatus,
      requester_id:    requesterId,
      customer_email:  email,
      category:        'autre',
      action:          'escalate',
      confidence:      1,
      reason:          `Phishing détecté : ${phishing.signals.join(' | ')}`,
      order:           null,
      draft_reply:     '',
      solved:          false,
      is_phishing:     true,
      phishing_signals: phishing.signals,
    }
  }

  // Shopify order fetch (needs email, which is now resolved)
  // Numéro cité dans le dernier message / le sujet d'abord, sinon commandes de l'e-mail.
  const [shopifyOrder] = await Promise.allSettled([
    getOrderContext(email, { lastMessage: lastMsg, subject, thread: description }, brand),
  ])

  const order: MoomOrder | null =
    shopifyOrder.status === 'fulfilled' ? shopifyOrder.value : null

  // 3) Génération déjà faite depuis le dernier message du client → on la recharge
  //    au lieu de rappeler le modèle (fil indisponible → pas de réutilisation).
  const reuse = comments ? await reusableGeneration(brand, ticketId, lastClientAt(comments)) : null

  // 4) Classification sur le dernier message (+ contexte du ticket précédent).
  const cls: ClassificationResult = reuse
    ? (reuse.classification as unknown as ClassificationResult)
    : await classifyTicket(subject, lastMsg, brand, prevContext)
  const classification = {
    category: cls.category, action: cls.action, confidence: cls.confidence, reason: cls.reason,
    needs_decision: cls.needs_decision ?? false, decision_options: cls.decision_options ?? [],
  }

  // ─── Pending tickets ──────────────────────────────────────────────────────
  // "Pending" means waiting for the client to reply — no action needed from
  // the team right now. Skip reply generation to save Claude API calls.
  if (ticketStatus === 'pending') {
    return {
      ticket_id:      ticketId,
      subject,
      description,
      created_at:     createdAt,
      status:         'pending',
      requester_id:   requesterId,
      customer_email: email,
      category:       cls.category,
      action:         cls.action,
      confidence:     cls.confidence,
      reason:         cls.reason,
      order,
      draft_reply:    '',
      solved:         false,
    }
  }

  // ─── Partnership routing ──────────────────────────────────────────────────
  // If the ticket is a partnership request and NOT from a sage-femme,
  // forward the full message to Pauline. This happens before reply generation
  // since partnership tickets don't need a Claude draft.
  let partnershipEmailSent: boolean | undefined

  // Transfert auto désactivé si aucun destinataire n'est configuré pour la marque
  // (PARTNERSHIP_ROUTING = null). On ne touche alors PAS à partnershipEmailSent
  // (reste undefined) pour ne pas afficher le badge « échoué » dans le SAV.
  if (cls.category === 'partenariat' && PARTNERSHIP_ROUTING[brand] && !isSageFemme(subject, description)) {
    partnershipEmailSent = await sendPartnershipEmail(brand, ticketId, subject, description, email).catch((err) => {
      console.error(`[SAV] #${ticketId} partnership email error:`, err)
      return false
    })
  }

  // If the ticket requires a human decision, skip reply generation entirely.
  // The UI will show decision buttons; the reply is generated after the human chooses.
  // Brouillon déjà produit (process, decide, regenerate…) depuis le dernier message.
  if (reuse && reuse.latest.draft.trim()) {
    console.log(`[SAV] processOneTicket #${ticketId} — brouillon rechargé (${reuse.latest.kind})`)
    return {
      ticket_id:          ticketId,
      subject,
      description,
      created_at:         createdAt,
      status:             ticketStatus,
      requester_id:       requesterId,
      customer_email:     email,
      category:           cls.category,
      action:             cls.action,
      confidence:         cls.confidence,
      reason:             cls.reason,
      order,
      draft_reply:        reuse.latest.draft,
      solved:             reuse.latest.solved ?? false,
      situation_detectee: reuse.latest.situation_detectee ?? undefined,
      generation_id:      reuse.latest.id,
      reused:             true,
      ...(partnershipEmailSent !== undefined && { partnership_email_sent: partnershipEmailSent }),
    }
  }

  if (cls.needs_decision) {
    console.log(`[SAV] processOneTicket #${ticketId} — needs_decision: affichage des boutons de décision`)
    const generationId = reuse ? reuse.latest.id : await recordGeneration({
      brand, ticketRef: ticketId, kind: 'initial', status: 'blocked',
      blocked_question: 'Décision humaine requise avant de rédiger',
      classification, user_email: userEmail,
    })
    return {
      ticket_id:       ticketId,
      subject,
      description,
      created_at:      createdAt,
      status:          ticketStatus,
      requester_id:    requesterId,
      customer_email:  email,
      category:        cls.category,
      action:          cls.action,
      confidence:      cls.confidence,
      reason:          cls.reason,
      order,
      draft_reply:     '',
      solved:          false,
      needs_decision:  true,
      decision_options: cls.decision_options ?? [],
      generation_id:   generationId,
      reused:          !!reuse,
      ...(partnershipEmailSent !== undefined && { partnership_email_sent: partnershipEmailSent }),
    }
  }

  // Generate reply draft
  const reply = await generateReply(subject, description, cls.category, order, email, comments, undefined, brand)
  const generationId = await recordGeneration({
    brand, ticketRef: ticketId, kind: 'initial', trace: reply.trace,
    draft: reply.body, solved: reply.solved, situation_detectee: reply.situation_detectee,
    classification, user_email: userEmail,
  })

  return {
    ticket_id:      ticketId,
    subject,
    description,
    created_at:     createdAt,
    status:         ticketStatus,
    requester_id:   requesterId,
    customer_email: email,
    category:       cls.category,
    action:         cls.action,
    confidence:     cls.confidence,
    reason:         cls.reason,
    order,
    draft_reply:        reply.body,
    solved:             reply.solved,
    situation_detectee: reply.situation_detectee,
    generation_id:      generationId,
    ...(partnershipEmailSent !== undefined && { partnership_email_sent: partnershipEmailSent }),
  }
}

// ─── sendValidatedReply ───────────────────────────────────────────────────────
// Called after a human validates (or edits) the draft.
// action = 'escalate' → adds the escalade tag, no public reply
// action = 'auto_reply' → posts the reply + closes/opens the ticket

export async function sendValidatedReply(
  ticketId:   number,
  replyBody:  string,
  solved:     boolean,
  action:     ReplyAction,
  uploads:    string[] = [],
  brand: SavBrand = 'moom',
): Promise<void> {
  if (action === 'escalate') {
    await escalateTicket(ticketId, brand)
  } else {
    await postReply(ticketId, replyBody, solved, uploads, brand)
  }
}
