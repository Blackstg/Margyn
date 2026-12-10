// Synchro Klaviyo → cache Supabase (Retour en stock).
//   POST ?brand=moom        → déclenchée depuis la page (utilisateur autorisé)
//   GET                      → cron Vercel (CRON_SECRET) : synchronise moom
import { NextRequest, NextResponse } from 'next/server'
import { syncBackInStock } from '@/lib/bis/sync'
import { hasBisAccess, cronAuthorized } from '@/lib/bis/access'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const CRON_BRANDS = ['moom']

export async function GET(req: NextRequest) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 })
  const out: unknown[] = []
  for (const brand of CRON_BRANDS) {
    try { out.push(await syncBackInStock(brand)) } catch (e) { out.push({ brand, error: (e as Error).message }) }
  }
  return NextResponse.json({ ok: true, results: out })
}

export async function POST(req: NextRequest) {
  const brand = req.nextUrl.searchParams.get('brand') ?? 'moom'
  if (!(await hasBisAccess(req, brand))) return NextResponse.json({ error: 'Non autorisé' }, { status: 403 })
  try {
    return NextResponse.json({ ok: true, result: await syncBackInStock(brand) })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
