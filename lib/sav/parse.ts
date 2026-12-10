// Lecture robuste de la sortie JSON de classification (Mōom, Bowa, Krom).
// Avant : un JSON invalide ou une catégorie inconnue → exception → erreur 500
// côté agent. Désormais : repli sur « autre » + décision humaine demandée.

export interface DecisionOptionLike { key: string; emoji: string; label: string }

export interface ClassificationLike<C extends string> {
  category:          C
  action:            'auto_reply' | 'escalate'
  confidence:        number
  reason:            string
  needs_decision?:   boolean
  decision_options?: DecisionOptionLike[]
}

const FREE_OPTION: DecisionOptionLike = { key: 'libre', emoji: '✍️', label: 'Rédiger moi une réponse' }

/** JSON éventuellement entouré de ```json … ``` ou de texte autour. */
export function extractJson(raw: string): unknown {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim()
  try { return JSON.parse(cleaned) } catch { /* on tente l'objet entre accolades */ }
  const start = cleaned.indexOf('{'), end = cleaned.lastIndexOf('}')
  if (start !== -1 && end > start) {
    try { return JSON.parse(cleaned.slice(start, end + 1)) } catch { /* invalide */ }
  }
  return null
}

export function normalizeClassification<C extends string>(
  raw: string,
  categories: readonly C[],
  fallbackCategory: C,
): ClassificationLike<C> {
  const fallback = (why: string): ClassificationLike<C> => ({
    category: fallbackCategory, action: 'escalate', confidence: 0,
    reason: `Classification automatique impossible (${why}) — à trancher par l'agent`,
    needs_decision: true, decision_options: [FREE_OPTION],
  })

  const j = extractJson(raw) as Record<string, unknown> | null
  if (!j || typeof j !== 'object') return fallback('réponse du modèle illisible')
  const category = j.category as C
  if (typeof category !== 'string' || !categories.includes(category)) {
    return fallback(`catégorie inconnue « ${String(j.category)} »`)
  }

  const conf = Number(j.confidence)
  const confidence = Number.isFinite(conf) ? Math.min(1, Math.max(0, conf)) : 0
  const options = Array.isArray(j.decision_options)
    ? (j.decision_options as unknown[]).filter((o): o is DecisionOptionLike =>
        !!o && typeof o === 'object' && typeof (o as DecisionOptionLike).key === 'string' && typeof (o as DecisionOptionLike).label === 'string')
      .map(o => ({ key: o.key, emoji: typeof o.emoji === 'string' ? o.emoji : '', label: o.label }))
    : []
  const needs = j.needs_decision === true
  return {
    category,
    action:   j.action === 'auto_reply' ? 'auto_reply' : 'escalate',
    confidence,
    reason:   typeof j.reason === 'string' ? j.reason : '',
    needs_decision:   needs,
    decision_options: needs ? (options.length ? options : [FREE_OPTION]) : [],
  }
}
