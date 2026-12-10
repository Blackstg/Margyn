// Contrôle d'accès des routes API SAV (/api/sav/*, /api/sav-krom/*).
//
// Le middleware laisse passer /api/* sans vérifier la session : chaque route SAV
// doit donc s'authentifier elle-même. Même mécanisme que le reste de Steero :
// session Supabase (cookies) + user_metadata (role / brands / features) via
// lib/access.ts.
//
// Niveaux :
//   read  — tout utilisateur connecté ayant la marque ET la fonctionnalité SAV
//           (sav pour Mōom/Bowa, sav-krom pour Krom) : lecture, génération IA
//   write — idem + rôle admin ou sav : tout ce qui écrit (envoi au client,
//           archive, transfert, règles, attribution, balises, pièces jointes)
//   admin — admin uniquement (métriques Qualité, import d'historique manuel)
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@supabase/auth-helpers-nextjs'
import { effectiveBrands, effectiveFeatures, isAdminRole } from '@/lib/access'

export type SavLevel = 'read' | 'write' | 'admin'
export type SavAuthBrand = 'moom' | 'bowa' | 'krom'

export interface SavUser {
  id:    string
  email: string
  name:  string
  role:  string
}

// Rôles autorisés à écrire (envoyer au client, modifier les règles…).
const WRITE_ROLES = new Set(['admin', 'sav'])

const json = (status: number, error: string) => NextResponse.json({ error }, { status })

/**
 * Vérifie la session et les droits. Renvoie l'utilisateur, ou la réponse
 * d'erreur (401 sans session, 403 sans droit) à retourner telle quelle.
 */
export async function savAuth(req: NextRequest, brand: SavAuthBrand, level: SavLevel = 'read'): Promise<SavUser | NextResponse> {
  let user: { id: string; email?: string; user_metadata?: Record<string, unknown> } | null = null
  try {
    const sb = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      cookies: { getAll() { return req.cookies.getAll() }, setAll() {} },
    })
    user = (await sb.auth.getUser()).data.user
  } catch { user = null }
  if (!user) return json(401, 'Non authentifié')

  const m = user.user_metadata ?? {}
  const rawRole = (m.role as string | undefined) ?? null
  const role = isAdminRole(rawRole) ? 'admin' : rawRole!
  const brands = effectiveBrands(rawRole, (m.brands as string[] | undefined) ?? null) as string[]
  if (!brands.includes(brand)) return json(403, 'Accès refusé à cette marque')

  const feature = brand === 'krom' ? 'sav-krom' : 'sav'
  const feats = effectiveFeatures(rawRole, (m.features as string[] | undefined) ?? null)
  if (feats !== 'all' && !feats.includes(feature)) return json(403, 'Accès SAV non autorisé')

  if (level === 'write' && !WRITE_ROLES.has(role)) return json(403, 'Action réservée aux agents SAV')
  if (level === 'admin' && role !== 'admin') return json(403, 'Action réservée aux administrateurs')

  return {
    id:    user.id,
    email: user.email ?? '',
    name:  (((m.full_name ?? m.name ?? '') as string) || '').trim(),
    role,
  }
}

/** Raccourci : renvoie la réponse d'erreur, ou null si l'accès est accordé. */
export async function savGuard(req: NextRequest, brand: SavAuthBrand, level: SavLevel = 'read'): Promise<NextResponse | null> {
  const r = await savAuth(req, brand, level)
  return r instanceof NextResponse ? r : null
}

/** Appel planifié Vercel (Authorization: Bearer CRON_SECRET). Fermé si le secret n'est pas défini. */
export function isCronRequest(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET
  return !!secret && req.headers.get('authorization') === `Bearer ${secret}`
}
