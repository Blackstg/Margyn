// GET /api/sav-krom/gmail/callback — retour de Google après « Reconnecter Gmail ».
// Vérifie la session admin et le state, échange le code, contrôle que la boîte
// connectée est bien hello@krom-water.com, puis range le refresh token chiffré.
import { NextRequest, NextResponse } from 'next/server'
import { google } from 'googleapis'
import { savAuth } from '@/lib/sav/auth'
import { CALLBACK_PATH, KROM_MAILBOX, STATE_COOKIE, oauthClient, saveGmailToken } from '@/lib/sav-krom/gmailAuth'

export const dynamic = 'force-dynamic'

function back(req: NextRequest, result: string, reason?: string) {
  const url = new URL('/krom/sav-krom', req.nextUrl.origin)
  url.searchParams.set('gmail', result)
  if (reason) url.searchParams.set('reason', reason.slice(0, 200))
  const res = NextResponse.redirect(url)
  res.cookies.set(STATE_COOKIE, '', { path: '/api/sav-krom/gmail', maxAge: 0 })
  return res
}

export async function GET(req: NextRequest) {
  const auth = await savAuth(req, 'krom', 'admin')
  if (auth instanceof NextResponse) return auth

  const p = req.nextUrl.searchParams
  if (p.get('error')) return back(req, 'error', `Google : ${p.get('error')}`)
  const state = p.get('state')
  if (!state || state !== req.cookies.get(STATE_COOKIE)?.value) return back(req, 'error', 'Session de connexion expirée, recommence')
  const code = p.get('code')
  if (!code) return back(req, 'error', 'Code Google manquant')

  try {
    const client = oauthClient(`${req.nextUrl.origin}${CALLBACK_PATH}`)
    const { tokens } = await client.getToken(code)
    if (!tokens.refresh_token) return back(req, 'error', 'Google n\'a pas renvoyé de refresh token')
    client.setCredentials(tokens)

    // La boîte autorisée doit être celle du SAV (pas la boîte perso de l'admin).
    const profile = await google.gmail({ version: 'v1', auth: client }).users.getProfile({ userId: 'me' })
    const email = (profile.data.emailAddress ?? '').toLowerCase()
    if (email !== KROM_MAILBOX) {
      await client.revokeToken(tokens.refresh_token).catch(() => {})
      return back(req, 'error', `Mauvaise boîte connectée (${email || 'inconnue'}) : connecte ${KROM_MAILBOX}`)
    }

    const err = await saveGmailToken(tokens.refresh_token, email)
    if (err) return back(req, 'error', `Enregistrement impossible : ${err}`)
    console.log(`[SAV-Krom] Gmail reconnecté (${email}) par ${auth.email}`)
    return back(req, 'connected')
  } catch (e) {
    console.error('[SAV-Krom] callback Gmail échoué:', e)
    return back(req, 'error', e instanceof Error ? e.message : 'Erreur inconnue')
  }
}
