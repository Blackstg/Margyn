// GET /api/sav-krom/emails — liste les threads Gmail non traités (pas d'IA)

import { NextRequest, NextResponse } from 'next/server'
import { getRawThreadList } from '@/lib/sav-krom/orchestrator'
import { createAdminClient } from '@/lib/supabase'
import { savGuard } from '@/lib/sav/auth'
import { gmailErrorPayload } from '@/lib/sav-krom/gmailAuth'

export const dynamic = 'force-dynamic'

async function handle(req: NextRequest) {
  const denied = await savGuard(req, 'krom', 'read')
  if (denied) return denied
  try {
    // Check env vars first
    if (!process.env.KROM_GMAIL_CLIENT_ID || !process.env.KROM_GMAIL_CLIENT_SECRET || !process.env.KROM_GMAIL_REFRESH_TOKEN) {
      return NextResponse.json(
        { error: 'Variables d\'environnement Gmail manquantes (KROM_GMAIL_CLIENT_ID / KROM_GMAIL_CLIENT_SECRET / KROM_GMAIL_REFRESH_TOKEN)', threads: [] },
        { status: 500 }
      )
    }

    // Fetch Gmail threads + processed count in parallel for debug info
    const [threads, sbResult] = await Promise.allSettled([
      getRawThreadList(),
      createAdminClient().from('sav_krom_processed').select('thread_id', { count: 'exact', head: true }),
    ])

    if (threads.status === 'rejected') {
      throw threads.reason
    }

    const processedCount = sbResult.status === 'fulfilled' ? (sbResult.value.count ?? 0) : 0

    return NextResponse.json({
      threads: threads.value,
      count: threads.value.length,
      debug: { processed_in_db: processedCount },
    })
  } catch (err) {
    console.error('[SAV-Krom] getRawThreadList error:', err)
    // invalid_grant → 503 + code « gmail_reconnect_required » : la page affiche le
    // bandeau « Connexion Gmail expirée » au lieu de l'erreur brute.
    const { status, body } = gmailErrorPayload(err)
    return NextResponse.json({ ...body, threads: [] }, { status })
  }
}

export const GET  = handle
export const POST = handle
