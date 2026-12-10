// Contrôle d'accès serveur pour les routes « Retour en stock » (données = e-mails clients).
// Réservé aux utilisateurs connectés ayant la marque ET la feature retour-stock.
import type { NextRequest } from 'next/server'
import { createServerClient } from '@supabase/auth-helpers-nextjs'
import { effectiveBrands, effectiveFeatures } from '@/lib/access'

export async function hasBisAccess(req: NextRequest, brand: string): Promise<boolean> {
  try {
    const sb = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { cookies: { getAll() { return req.cookies.getAll() }, setAll() {} } })
    const { data: { user } } = await sb.auth.getUser()
    if (!user) return false
    const role = user.user_metadata?.role as string | undefined
    const brands = effectiveBrands(role, user.user_metadata?.brands as string[] | null)
    if (!(brands as string[]).includes(brand)) return false
    const feats = effectiveFeatures(role, user.user_metadata?.features as string[] | null)
    return feats === 'all' || (feats as string[]).includes('retour-stock')
  } catch {
    return false
  }
}

export function cronAuthorized(req: NextRequest): boolean {
  const h = req.headers.get('authorization') ?? ''
  const t = h.startsWith('Bearer ') ? h.slice(7) : h
  return (!!process.env.CRON_SECRET && t === process.env.CRON_SECRET) || req.headers.get('x-vercel-cron') === '1'
}
