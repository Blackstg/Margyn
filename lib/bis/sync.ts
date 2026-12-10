// Synchro « Retour en stock » : tire les événements Klaviyo et remplit le cache Supabase.
// SERVER ONLY. Incrémental (depuis la dernière synchro) ; inscriptions = tout l'historique,
// e-mails/commandes seulement à partir de la date de création du flow (creds.startDate).
import { createAdminClient } from '@/lib/supabase'
import { klaviyoCreds } from '@/lib/tenant/integrations'
import { resolveMetricIds, iterEvents } from '@/lib/klaviyo/client'

const str = (v: unknown): string | null => (v == null ? null : String(v))
const num = (v: unknown): number | null => { const n = Number(v); return Number.isFinite(n) ? n : null }

function maxIso(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null
  if (!b) return a
  return new Date(a).getTime() >= new Date(b).getTime() ? a : b
}

// Recule d'une marge pour rattraper les événements arrivés en retard (ordre d'ingestion).
function withOverlap(iso: string | null | undefined, hours = 6): string | undefined {
  if (!iso) return undefined
  return new Date(new Date(iso).getTime() - hours * 3600_000).toISOString()
}

type Meta = { last_signup_at: string | null; last_event_at: string | null }

export async function syncBackInStock(brand: string): Promise<{
  brand: string; requests: number; emails: number; orders: number; lastSyncedAt: string
}> {
  const creds = await klaviyoCreds(brand)
  if (!creds.apiKey) throw new Error(`Clé Klaviyo manquante pour ${brand} (KLAVIYO_${brand.toUpperCase()}_API_KEY)`)
  if (!creds.bisMetricId || !creds.flowId) throw new Error(`Config Klaviyo incomplète pour ${brand}`)
  const db = createAdminClient()

  const { data: metaRow } = await db.from('bis_sync_meta').select('last_signup_at,last_event_at').eq('brand', brand).maybeSingle()
  const meta = (metaRow as Meta | null) ?? { last_signup_at: null, last_event_at: null }

  const ids = await resolveMetricIds(creds.apiKey)
  const emailStart = maxIso(creds.startDate ? `${creds.startDate}T00:00:00Z` : null, withOverlap(meta.last_event_at) ?? null) ?? undefined

  // ── 1) Inscriptions (tout l'historique ; incrémental via last_signup_at) ───────
  const reqRows: Record<string, unknown>[] = []
  let maxSignup = meta.last_signup_at
  for await (const e of iterEvents(creds.apiKey, { metricId: creds.bisMetricId, since: withOverlap(meta.last_signup_at), include: ['profile'], pageSize: 1000 })) {
    const p = e.properties
    reqRows.push({
      brand, event_id: e.id, profile_id: e.profile?.id ?? null, email: e.profile?.email ?? null,
      product_id: str(p.ProductID), product_name: str(p.ProductName),
      variant_id: str(p.VariantId), variant_name: str(p.VariantName),
      sku: str(p.SKU), price: num(p.Price),
      channels: Array.isArray(p.Channels) ? (p.Channels as unknown[]).map(String) : null,
      requested_at: e.datetime,
    })
    maxSignup = maxIso(maxSignup, e.datetime)
  }

  // ── 2) E-mails du flow (received/opened/clicked) depuis la création du flow ─────
  const emailRows: Record<string, unknown>[] = []
  let maxEvent = meta.last_event_at
  const emailMetrics: Array<[string | undefined, 'received' | 'opened' | 'clicked']> = [
    [ids.received, 'received'], [ids.opened, 'opened'], [ids.clicked, 'clicked'],
  ]
  for (const [metricId, kind] of emailMetrics) {
    if (!metricId) continue
    for await (const e of iterEvents(creds.apiKey, { metricId, since: emailStart, include: ['profile'], pageSize: 1000 })) {
      if (str(e.properties.$flow) !== creds.flowId) continue   // seulement le flow Retour en stock
      emailRows.push({
        brand, event_id: e.id, profile_id: e.profile?.id ?? null, email: e.profile?.email ?? null,
        kind, flow_id: str(e.properties.$flow), message_id: str(e.properties.$message), occurred_at: e.datetime,
      })
      maxEvent = maxIso(maxEvent, e.datetime)
    }
  }

  // ── 3) Commandes (Placed Order) depuis la création du flow, limitées aux profils demandeurs ─
  const bisProfiles = new Set<string>()
  { const { data } = await db.from('bis_requests').select('profile_id').eq('brand', brand)
    for (const r of (data ?? []) as { profile_id: string | null }[]) if (r.profile_id) bisProfiles.add(r.profile_id) }
  for (const r of reqRows) if (r.profile_id) bisProfiles.add(r.profile_id as string)

  const orderRows: Record<string, unknown>[] = []
  if (ids.placedOrder) {
    for await (const e of iterEvents(creds.apiKey, { metricId: ids.placedOrder, since: emailStart, include: ['profile', 'attributions'], pageSize: 500 })) {
      const pid = e.profile?.id
      if (!pid || !bisProfiles.has(pid)) continue                 // seulement les demandeurs BIS
      const extra = (e.properties.$extra as Record<string, unknown> | undefined) ?? {}
      const lineItems = (extra.line_items as Array<Record<string, unknown>> | undefined) ?? []
      const variants = lineItems.map(li => ({ variant_id: str(li.variant_id), variant_name: str(li.variant_title), sku: str(li.sku) })).filter(v => v.variant_id)
      orderRows.push({
        brand, event_id: e.id, profile_id: pid, email: e.profile?.email ?? null,
        order_name: str(extra.name) ?? str(e.properties.$event_id),
        value: num(e.properties.$value), currency: str(e.properties.$currency_code) ?? 'EUR',
        attributed_flow: null,                                    // attribution résolue plus tard si besoin (relation attributions)
        variants, occurred_at: e.datetime,
      })
      maxEvent = maxIso(maxEvent, e.datetime)
    }
  }

  // ── Upserts (par lots) ────────────────────────────────────────────────────────
  const chunk = async (table: string, rows: Record<string, unknown>[]) => {
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await db.from(table).upsert(rows.slice(i, i + 500), { onConflict: 'brand,event_id' })
      if (error) throw new Error(`${table}: ${error.message}`)
    }
  }
  await chunk('bis_requests', reqRows)
  await chunk('bis_email_events', emailRows)
  await chunk('bis_orders', orderRows)

  const lastSyncedAt = new Date().toISOString()
  await db.from('bis_sync_meta').upsert({
    brand, last_synced_at: lastSyncedAt, last_signup_at: maxSignup, last_event_at: maxEvent,
    detail: { metric_ids: ids, flow_id: creds.flowId, received: emailRows.filter(r => r.kind === 'received').length },
  }, { onConflict: 'brand' })

  return { brand, requests: reqRows.length, emails: emailRows.length, orders: orderRows.length, lastSyncedAt }
}
