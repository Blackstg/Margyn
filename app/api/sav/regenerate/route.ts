// POST /api/sav/regenerate
// Body: { subject, description, category, order, customer_email, ticket_id, requester_id, instruction? }
// Re-runs generateReply() with fresh rules from DB and the full conversation thread.
// instruction : consigne libre de l'agent (« on rembourse, ton plus court… ») que
// Claude applique strictement.

import { NextRequest, NextResponse } from 'next/server'
import { generateReply } from '@/lib/sav/classifier'
import { savBrandFromRequest } from '@/lib/sav/brand'
import type { TicketCategory } from '@/lib/sav/classifier'
import type { MoomOrder } from '@/lib/sav/shopify'
import { getTicketComments } from '@/lib/sav/zendesk'
import { savAuth } from '@/lib/sav/auth'
import { recordGeneration } from '@/lib/sav/generations'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const auth = await savAuth(req, savBrandFromRequest(req), 'read')
  if (auth instanceof NextResponse) return auth
  let body: {
    subject:        string
    description:    string
    category:       TicketCategory
    order:          MoomOrder | null
    customer_email: string
    ticket_id?:     number
    requester_id?:  number
    instruction?:   string
  }

  try { body = await req.json() }
  catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }) }

  const { subject, description, category, order, customer_email, ticket_id, requester_id } = body
  const instruction = body.instruction?.trim().slice(0, 2000) || undefined

  if (!subject || !description || !category || !customer_email) {
    return NextResponse.json({ error: 'subject, description, category and customer_email are required' }, { status: 400 })
  }

  // Fetch the full conversation thread so Claude can answer the last client message
  let comments = undefined
  if (ticket_id) {
    try {
      comments = await getTicketComments(ticket_id, requester_id ?? 0, savBrandFromRequest(req))
      console.log(`[SAV] regenerate — #${ticket_id}: ${comments.length} commentaire(s) récupéré(s)`)
    } catch (err) {
      console.warn(`[SAV] regenerate — could not fetch comments for #${ticket_id}:`, err)
    }
  }

  try {
    const brand = savBrandFromRequest(req)
    const result = await generateReply(subject, description, category, order ?? null, customer_email, comments, instruction, brand)
    const generation_id = ticket_id ? await recordGeneration({
      brand, ticketRef: ticket_id, kind: 'regenerate', trace: result.trace,
      draft: result.body, solved: result.solved, situation_detectee: result.situation_detectee,
      user_email: auth.email,
    }) : null
    return NextResponse.json({ body: result.body, solved: result.solved, generation_id })
  } catch (err) {
    console.error('[SAV] regenerate error:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
