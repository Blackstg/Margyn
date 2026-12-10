// POST /api/sav/import-history
// Fetches solved Zendesk tickets (1 page = ~100 tickets), extracts Q/A pairs, saves to Supabase.
// Call repeatedly until { done: true }.
// batch=1 page × ~100 tickets × ~0.15s/comment = ~15s → fits in 60s Vercel Hobby limit.

import { NextRequest, NextResponse } from 'next/server'
import { importHistoryBatch } from '@/lib/sav/history'
import { isCronRequest, savGuard } from '@/lib/sav/auth'
import { savBrandFromRequest } from '@/lib/sav/brand'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

// Cron Vercel (Bearer CRON_SECRET) ou admin connecté (bouton « Importer » du SAV).
async function guard(req: NextRequest) {
  if (isCronRequest(req)) return null
  return savGuard(req, savBrandFromRequest(req), 'admin')
}

async function runBatch(batchSize: number, brand: 'moom' | 'bowa') {
  const result = await importHistoryBatch(batchSize, brand)
  return NextResponse.json(result)
}

export async function GET(req: NextRequest) {
  const denied = await guard(req)
  if (denied) return denied
  const batch = parseInt(req.nextUrl.searchParams.get('batch') ?? '1', 10)
  const brand = req.nextUrl.searchParams.get('brand') === 'bowa' ? 'bowa' : 'moom'
  try { return await runBatch(batch, brand) }
  catch (err) {
    console.error('[SAV] importHistoryBatch error:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

export async function POST(req: NextRequest) {
  const denied = await guard(req)
  if (denied) return denied
  const body = await req.json().catch(() => ({}))
  const batch = parseInt(body?.batch ?? '1', 10)
  const brand = body?.brand === 'bowa' ? 'bowa' : 'moom'
  try { return await runBatch(batch, brand) }
  catch (err) {
    console.error('[SAV] importHistoryBatch error:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
