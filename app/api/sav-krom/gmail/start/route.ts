// GET /api/sav-krom/gmail/start            → redirige vers Google (admins uniquement)
// GET /api/sav-krom/gmail/start?status=1   → état de la connexion (source, boîte, date)
import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { savAuth } from '@/lib/sav/auth'
import { getIntegration } from '@/lib/tenant/integrations'
import { CALLBACK_PATH, GMAIL_INTEGRATION, GMAIL_SCOPES, GMAIL_TENANT, KROM_MAILBOX, STATE_COOKIE, gmailRefreshToken, oauthClient } from '@/lib/sav-krom/gmailAuth'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.get('status')) {
    const auth = await savAuth(req, 'krom', 'read')
    if (auth instanceof NextResponse) return auth
    const { source } = await gmailRefreshToken()
    const integ = await getIntegration(GMAIL_TENANT, GMAIL_INTEGRATION)
    return NextResponse.json({
      source,                                   // 'db' | 'env' | 'none'
      email:        (integ?.config?.email as string | undefined) ?? null,
      connected_at: (integ?.config?.connected_at as string | undefined) ?? null,
      can_reconnect: auth.role === 'admin',
    })
  }

  // Réservé aux admins (la connexion donne accès à toute la boîte hello@).
  const auth = await savAuth(req, 'krom', 'admin')
  if (auth instanceof NextResponse) return auth
  if (!process.env.KROM_GMAIL_CLIENT_ID || !process.env.KROM_GMAIL_CLIENT_SECRET) {
    return NextResponse.json({ error: 'KROM_GMAIL_CLIENT_ID / KROM_GMAIL_CLIENT_SECRET manquants' }, { status: 500 })
  }

  const state = crypto.randomBytes(24).toString('base64url')
  const url = oauthClient(`${req.nextUrl.origin}${CALLBACK_PATH}`).generateAuthUrl({
    access_type: 'offline',
    prompt:      'consent',          // force Google à renvoyer un refresh token
    scope:       GMAIL_SCOPES,
    state,
    login_hint:  KROM_MAILBOX,
    include_granted_scopes: false,
  })
  const res = NextResponse.redirect(url)
  res.cookies.set(STATE_COOKIE, state, { httpOnly: true, secure: true, sameSite: 'lax', path: '/api/sav-krom/gmail', maxAge: 600 })
  return res
}
