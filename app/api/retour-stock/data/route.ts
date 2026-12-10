// Données de la page Retour en stock (lecture seule du cache). Auth : marque + feature.
import { NextRequest, NextResponse } from 'next/server'
import { loadBisData } from '@/lib/bis/data'
import { hasBisAccess } from '@/lib/bis/access'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(req: NextRequest) {
  const brand = req.nextUrl.searchParams.get('brand') ?? 'moom'
  if (!(await hasBisAccess(req, brand))) return NextResponse.json({ error: 'Non autorisé' }, { status: 403 })
  const periodDays = Math.max(1, Math.min(365, Number(req.nextUrl.searchParams.get('period') ?? '30') || 30))
  try {
    const data = await loadBisData(brand, { periodDays })
    return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
