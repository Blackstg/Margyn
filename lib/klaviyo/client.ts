// Client REST Klaviyo — SERVER ONLY. Ne jamais importer côté client.
// La clé privée est passée en argument et n'est JAMAIS journalisée.
// Doc : https://developers.klaviyo.com — révision figée ci-dessous.
const REVISION = '2026-10-15'
const BASE = 'https://a.klaviyo.com/api'

export type KlaviyoEvent = {
  id: string
  datetime: string
  properties: Record<string, unknown>
  profile?: { id: string; email: string | null }
  attributions?: string[]   // ids des ressources d'attribution liées
}

async function kFetch(apiKey: string, url: string): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch(url, {
      headers: { Authorization: `Klaviyo-API-Key ${apiKey}`, revision: REVISION, accept: 'application/json' },
      cache: 'no-store',
    })
    if (res.status === 429) {
      const wait = Number(res.headers.get('Retry-After') ?? '2')
      await new Promise(r => setTimeout(r, Math.min(30, wait) * 1000))
      continue
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      // On ne logge jamais l'URL complète (pas de clé dedans de toute façon) ni la clé.
      throw new Error(`Klaviyo ${res.status}: ${body.slice(0, 300)}`)
    }
    return (await res.json()) as Record<string, unknown>
  }
  throw new Error('Klaviyo: trop de 429 (rate limit)')
}

// Liste toutes les métriques (id, name, integration) — pour résoudre les id par nom.
export async function listMetrics(apiKey: string): Promise<Array<{ id: string; name: string; integration: string }>> {
  const out: Array<{ id: string; name: string; integration: string }> = []
  let url: string | null = `${BASE}/metrics?fields[metric]=name,integration`
  while (url) {
    const j = await kFetch(apiKey, url)
    for (const m of (j.data as Array<Record<string, unknown>>) ?? []) {
      const attr = m.attributes as Record<string, unknown>
      const integ = (attr.integration as Record<string, unknown> | undefined)?.key as string | undefined
      out.push({ id: m.id as string, name: attr.name as string, integration: integ ?? '' })
    }
    url = ((j.links as Record<string, unknown>)?.next as string | null) ?? null
  }
  return out
}

// Résout les id des métriques standard par nom + intégration (pas de hardcode à l'aveugle).
export async function resolveMetricIds(apiKey: string): Promise<{
  received?: string; opened?: string; clicked?: string; placedOrder?: string
}> {
  const metrics = await listMetrics(apiKey)
  const find = (name: string, integration?: string) =>
    metrics.find(m => m.name === name && (!integration || m.integration === integration))?.id
  return {
    received: find('Received Email', 'klaviyo'),
    opened: find('Opened Email', 'klaviyo'),
    clicked: find('Clicked Email', 'klaviyo'),
    placedOrder: find('Placed Order', 'shopify') ?? find('Placed Order'),
  }
}

// Itère tous les événements d'une métrique depuis `since` (datetime ISO), ordre chrono.
// include: 'profile' et/ou 'attributions'. Respecte la pagination curseur.
export async function* iterEvents(
  apiKey: string,
  opts: { metricId: string; since?: string; until?: string; include?: ('profile' | 'attributions')[]; pageSize?: number },
): AsyncGenerator<KlaviyoEvent> {
  // metric_id = chaîne (quotée) ; datetime = littéral typé ISO 8601 (NON quoté, sinon 400).
  const conds = [`equals(metric_id,"${opts.metricId}")`]
  if (opts.since) conds.push(`greater-or-equal(datetime,${opts.since})`)
  if (opts.until) conds.push(`less-than(datetime,${opts.until})`)
  const filter = conds.length > 1 ? `and(${conds.join(',')})` : conds[0]
  const include = opts.include?.length ? opts.include.join(',') : ''
  const params = new URLSearchParams()
  params.set('filter', filter)
  params.set('sort', 'datetime')
  params.set('page[size]', String(opts.pageSize ?? 200))
  params.set('fields[event]', 'datetime,event_properties')
  if (include) {
    params.set('include', include)
    if (opts.include?.includes('profile')) params.set('fields[profile]', 'email')
  }
  let url: string | null = `${BASE}/events?${params.toString()}`

  while (url) {
    const j = await kFetch(apiKey, url)
    // index des profils inclus
    const profiles = new Map<string, string | null>()
    for (const inc of (j.included as Array<Record<string, unknown>>) ?? []) {
      if (inc.type === 'profile') {
        profiles.set(inc.id as string, ((inc.attributes as Record<string, unknown>)?.email as string | null) ?? null)
      }
    }
    for (const e of (j.data as Array<Record<string, unknown>>) ?? []) {
      const attr = e.attributes as Record<string, unknown>
      const rel = e.relationships as Record<string, unknown> | undefined
      const profRel = (rel?.profile as Record<string, unknown> | undefined)?.data as Record<string, unknown> | undefined
      const profId = profRel?.id as string | undefined
      const attrRel = ((rel?.attributions as Record<string, unknown> | undefined)?.data as Array<Record<string, unknown>> | undefined) ?? []
      yield {
        id: e.id as string,
        datetime: attr.datetime as string,
        properties: (attr.event_properties as Record<string, unknown>) ?? {},
        profile: profId ? { id: profId, email: profiles.get(profId) ?? null } : undefined,
        attributions: attrRel.map(a => a.id as string),
      }
    }
    url = ((j.links as Record<string, unknown>)?.next as string | null) ?? null
  }
}

// Agrégats d'une métrique (KPIs) : count + sum_value, groupés par dimension (ex. $attributed_flow).
export async function metricAggregates(
  apiKey: string,
  body: { metricId: string; measurements: ('count' | 'sum_value' | 'unique')[]; since: string; until: string; by?: string[]; timezone?: string },
): Promise<Array<{ dimensions: string[]; measurements: Record<string, number[]> }>> {
  const payload = {
    data: {
      type: 'metric-aggregate',
      attributes: {
        metric_id: body.metricId,
        measurements: body.measurements,
        interval: 'month',
        filter: [`greater-or-equal(datetime,${body.since})`, `less-than(datetime,${body.until})`],
        ...(body.by ? { by: body.by } : {}),
        timezone: body.timezone ?? 'Europe/Paris',
      },
    },
  }
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch(`${BASE}/metric-aggregates`, {
      method: 'POST',
      headers: { Authorization: `Klaviyo-API-Key ${apiKey}`, revision: REVISION, accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      cache: 'no-store',
    })
    if (res.status === 429) { await new Promise(r => setTimeout(r, 2000)); continue }
    if (!res.ok) throw new Error(`Klaviyo aggregates ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`)
    const j = (await res.json()) as Record<string, unknown>
    const data = (j.data as Record<string, unknown>)?.attributes as Record<string, unknown> | undefined
    const rows = (data?.data as Array<Record<string, unknown>>) ?? []
    return rows.map(r => ({
      dimensions: (r.dimensions as string[]) ?? [],
      measurements: (r.measurements as Record<string, number[]>) ?? {},
    }))
  }
  throw new Error('Klaviyo aggregates: trop de 429')
}
