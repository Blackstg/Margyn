// POST /api/sav/improve
// Body: { current_draft: string }
// Asks Claude to improve the formulation of the current draft while keeping the same content.

import { NextRequest, NextResponse } from 'next/server'
import Anthropic from '@anthropic-ai/sdk'
import { savAuth } from '@/lib/sav/auth'
import { recordGeneration, usageOf } from '@/lib/sav/generations'
import { savBrandFromRequest } from '@/lib/sav/brand'

export const dynamic = 'force-dynamic'

const client = new Anthropic()
const MODEL = 'claude-sonnet-4-6'

export async function POST(req: NextRequest) {
  const auth = await savAuth(req, savBrandFromRequest(req), 'read')
  if (auth instanceof NextResponse) return auth
  // ticket_ref + parent_generation_id : pour tracer l'amélioration (facultatifs).
  let body: { current_draft: string; ticket_ref?: string | number; parent_generation_id?: string }

  try { body = await req.json() }
  catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }) }

  const { current_draft } = body
  if (!current_draft?.trim()) {
    return NextResponse.json({ error: 'current_draft is required' }, { status: 400 })
  }

  const prompt = `Voici une réponse rédigée par un agent du service client d'une marque e-commerce française.

Améliore la formulation : corrige les fautes d'orthographe et de grammaire, rends le texte plus chaleureux et professionnel, améliore la fluidité des phrases — tout en conservant EXACTEMENT le même sens, les mêmes informations et la même structure générale.

Ne pas ajouter d'informations que tu ne connais pas. Ne pas supprimer d'informations existantes. Ne pas changer le ton général (rester professionnel et humain).

Réponse originale :
${current_draft}

Réponds UNIQUEMENT avec la réponse améliorée, sans explication, sans markdown, sans backticks.`

  try {
    const msg = await client.messages.create({
      model:      MODEL,
      max_tokens: 1500,
      messages:   [{ role: 'user', content: prompt }],
    })

    const improved = (msg.content[0] as { type: string; text: string }).text.trim()
    const ref = body.ticket_ref != null ? String(body.ticket_ref).trim() : ''
    const generation_id = ref ? await recordGeneration({
      brand: savBrandFromRequest(req), ticketRef: ref, kind: 'improve', parent_id: body.parent_generation_id ?? null,
      trace: { model: MODEL, input: { current_draft }, ...usageOf(msg) },
      draft: improved, user_email: auth.email,
    }) : null
    return NextResponse.json({ body: improved, generation_id })
  } catch (err) {
    console.error('[SAV] improve error:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unknown error' },
      { status: 500 },
    )
  }
}
