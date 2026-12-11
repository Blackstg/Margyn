// Traçabilité des générations SAV (plan de refonte, étape 2) — Mōom, Bowa, Krom.
//
// Une ligne sav_generations par appel au modèle de rédaction (process, regenerate,
// decide, improve), écrite CÔTÉ SERVEUR : brouillon, ce que le modèle a reçu,
// tokens, qui a déclenché. À l'envoi, la page renvoie l'id de la génération
// affichée et le serveur calcule lui-même l'ampleur de modification par rapport
// au brouillon de CETTE génération (avant : comparé au 1er brouillon, côté page).
//
// Ces lignes contiennent des données client : ne jamais les écrire dans les logs.
import { createAdminClient } from '@/lib/supabase'
import { signatureFirstName } from './signature'
import { modificationRatio, normalizeForCompare } from './modification'

export type GenBrand = 'moom' | 'bowa' | 'krom'
export type GenKind  = 'initial' | 'regenerate' | 'decide' | 'improve'

/** Ce que renvoie un appel au modèle en plus du résultat : de quoi tracer la génération. */
export interface GenerationTrace {
  model:             string
  input:             Record<string, unknown>
  prompt_tokens:     number | null
  completion_tokens: number | null
}

export interface GenerationRow {
  id:                 string
  brand:              GenBrand
  ticket_ref:         string
  created_at:         string
  kind:               GenKind
  case_id:            string | null
  situation_detectee: string | null
  status:             'ready' | 'blocked'
  blocked_question:   string | null
  draft:              string
  solved:             boolean | null
  classification:     Record<string, unknown> | null
}

export interface RecordGenerationParams {
  brand:               GenBrand
  ticketRef:           string | number
  kind:                GenKind
  trace?:              GenerationTrace | null
  draft?:              string
  solved?:             boolean | null
  situation_detectee?: string | null
  status?:             'ready' | 'blocked'
  blocked_question?:   string | null
  classification?:     Record<string, unknown> | null
  case_id?:            string | null
  parent_id?:          string | null
  user_email?:         string | null
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isGenerationId = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v)

/** Tokens d'une réponse Anthropic (usage absent → null). */
export function usageOf(msg: { usage?: { input_tokens?: number; output_tokens?: number } | null }) {
  return { prompt_tokens: msg.usage?.input_tokens ?? null, completion_tokens: msg.usage?.output_tokens ?? null }
}

/**
 * Enregistre une génération. Ne lève jamais : la traçabilité ne doit pas bloquer
 * le SAV. Renvoie l'id, ou null si l'écriture a échoué (erreur loguée sans contenu).
 */
export async function recordGeneration(p: RecordGenerationParams): Promise<string | null> {
  try {
    const { data, error } = await createAdminClient().from('sav_generations').insert({
      brand:              p.brand,
      ticket_ref:         String(p.ticketRef),
      kind:               p.kind,
      parent_id:          isGenerationId(p.parent_id) ? p.parent_id : null,
      model:              p.trace?.model ?? null,
      case_id:            p.case_id ?? null,
      situation_detectee: p.situation_detectee ?? null,
      status:             p.status ?? 'ready',
      blocked_question:   p.blocked_question ?? null,
      draft:              p.draft ?? '',
      solved:             p.solved ?? null,
      classification:     p.classification ?? null,
      input:              p.trace?.input ?? {},
      prompt_tokens:      p.trace?.prompt_tokens ?? null,
      completion_tokens:  p.trace?.completion_tokens ?? null,
      user_email:         p.user_email || null,
    }).select('id').single()
    if (error) {
      console.error(`[SAV] sav_generations insert échoué (${p.brand} ${p.kind}) : ${error.message}`)
      return null
    }
    return (data as { id: string }).id
  } catch (e) {
    console.error(`[SAV] sav_generations insert échoué (${p.brand} ${p.kind}) :`, e instanceof Error ? e.message : e)
    return null
  }
}

const ROW_COLS = 'id, brand, ticket_ref, created_at, kind, case_id, situation_detectee, status, blocked_question, draft, solved, classification'

/** Date du dernier message client d'un fil (null s'il n'y en a pas). */
export function lastClientAt(items: { is_client?: boolean; author_type?: string; created_at?: string; received_at?: string }[]): string | null {
  let best: number | null = null
  for (const m of items) {
    const isClient = m.is_client ?? m.author_type === 'client'
    const t = Date.parse(m.created_at ?? m.received_at ?? '')
    if (isClient && !Number.isNaN(t) && (best === null || t > best)) best = t
  }
  return best === null ? null : new Date(best).toISOString()
}

/**
 * Génération à recharger à l'ouverture d'un ticket au lieu de rappeler le modèle :
 * la dernière du ticket, si elle est postérieure au dernier message du client
 * (sinon le client a écrit depuis → on régénère). `classification` vient de la
 * dernière génération qui en porte une (process ; regenerate/decide/improve n'en
 * ont pas forcément).
 */
export async function reusableGeneration(
  brand: GenBrand, ticketRef: string | number, lastClientMessageAt: string | null,
): Promise<{ latest: GenerationRow; classification: Record<string, unknown> } | null> {
  const { data, error } = await createAdminClient()
    .from('sav_generations').select(ROW_COLS)
    .eq('brand', brand).eq('ticket_ref', String(ticketRef))
    .order('created_at', { ascending: false }).limit(20)
  if (error) {
    console.error(`[SAV] reusableGeneration ${brand} échoué : ${error.message}`)
    return null
  }
  const after = lastClientMessageAt ? Date.parse(lastClientMessageAt) : null
  const rows = ((data ?? []) as GenerationRow[]).filter(r => after === null || Date.parse(r.created_at) > after)
  const withCls = rows.find(r => r.classification)
  if (!rows.length || !withCls) return null
  return { latest: rows[0], classification: withCls.classification! }
}

/**
 * Mesures d'un envoi, calculées CÔTÉ SERVEUR à partir de la génération affichée.
 * Sans génération (agent qui écrit de zéro, id inconnu ou d'un autre ticket) :
 * tout à null — ce n'est pas une « modification ».
 */
export async function sentMetrics(
  brand: GenBrand, ticketRef: string | number, generationId: unknown, finalText: string, agentFullName: string,
): Promise<{ generation_id: string | null; was_modified: boolean | null; modification_ratio: number | null }> {
  const none = { generation_id: null, was_modified: null, modification_ratio: null }
  if (!isGenerationId(generationId)) return none
  // Appelé APRÈS l'envoi au client : ne doit jamais lever (sinon l'agent verrait
  // une erreur et risquerait de renvoyer).
  let data: unknown = null, error: unknown = null
  try {
    ({ data, error } = await createAdminClient()
      .from('sav_generations').select('brand, ticket_ref, draft')
      .eq('id', generationId).maybeSingle())
  } catch (e) { error = e }
  const g = data as { brand: string; ticket_ref: string; draft: string } | null
  if (error || !g || g.brand !== brand || g.ticket_ref !== String(ticketRef) || !g.draft.trim()) return none

  // Le brouillon contient le marqueur {{PRÉNOM}}, remplacé à l'affichage par le
  // prénom public de l'agent : on fait pareil avant de comparer.
  const first = signatureFirstName(agentFullName, brand)
  const draft = first ? g.draft.replace(/\{\{\s*PR[ÉE]NOM\s*\}\}/gi, first) : g.draft
  const ratio = modificationRatio(draft, finalText)
  return {
    generation_id:      generationId,
    was_modified:       normalizeForCompare(draft) !== normalizeForCompare(finalText),
    modification_ratio: Math.round(ratio * 1000) / 1000,
  }
}
