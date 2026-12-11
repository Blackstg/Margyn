// ─── SAV Orchestrator — Krom Water ───────────────────────────────────────────
// Gmail-based, semi-auto mode (classify + draft, human validates before send).

import { getUnreadThreads, getThreadMessages, sendReply, markThreadRead, archiveThread, GmailMessage } from './gmail'
import { classifyEmail, generateReply } from './classifier'
import type { KromCategory, ReplyAction, KromDecisionOption } from './classifier'
import { createAdminClient } from '@/lib/supabase'
import { getOrderContext } from '@/lib/sav/shopify'
import { orderPromptBlock } from '@/lib/sav/orderPrompt'
import { shipmentLines } from '@/lib/sav/tracking'
import { recordGeneration, reusableGeneration, lastClientAt } from '@/lib/sav/generations'
import type { KromClassification } from './classifier'

// Commande Shopify Krom du client (n° cité dans le dernier message / le sujet,
// sinon e-mail de l'expéditeur) + suivi Steero, mis en forme pour le prompt.
// Krom n'avait aucune commande dans le prompt jusqu'ici.
export async function kromOrderBlock(senderEmail: string, lastMessage: string, subject: string): Promise<string> {
  const order = await getOrderContext(senderEmail, { lastMessage, subject }, 'krom').catch(err => {
    console.warn('[SAV-Krom] getOrderContext échoué:', err)
    return null
  })
  if (!order) return orderPromptBlock(null)
  const lines = await shipmentLines('krom', order.order_number, (order.fulfillments ?? []).map(f => f.tracking_number ?? '').filter(Boolean))
  return orderPromptBlock(order, lines)
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface RawEmailThread {
  thread_id:    string
  subject:      string
  sender_email: string
  sender_name:  string
  body:         string
  received_at:  string
  message_count: number
}

export interface ProcessedThread {
  thread_id:          string
  subject:            string
  sender_email:       string
  sender_name:        string
  body:               string
  received_at:        string
  message_count:      number
  category:           KromCategory
  action:             ReplyAction
  confidence:         number
  reason:             string
  draft_reply:        string
  solved:             boolean
  situation_detectee: string
  messages:           GmailMessage[]
  needs_decision?:    boolean
  decision_options?:  KromDecisionOption[]
  generation_id?:     string | null   // génération affichée (traçabilité, étape 2)
  reused?:            boolean         // brouillon rechargé depuis sav_generations
}

// ─── Processed threads tracking ──────────────────────────────────────────────

async function getProcessedMap(): Promise<Map<string, string>> {
  try {
    const sb = createAdminClient()
    const { data, error } = await sb
      .from('sav_krom_processed')
      .select('thread_id, processed_at')
    if (error) return new Map()
    const map = new Map<string, string>()
    for (const r of (data as { thread_id: string; processed_at: string | null }[])) {
      map.set(r.thread_id, r.processed_at ?? new Date().toISOString())
    }
    return map
  } catch {
    return new Map()
  }
}

// Renvoie le message d'erreur, ou null. La table a une colonne « status » (le code
// écrivait « action », qui n'existe pas → échec silencieux, table vide).
export async function markThreadProcessed(
  threadId: string,
  action:   'sent' | 'archived',
): Promise<string | null> {
  const { error } = await createAdminClient().from('sav_krom_processed').upsert(
    { thread_id: threadId, status: action, processed_at: new Date().toISOString() },
    { onConflict: 'thread_id' },
  )
  if (error) {
    console.error(`[SAV-Krom] markThreadProcessed ${threadId} échoué : ${error.message}`)
    return `Mail envoyé mais non marqué comme traité : ${error.message}`
  }
  return null
}

// ─── Raw thread list (fast, no AI) ───────────────────────────────────────────

export async function getRawThreadList(): Promise<RawEmailThread[]> {
  const [threads, processedMap] = await Promise.all([getUnreadThreads(), getProcessedMap()])

  // Re-show a thread if it received a new message after our last action
  // (client replied to our response — needs attention again)
  const fresh = threads.filter(t => {
    const processedAt = processedMap.get(t.thread_id)
    if (!processedAt) return true
    return new Date(t.received_at) > new Date(processedAt)
  })

  console.log(
    `[SAV-Krom] getRawThreadList: ${threads.length} Gmail, ${processedMap.size} traités, ${fresh.length} à afficher`
  )

  return fresh.map(t => ({
    thread_id:     t.thread_id,
    subject:       t.subject,
    sender_email:  t.sender_email,
    sender_name:   t.sender_name,
    body:          t.body,
    received_at:   t.received_at,
    message_count: t.message_count,
  }))
}

// ─── Process one thread (classify + generate draft) ───────────────────────────

export async function processOneThread(
  threadId:    string,
  subject:     string,
  body:        string,
  senderEmail: string,
  senderName:  string,
  receivedAt:  string,
  messageCount: number,
  opts: { regenerate?: boolean; userEmail?: string | null } = {},
): Promise<ProcessedThread> {
  // Fetch full thread messages for context
  let threadOk = true
  const messages = await getThreadMessages(threadId).catch(() => { threadOk = false; return [] as GmailMessage[] })
  console.log(`[SAV-Krom] processOneThread ${threadId} — ${messages.length} message(s)`)

  // Last client message body for classification
  const lastClientBody = (() => {
    const clientMsgs = messages.filter(m => m.is_client)
    return clientMsgs[clientMsgs.length - 1]?.body ?? body
  })()

  // Génération déjà faite depuis le dernier message du client → on la recharge
  // (sauf « Régénérer » explicite, ou fil Gmail indisponible).
  const reuse = !opts.regenerate && threadOk
    ? await reusableGeneration('krom', threadId, lastClientAt(messages))
    : null

  // Classify first
  const classification: KromClassification = reuse
    ? (reuse.classification as unknown as KromClassification)
    : await classifyEmail(subject, lastClientBody)
  const clsRecord = {
    category: classification.category, action: classification.action,
    confidence: classification.confidence, reason: classification.reason,
    needs_decision: classification.needs_decision ?? false, decision_options: classification.decision_options ?? [],
  }

  if (reuse && reuse.latest.draft.trim()) {
    console.log(`[SAV-Krom] processOneThread ${threadId} — brouillon rechargé (${reuse.latest.kind})`)
    return {
      thread_id:          threadId,
      subject,
      sender_email:       senderEmail,
      sender_name:        senderName,
      body,
      received_at:        receivedAt,
      message_count:      messageCount,
      category:           classification.category,
      action:             classification.action,
      confidence:         classification.confidence,
      reason:             classification.reason,
      draft_reply:        reuse.latest.draft,
      solved:             reuse.latest.solved ?? false,
      situation_detectee: reuse.latest.situation_detectee ?? '',
      messages,
      generation_id:      reuse.latest.id,
      reused:             true,
    }
  }

  // If a human decision is required, skip reply generation — the UI will show decision buttons
  if (classification.needs_decision) {
    console.log(`[SAV-Krom] processOneThread ${threadId} — needs_decision: affichage des boutons de décision`)
    const generationId = reuse ? reuse.latest.id : await recordGeneration({
      brand: 'krom', ticketRef: threadId, kind: opts.regenerate ? 'regenerate' : 'initial', status: 'blocked',
      blocked_question: 'Décision humaine requise avant de rédiger',
      classification: clsRecord, user_email: opts.userEmail ?? null,
    })
    return {
      thread_id:         threadId,
      subject,
      sender_email:      senderEmail,
      sender_name:       senderName,
      body,
      received_at:       receivedAt,
      message_count:     messageCount,
      category:          classification.category,
      action:            classification.action,
      confidence:        classification.confidence,
      reason:            classification.reason,
      draft_reply:       '',
      solved:            false,
      situation_detectee: '',
      messages,
      needs_decision:    true,
      decision_options:  classification.decision_options ?? [],
      generation_id:     generationId,
      reused:            !!reuse,
    }
  }

  // Generate reply draft (avec la commande Shopify Krom)
  const orderBlock = await kromOrderBlock(senderEmail, lastClientBody, subject)
  const finalReply = await generateReply(subject, body, classification.category, senderEmail, messages, undefined, orderBlock)
  const generationId = await recordGeneration({
    brand: 'krom', ticketRef: threadId, kind: opts.regenerate ? 'regenerate' : 'initial', trace: finalReply.trace,
    draft: finalReply.body, solved: finalReply.solved, situation_detectee: finalReply.situation_detectee,
    classification: clsRecord, user_email: opts.userEmail ?? null,
  })

  return {
    thread_id:          threadId,
    subject,
    sender_email:       senderEmail,
    sender_name:        senderName,
    body,
    received_at:        receivedAt,
    message_count:      messageCount,
    category:           classification.category,
    action:             classification.action,
    confidence:         classification.confidence,
    reason:             classification.reason,
    draft_reply:        finalReply.body,
    solved:             finalReply.solved,
    situation_detectee: finalReply.situation_detectee,
    messages,
    generation_id:      generationId,
  }
}

// ─── Send validated reply ─────────────────────────────────────────────────────

export async function sendValidatedReply(
  threadId:    string,
  toEmail:     string,
  subject:     string,
  replyBody:   string,
): Promise<void> {
  await sendReply(threadId, toEmail, subject, replyBody)
  await archiveThread(threadId)  // archive from inbox after sending
}

// ─── Log action ───────────────────────────────────────────────────────────────

export async function logKromAction(payload: {
  thread_id:         string
  action:            'sent' | 'archived'
  was_modified?:     boolean | null
  category?:         string | null
  confidence?:       number | null
  time_to_action_ms?: number | null
  generation_id?:    string | null
  final_text?:       string | null
  modification_ratio?: number | null
  user_email?:       string | null
}): Promise<void> {
  try {
    const sb = createAdminClient()
    await sb.from('sav_krom_actions').insert(payload)
  } catch (err) {
    console.warn('[SAV-Krom] logKromAction error:', err)
  }
}

export { archiveThread, markThreadRead }
