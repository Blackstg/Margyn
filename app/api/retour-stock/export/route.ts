// Export CSV de la vue « par demande » filtrée (statut + recherche). Auth : marque + feature.
import { NextRequest, NextResponse } from 'next/server'
import { loadBisData } from '@/lib/bis/data'
import { hasBisAccess } from '@/lib/bis/access'
import { STATUS_LABEL, type BisStatus } from '@/lib/bis/status'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v)
  return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export async function GET(req: NextRequest) {
  const brand = req.nextUrl.searchParams.get('brand') ?? 'moom'
  if (!(await hasBisAccess(req, brand))) return NextResponse.json({ error: 'Non autorisé' }, { status: 403 })
  const periodDays = Math.max(1, Math.min(365, Number(req.nextUrl.searchParams.get('period') ?? '30') || 30))
  const status = req.nextUrl.searchParams.get('status') ?? ''
  const q = (req.nextUrl.searchParams.get('q') ?? '').trim().toLowerCase()

  const { requests } = await loadBisData(brand, { periodDays })
  const filtered = requests.filter(r =>
    (!status || r.status === status) &&
    (!q || (r.email ?? '').toLowerCase().includes(q) || (r.product_name ?? '').toLowerCase().includes(q) || (r.variant_name ?? '').toLowerCase().includes(q)))

  const header = ['Produit', 'Coloris', 'E-mail', 'Date de la demande', 'Statut', 'Date e-mail', 'Commande liée', 'Montant commande']
  const lines = [header.join(';')]
  for (const r of filtered) {
    lines.push([
      r.product_name, r.variant_name, r.email, r.requested_at,
      STATUS_LABEL[r.status as BisStatus] + (r.ambiguous ? ' (ambigu)' : ''),
      r.emailed_at ?? '', r.order_name ?? '', r.order_value ?? '',
    ].map(csvCell).join(';'))
  }
  const csv = '﻿' + lines.join('\n')   // BOM pour Excel (accents)
  return new NextResponse(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="retour-en-stock-${brand}.csv"`,
      'Cache-Control': 'no-store',
    },
  })
}
