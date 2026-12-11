// POST /api/sav-krom/decide
// Body: { thread_id, subject, body, category, sender_email, decision_key, decision_label }
// Generates a reply based on the human decision chosen in the decision panel.

import { NextRequest, NextResponse } from 'next/server'
import { generateReply } from '@/lib/sav-krom/classifier'
import type { KromCategory } from '@/lib/sav-krom/classifier'
import { getThreadMessages } from '@/lib/sav-krom/gmail'
import { kromOrderBlock } from '@/lib/sav-krom/orchestrator'
import { savAuth } from '@/lib/sav/auth'
import { recordGeneration } from '@/lib/sav/generations'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const auth = await savAuth(req, 'krom', 'read')
  if (auth instanceof NextResponse) return auth
  let body: {
    thread_id:      string
    subject:        string
    body:           string
    category:       KromCategory
    sender_email:   string
    decision_key:   string
    decision_label: string
  }

  try { body = await req.json() }
  catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }) }

  const { thread_id, subject, body: emailBody, category, sender_email, decision_label } = body

  if (!thread_id || !subject || !category || !sender_email || !decision_label) {
    return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
  }

  let messages = undefined
  try {
    messages = await getThreadMessages(thread_id)
    console.log(`[SAV-Krom] decide — ${thread_id}: ${messages.length} message(s) récupéré(s)`)
  } catch (err) {
    console.warn(`[SAV-Krom] decide — could not fetch messages for ${thread_id}:`, err)
  }

  try {
    const clientMsgs = (messages ?? []).filter(m => m.is_client)
    const lastMsg = clientMsgs[clientMsgs.length - 1]?.body ?? emailBody ?? ''
    const orderBlock = await kromOrderBlock(sender_email, lastMsg, subject)
    const result = await generateReply(subject, emailBody, category, sender_email, messages, decision_label, orderBlock)
    const generation_id = await recordGeneration({
      brand: 'krom', ticketRef: thread_id, kind: 'decide', trace: result.trace,
      draft: result.body, solved: result.solved, situation_detectee: result.situation_detectee,
      user_email: auth.email,
    })
    return NextResponse.json({ body: result.body, solved: result.solved, situation_detectee: result.situation_detectee, generation_id })
  } catch (err) {
    console.error('[SAV-Krom] decide error:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unknown error' },
      { status: 500 },
    )
  }
}
