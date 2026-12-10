// Connexion OAuth Gmail du SAV Krom (boîte hello@krom-water.com).
//
// Avant : refresh token collé à la main dans KROM_GMAIL_REFRESH_TOKEN, sans moyen
// de le renouveler depuis Steero → « invalid_grant » dès que Google l'invalide
// (inactivité de 6 mois, app OAuth en mode Test = 7 jours, révocation…).
// Désormais : bouton « Reconnecter Gmail » (admins) → Google → callback → refresh
// token chiffré dans tenant_integrations (tenant 'krom', type 'gmail'), avec le
// même chiffrement AES-GCM que les autres secrets (TENANT_SECRETS_KEY).
// Repli sur KROM_GMAIL_REFRESH_TOKEN tant que la base est vide.
import { google } from 'googleapis'
import { getIntegration, saveIntegration } from '@/lib/tenant/integrations'

export const KROM_MAILBOX = 'hello@krom-water.com'
export const GMAIL_TENANT = 'krom'
export const GMAIL_INTEGRATION = 'gmail'

// Lire, envoyer, archiver (retirer INBOX) et marquer comme lu : gmail.modify
// couvre les trois. Pas d'accès aux paramètres du compte ni de suppression définitive.
export const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.modify']

export const CALLBACK_PATH = '/api/sav-krom/gmail/callback'
export const STATE_COOKIE = 'krom_gmail_oauth_state'

export function oauthClient(redirectUri?: string) {
  return new google.auth.OAuth2(process.env.KROM_GMAIL_CLIENT_ID, process.env.KROM_GMAIL_CLIENT_SECRET, redirectUri)
}

/** Refresh token courant : base (chiffré) d'abord, sinon variable d'environnement. */
export async function gmailRefreshToken(): Promise<{ token: string | null; source: 'db' | 'env' | 'none' }> {
  const integ = await getIntegration(GMAIL_TENANT, GMAIL_INTEGRATION)
  if (integ?.secret) return { token: integ.secret, source: 'db' }
  const env = process.env.KROM_GMAIL_REFRESH_TOKEN
  return env ? { token: env, source: 'env' } : { token: null, source: 'none' }
}

export async function saveGmailToken(refreshToken: string, email: string): Promise<string | null> {
  return saveIntegration(GMAIL_TENANT, GMAIL_INTEGRATION, {
    email, scopes: GMAIL_SCOPES, connected_at: new Date().toISOString(),
  }, refreshToken)
}

/** Google a refusé le refresh token (expiré, révoqué, mauvais client OAuth…). */
export function isInvalidGrant(err: unknown): boolean {
  const e = err as { message?: string; response?: { data?: { error?: string } } } | null
  return e?.response?.data?.error === 'invalid_grant' || /invalid_grant/i.test(e?.message ?? '')
}

export const RECONNECT_CODE = 'gmail_reconnect_required'

/** Corps + statut HTTP d'une erreur Gmail : invalid_grant → code de reconnexion. */
export function gmailErrorPayload(err: unknown): { status: number; body: { error: string; code?: string } } {
  if (isInvalidGrant(err)) {
    return { status: 503, body: { error: 'Connexion Gmail expirée', code: RECONNECT_CODE } }
  }
  return { status: 500, body: { error: err instanceof Error ? err.message : 'Unknown error' } }
}
