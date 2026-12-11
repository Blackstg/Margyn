// POST /api/sav-krom/send — envoie la réponse validée par email (Gmail)

import { NextRequest, NextResponse } from 'next/server'
import { sendValidatedReply, markThreadProcessed, logKromAction } from '@/lib/sav-krom/orchestrator'
import { savAuth } from '@/lib/sav/auth'
import { sentMetrics } from '@/lib/sav/generations'
import { gmailErrorPayload } from '@/lib/sav-krom/gmailAuth'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const auth = await savAuth(req, 'krom', 'write')
  if (auth instanceof NextResponse) return auth
  let body: {
    thread_id:         string
    to_email:          string
    subject:           string
    reply_body:        string
    was_modified?:     boolean
    category?:         string
    confidence?:       number
    time_to_action_ms?: number
    generation_id?:    string | null   // génération affichée au moment de l'envoi
  }

  try { body = await req.json() }
  catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }

  const { thread_id, to_email, subject, reply_body } = body
  if (!thread_id || !to_email || !reply_body) {
    return NextResponse.json({ error: 'thread_id, to_email, reply_body required' }, { status: 400 })
  }

  try {
    await sendValidatedReply(thread_id, to_email, subject ?? '(sans objet)', reply_body)
    // Ampleur de modification calculée ici, par rapport à la génération affichée.
    const m = await sentMetrics('krom', thread_id, body.generation_id, reply_body, auth.name)
    const [warning] = await Promise.all([
      markThreadProcessed(thread_id, 'sent'),
      logKromAction({
        thread_id,
        action:            'sent',
        was_modified:      m.was_modified,
        modification_ratio: m.modification_ratio,
        generation_id:     m.generation_id,
        final_text:        reply_body,
        user_email:        auth.email || null,
        category:          body.category ?? null,
        confidence:        body.confidence ?? null,
        time_to_action_ms: body.time_to_action_ms ?? null,
      }),
    ])
    return NextResponse.json(warning ? { ok: true, warning } : { ok: true })
  } catch (err) {
    console.error('[SAV-Krom] send error:', err)
    const { status, body } = gmailErrorPayload(err)
    return NextResponse.json(body, { status })
  }
}
