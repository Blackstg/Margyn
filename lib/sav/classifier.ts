// ─── Claude classifier + reply generator — Mōom SAV ─────────────────────────
// Env vars: ANTHROPIC_API_KEY

import Anthropic from '@anthropic-ai/sdk'
import fs from 'fs'
import path from 'path'
import { searchCatalog } from './shopify'
import type { MoomOrder, CatalogProduct } from './shopify'
import type { CommentItem, SavBrand } from './zendesk'
import { fetchTicketContext } from './zendesk'
import { findSimilarExamples } from './history'
import { createAdminClient } from '@/lib/supabase'
import { lastClientMessage } from './thread'
import { orderPromptBlock } from './orderPrompt'
import { shipmentLines } from './tracking'
import { normalizeClassification } from './parse'
import { usageOf } from './generations'
import type { GenerationTrace } from './generations'

const client = new Anthropic()
const MODEL_REPLY = 'claude-sonnet-4-6'

// Parse JSON même quand le modèle emballe sa réponse dans des fences markdown
// (```json … ```). Haiku le fait plus souvent que Sonnet → sinon JSON.parse plante.
function parseJsonSafe<T>(raw: string): T {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim()
  return JSON.parse(cleaned) as T
}

// Persona par marque (nom + description) injectée dans les prompts.
// Source : profil.description_marque de sav-audit/playbook_<marque>.json (en
// attendant la base par marque, étape 3 du plan de refonte). Mōom n'a jamais
// vendu de cosmétiques : l'ancienne description faussait les réponses.
export const BRAND_PROFILE: Record<SavBrand, { name: string; description: string }> = {
  moom: {
    name: 'Mōom Paris',
    description: 'sacs et accessoires pour jeunes parents : sacs à langer MumExplorer™ et MumEssential™, porte-bébé CaryExplorer™, écharpes de portage, tapis à langer MatExplorer™, attaches poussette',
  },
  bowa: {
    name: 'Bowa Concept',
    description: 'panneaux muraux décoratifs et acoustiques (Akupanel™ intérieur, Extpanel™ extérieur), feuilles de pierre Stonepanel™, tasseaux et angles de finition, bandes LED Stripled™, étagères, colle et visserie ; marque basée à Bordeaux, vente en ligne uniquement',
  },
}

// ─── Rules loader ─────────────────────────────────────────────────────────────
// Règles PROPRES À CHAQUE MARQUE (les règles Moom et Bowa sont différentes).
// Lues depuis Supabase (`sav_rules` scopé par marque) ; repli sur le fichier
// committé rules-<brand>.json (rules.json = Moom historique).

async function loadRules(brand: SavBrand = 'moom'): Promise<string[]> {
  try {
    const supabase = createAdminClient()
    const brandFilter = brand === 'moom' ? 'brand.eq.moom,brand.is.null' : `brand.eq.${brand}`
    let { data, error } = await supabase
      .from('sav_rules')
      .select('content')
      .eq('active', true)
      .or(brandFilter)
      .order('created_at', { ascending: true })
    // Colonne `brand` pas encore migrée → repli non scopé UNIQUEMENT pour Moom
    // (Bowa ne doit JAMAIS hériter des règles Moom → il tombera sur son fichier).
    if (error && brand === 'moom' && error.message.toLowerCase().includes('brand')) {
      ({ data, error } = await supabase
        .from('sav_rules').select('content').eq('active', true).order('created_at', { ascending: true }))
    }
    if (!error && data) return (data as { content: string }[]).map((r) => r.content)
  } catch { /* fall through to file fallback */ }

  // Repli fichier : rules-<brand>.json, sinon rules.json (Moom) uniquement pour Moom.
  for (const file of [`rules-${brand}.json`, ...(brand === 'moom' ? ['rules.json'] : [])]) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'lib/sav', file), 'utf-8')) as { rules: string[] }
      if (Array.isArray(raw.rules)) return raw.rules
    } catch { /* try next */ }
  }
  return []
}

export type TicketCategory =
  | 'suivi_livraison'
  | 'retour_remboursement'
  | 'produit_defectueux'
  | 'modification_commande'
  | 'question_produit'
  | 'partenariat'
  | 'autre'

export type ReplyAction = 'auto_reply' | 'escalate'

export interface DecisionOption {
  key:   string  // e.g. 'rembourser', 'echange', 'justificatif', 'libre'
  emoji: string  // e.g. '💸'
  label: string  // e.g. 'On rembourse'
}

export interface ClassificationResult {
  category:         TicketCategory
  action:           ReplyAction
  confidence:       number   // 0–1
  reason:           string
  needs_decision?:  boolean
  decision_options?: DecisionOption[]
}

export interface ReplyResult {
  situation_detectee: string   // ce que Claude a compris du dernier message client
  body:               string
  solved:             boolean  // true if the reply closes the ticket
  trace?:             GenerationTrace  // ce que le modèle a reçu (traçabilité, étape 2)
}

// ─── Phishing detection ───────────────────────────────────────────────────────
// Runs before Claude — if any signal matches, returns the list of matched reasons
// so the orchestrator can short-circuit and tag the ticket immediately.

const TRUSTED_DOMAINS = ['moom-paris.co', 'zendesk.com']

function isTrustedUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return TRUSTED_DOMAINS.some((d) => host === d || host.endsWith('.' + d))
  } catch {
    return false
  }
}

const PHISHING_SENDER_PATTERNS = [/^donotreply@/i, /^noreply@/i]
const PHISHING_BRAND_KEYWORDS  = [
  'meta support', 'facebook team', 'google support', 'instagram team',
]
const PHISHING_SHORTENER_HOSTS = ['forms.gle', 'bit.ly']
const PHISHING_KEYWORDS = [
  'verification portal', 'final activation',
  'account suspended', 'unusual activity detected',
]

// Matches http(s):// URLs in a string
const URL_REGEX = /https?:\/\/[^\s"'<>)]+/gi

export interface PhishingDetectionResult {
  is_phishing: true
  signals: string[]
}

export function detectPhishing(
  senderEmail: string,
  subject: string,
  description: string,
): PhishingDetectionResult | null {
  const signals: string[] = []
  const text = `${subject} ${description}`.toLowerCase()

  // Extract all URLs from the content
  const urls = [...description.matchAll(URL_REGEX)].map((m) => m[0])
  const hasExternalLink = urls.some((url) => !isTrustedUrl(url))

  // 1. noreply/donotreply sender + external link
  if (hasExternalLink && PHISHING_SENDER_PATTERNS.some((p) => p.test(senderEmail))) {
    signals.push(`Expéditeur ${senderEmail} combiné à un lien externe non approuvé`)
  }

  // 2. Phishing brand mentions
  for (const kw of PHISHING_BRAND_KEYWORDS) {
    if (text.includes(kw)) signals.push(`Mention suspecte : "${kw}"`)
  }

  // 3. Known shortener / suspicious domains
  for (const url of urls) {
    try {
      const host = new URL(url).hostname.toLowerCase()
      if (PHISHING_SHORTENER_HOSTS.includes(host)) {
        signals.push(`Lien vers domaine suspect : ${host}`)
      } else if (!isTrustedUrl(url)) {
        // Generic external domain — only flag if combined with other signals or shortener
        // (avoid false positives for innocent client links)
      }
    } catch { /* ignore malformed URLs */ }
  }

  // 4. Phishing keywords
  for (const kw of PHISHING_KEYWORDS) {
    if (text.includes(kw)) signals.push(`Mot-clé phishing : "${kw}"`)
  }

  if (signals.length === 0) return null
  return { is_phishing: true, signals }
}

// ─── Classifier ───────────────────────────────────────────────────────────────

const CATEGORY_DESCRIPTIONS: Record<TicketCategory, string> = {
  suivi_livraison:         'Question sur le statut ou le délai de livraison d\'une commande',
  retour_remboursement:    'Demande de retour, échange ou remboursement',
  produit_defectueux:      'Produit reçu endommagé, incomplet ou non conforme',
  modification_commande:   'Demande de modification ou d\'annulation d\'une commande',
  question_produit:        'Question sur un produit (composition, taille, disponibilité)',
  partenariat:             'Demande de collaboration, partenariat, affiliation, UGC ou influenceur',
  autre:                   'Tout autre sujet ne rentrant pas dans les catégories ci-dessus',
}

// `message` = DERNIER message du client (et non ticket.description, qui est le
// premier). `context` = ticket précédent quand le ticket est un « suivi ».
export async function classifyTicket(
  subject: string,
  message: string,
  brand: SavBrand = 'moom',
  context?: string | null,
): Promise<ClassificationResult> {
  const categoriesList = Object.entries(CATEGORY_DESCRIPTIONS)
    .map(([k, v]) => `- ${k}: ${v}`)
    .join('\n')

  const bp = BRAND_PROFILE[brand]
  const prompt = `Tu es un assistant de classification SAV pour la marque ${bp.name} (${bp.description}).

Voici les catégories disponibles :
${categoriesList}

Ticket SAV :
Sujet : ${subject}
Dernier message du client : ${message}
${context ? `\nContexte — ticket précédent du client (pour comprendre ; classe d'après le DERNIER message) :\n${context.slice(0, 2500)}\n` : ''}
Réponds UNIQUEMENT avec un objet JSON valide (sans markdown, sans backticks) avec ces champs :
{
  "category": "<une des catégories>",
  "action": "auto_reply" | "escalate",
  "confidence": <nombre entre 0 et 1>,
  "reason": "<courte justification en français>",
  "needs_decision": <true | false>,
  "decision_options": [
    { "key": "<clé courte>", "emoji": "<emoji>", "label": "<libellé court>" },
    ...
  ]
}

Règles pour "action" :
- "auto_reply" si la réponse est standard et ne nécessite pas d'intervention humaine
- "escalate" si le client semble très mécontent, si la situation est complexe/litige, si le ticket concerne un produit défectueux grave, ou si la confiance est < 0.6

Règles pour "needs_decision" :
- true si le ticket nécessite une décision humaine avant de répondre : remboursement exceptionnel, geste commercial, litige ambigu, demande de retour où la politique n'est pas claire, produit défectueux sans décision évidente
- false pour toutes les demandes standard (suivi livraison, question produit, partenariat, etc.)

Règles pour "decision_options" (seulement si needs_decision=true, 2 à 4 options max) :
- Pour retour/remboursement : ["💸 On rembourse", "🔄 On propose un échange", "🎁 On propose un avoir", "📎 On demande un justificatif"]
- Pour produit défectueux : ["🎁 Geste commercial", "🔄 On renvoie le produit", "💸 On rembourse", "📎 On demande des photos"]
- Pour litige/situation complexe : ["✅ On accepte", "❌ On refuse", "🤔 On demande plus d'infos"]
- Toujours inclure "✍️ Rédiger moi une réponse" comme dernière option (key: "libre")
- Si needs_decision=false, mettre decision_options: []`

  const msg = await client.messages.create({
    model:      'claude-haiku-4-5',
    max_tokens: 512,
    messages:   [{ role: 'user', content: prompt }],
  })

  const text = (msg.content[0] as { type: string; text: string }).text.trim()
  // JSON invalide ou catégorie inconnue → « autre » + décision humaine (plus d'erreur 500).
  const result = normalizeClassification(text, Object.keys(CATEGORY_DESCRIPTIONS) as TicketCategory[], 'autre')
  if (result.confidence === 0 && result.needs_decision && result.reason.startsWith('Classification automatique impossible')) {
    console.warn(`[SAV] classifyTicket — sortie invalide du modèle : ${text.slice(0, 300)}`)
  }
  return result
}

// ─── Reply generator ──────────────────────────────────────────────────────────

export async function generateReply(
  subject:        string,
  description:    string,
  category:       TicketCategory,
  order:          MoomOrder | null,
  customerEmail:  string,
  comments?:      CommentItem[],
  decision?:      string,  // e.g. "On rembourse" — human decision to base the reply on
  brand:          SavBrand = 'moom',
): Promise<ReplyResult> {
  const bp = BRAND_PROFILE[brand]
  const rules = await loadRules(brand)
  console.log(`[SAV] generateReply — ${rules.length} règle(s) chargée(s) :`, rules)
  const rulesBlock = rules.length > 0
    ? `\nRègles obligatoires à respecter impérativement :\n${rules.map((r, i) => `IMPORTANT: ${i + 1}. ${r}`).join('\n')}\n`
    : ''

  // RAG multi-marque : on récupère les réponses passées de LA MÊME marque
  // (cloisonnement). Bowa ne pioche donc jamais dans les réponses Moom.
  // Recherche d'exemples sur le DERNIER message client (pas sur la description,
  // qui est le premier message du ticket).
  const lastMsgForSearch = lastClientMessage(comments, description)
  const similarExamples = await findSimilarExamples(subject, lastMsgForSearch, 5, category, brand)
  if (similarExamples.length > 0) {
    console.log(
      `[SAV] findSimilarExamples — ${similarExamples.length} exemple(s) trouvé(s) pour "${subject.slice(0, 60)}" :`,
      similarExamples.map((ex, i) =>
        `\n  [${i + 1}] #${ex.ticket_id} "${ex.subject.slice(0, 50)}" (${ex.created_at.slice(0, 10)})`
      ).join('')
    )
  } else {
    console.log(`[SAV] findSimilarExamples — aucun exemple similaire trouvé pour "${subject.slice(0, 60)}"`)
  }
  const examplesBlock = similarExamples.length > 0
    ? `\nRÉPONSES PASSÉES DE NOTRE ÉQUIPE sur des cas TRÈS similaires (classées de la plus proche à la moins proche).\n`
      + `Ce sont de VRAIES réponses validées : reproduis fidèlement leur ton, leurs formulations, leur structure et\n`
      + `leurs décisions. Si l'Exemple 1 traite la même situation, calque ta réponse dessus (en adaptant les détails\n`
      + `propres à ce client). Le but est que l'agent n'ait quasiment RIEN à modifier.\n\n${
        similarExamples.map((ex, i) =>
          `[Exemple ${i + 1}${i === 0 ? ' — LE PLUS PROCHE' : ''}]\nMessage client : ${ex.customer_message.slice(0, 500)}\nNotre réponse  : ${ex.agent_reply.slice(0, 900)}`
        ).join('\n\n')
      }\n`
    : ''
  // Commande : n° cité par le client en priorité, tous les envois, autres commandes,
  // + suivi réel (Mōom : suivi Steero transporteur ; Bowa : tournée Delivery).
  const shipLines = order
    ? await shipmentLines(brand, order.order_number, (order.fulfillments ?? []).map(f => f.tracking_number ?? '').filter(Boolean))
    : []
  const orderContext = orderPromptBlock(order, shipLines)

  // ── Catalog lookup for modification_commande ──────────────────────────────
  // Search Shopify for the product the client wants to switch to, so Claude
  // can compare real prices instead of guessing.
  let catalogBlock = ''
  if (category === 'modification_commande') {
    // Use the subject + last client message as search queries.
    // Shopify title search does partial matching — try the subject first,
    // then fall back to the raw description if no results.
    const lastMsg = (() => {
      if (comments && comments.length > 0) {
        const clientComments = comments.filter(c => c.author_type === 'client')
        return clientComments[clientComments.length - 1]?.body ?? description
      }
      return description
    })()

    let catalogProducts: CatalogProduct[] = []
    try {
      catalogProducts = await searchCatalog(subject, brand)
      if (catalogProducts.length === 0) {
        // Retry with the client message (first 80 chars) as search query
        catalogProducts = await searchCatalog(lastMsg.slice(0, 80), brand)
      }
      console.log(`[SAV] modification_commande — catalogue Shopify: ${catalogProducts.length} produit(s) trouvé(s) pour "${subject}"`)
    } catch (err) {
      console.warn('[SAV] searchCatalog failed:', err)
    }

    if (catalogProducts.length > 0) {
      const lines = catalogProducts.map(p => {
        const variants = p.variants.filter(v => v.title !== 'Default Title')
        if (variants.length === 0) {
          return `- "${p.title}" : ${p.variants[0]?.price ?? '?'}€`
        }
        return `- "${p.title}" — variantes : ${variants.map(v => `${v.title} → ${v.price}€`).join(', ')}`
      })
      catalogBlock = `\nProduits trouvés dans le catalogue ${bp.name} pouvant correspondre à la demande du client :\n${lines.join('\n')}\n`
    } else {
      catalogBlock = `\nAucun produit trouvé dans le catalogue ${bp.name} pour cette demande — ne pas inventer de prix.\n`
    }
  }

  // ── Previous ticket context (references like #12345) ─────────────────────
  // Extract Zendesk ticket IDs referenced in the subject, description, OR any
  // comment body (client may reference a prior ticket in a follow-up message).
  const TICKET_REF_RE = /#(\d{4,8})\b/g
  const commentBodies = (comments ?? []).map(c => c.body).join('\n')
  const refText = `${subject} ${description} ${commentBodies}`
  const referencedIds = [...new Set(
    [...refText.matchAll(TICKET_REF_RE)].map(m => parseInt(m[1], 10))
  )]

  console.log(
    `[SAV] generateReply — scan références tickets dans subject+description+${(comments ?? []).length} commentaire(s) : ` +
    (referencedIds.length > 0 ? referencedIds.map(id => '#' + id).join(', ') : 'aucune')
  )

  let previousTicketsBlock = ''
  if (referencedIds.length > 0) {
    console.log(`[SAV] generateReply — références tickets détectées : ${referencedIds.map(id => '#' + id).join(', ')}`)
    const contexts = await Promise.allSettled(
      referencedIds.map(id => fetchTicketContext(id, brand))
    )
    const blocks: string[] = []
    for (let i = 0; i < referencedIds.length; i++) {
      const r = contexts[i]
      if (r.status === 'fulfilled' && r.value) {
        blocks.push(`CONTEXTE TICKET PRÉCÉDENT #${referencedIds[i]} :\n${r.value}`)
        console.log(`[SAV] generateReply — contexte #${referencedIds[i]} injecté (${r.value.length} chars)`)
      } else {
        console.warn(`[SAV] generateReply — contexte #${referencedIds[i]} non disponible`)
      }
    }
    if (blocks.length > 0) {
      previousTicketsBlock = '\n' + blocks.join('\n\n') + '\n'
    }
  }

  // ── Isoler le dernier message client ─────────────────────────────────────
  let lastClientMsg: string
  let priorHistory: string

  if (comments && comments.length > 0) {
    const clientComments = comments.filter(c => c.author_type === 'client')
    lastClientMsg = clientComments[clientComments.length - 1]?.body ?? description

    const priorComments = [...comments]
      .filter(c => !(c.author_type === 'client' && c.body === lastClientMsg))
      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())

    priorHistory = priorComments.length > 0
      ? priorComments.map(c => {
          const role = c.author_type === 'client' ? 'Client' : `Agent ${bp.name}`
          const date = new Date(c.created_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })
          return `[${role} — ${date}]\n${c.body.slice(0, 600)}`
        }).join('\n\n')
      : '(premier message du client, pas d\'historique)'
  } else {
    lastClientMsg = description
    priorHistory  = '(pas d\'historique disponible)'
  }

  const prompt = `Tu es un agent SAV pour la marque ${bp.name} (${bp.description}).
Ton objectif : rédiger la meilleure réponse possible au dernier message du client.
Langue : français. Ton : professionnel, chaleureux, humain.

━━━ SECTION 1 — SITUATION ACTUELLE ━━━
Lis UNIQUEMENT ce dernier message du client (ignore l'historique pour identifier la demande) :

Sujet du ticket : ${subject}
Email du client : ${customerEmail}

DERNIER MESSAGE DU CLIENT :
${lastClientMsg}

━━━ SECTION 2 — CONTEXTE (pour comprendre, ne pas répéter) ━━━
Catégorie identifiée : ${category}

Historique de la conversation (du plus ancien au plus récent) :
${priorHistory}
${previousTicketsBlock ? '\n' + previousTicketsBlock : ''}
${orderContext}
${catalogBlock}
${examplesBlock}

━━━ SECTION 3 — RÈGLES OBLIGATOIRES ━━━
${rulesBlock || '(aucune règle spécifique — appliquer les bonnes pratiques SAV)'}

━━━ SECTION 4 — INSTRUCTION ━━━
${decision ? `⚡ CONSIGNE DE L'ÉQUIPE (décision ou indication sur la réponse voulue) : "${decision}"
Tu DOIS rédiger la réponse en appliquant strictement cette consigne (fond, ton, longueur, informations à donner). Ne la remets pas en question.

` : ''}Rédige une réponse UNIQUEMENT pour répondre à la SITUATION ACTUELLE (dernier message).

Contraintes strictes :
- Ne PAS répéter ni résumer ce qui a déjà été dit dans l'historique
- Ne PAS inventer d'informations absentes du contexte (numéro de suivi, délais, prix, etc.)
- Si une information manque, dire "je vérifie et reviens vers vous" plutôt qu'inventer
- Répondre directement à la demande du dernier message — pas à une demande précédente déjà traitée
- PRIORITÉ ABSOLUE : si des « RÉPONSES PASSÉES » sont fournies et qu'une colle à la situation, RÉUTILISE ses formulations, son ton et sa décision — n'invente pas un style différent. L'agent doit pouvoir valider sans retoucher.
- Ne pas utiliser de placeholders comme [NOM] (pour le nom du CLIENT)
- Ne PAS signer la réponse (ni nom de personne, ni « L'équipe … », ni « Service client », ni URL) : la signature de l'agent est ajoutée AUTOMATIQUEMENT ensuite. Terminer simplement par une formule de politesse (ex. « Bien cordialement, »), même si des réponses passées sont signées différemment.
- Si tu te présentes (uniquement au premier échange), utilise EXACTEMENT le marqueur {{PRÉNOM}} à la place d'un prénom en dur (ex. « Je suis {{PRÉNOM}}, ravie de vous aider »). Ne jamais écrire « Jade » ni un autre prénom en dur.
- Si le suivi est disponible dans les données commande, l'inclure directement
- Longueur : 2 à 5 paragraphes selon la complexité de la demande
${previousTicketsBlock ? '- Ticket précédent récupéré (voir contexte ci-dessus) : ne pas redemander des informations déjà fournies dans ce ticket' : ''}
${category === 'modification_commande' ? '- PRIX : utiliser UNIQUEMENT les montants fournis dans commande + catalogue. Jamais inventer. Si produit absent du catalogue → "je vérifie et reviens vers vous".' : ''}

Réponds UNIQUEMENT avec un objet JSON valide (sans markdown, sans backticks) :
{
  "situation_detectee": "<une phrase : ce que le client demande dans son DERNIER MESSAGE — ex: Le client demande un remboursement car le colis n'est toujours pas arrivé>",
  "body": "<le texte complet de la réponse à envoyer au client>",
  "solved": <true si la réponse clôt le problème sans action supplémentaire attendue, false sinon>
}`

  const msg = await client.messages.create({
    model:      MODEL_REPLY,
    max_tokens: 1500,
    messages:   [{ role: 'user', content: prompt }],
  })

  const text = (msg.content[0] as { type: string; text: string }).text.trim()
  const result = parseJsonSafe<ReplyResult>(text)
  // Pas de contenu client dans les logs (la situation détectée en est un résumé).
  console.log(`[SAV] generateReply ${brand} — brouillon généré (${result.body?.length ?? 0} car.)`)
  const trace: GenerationTrace = {
    model: MODEL_REPLY,
    input: {
      subject,
      category,
      last_message:        lastClientMsg,
      history:             priorHistory,
      order_number:        order?.order_number ?? null,
      order_block:         orderContext,
      previous_ticket_ids: referencedIds,
      example_ticket_ids:  similarExamples.map(ex => ex.ticket_id),
      rules,
      catalog:             catalogBlock || null,
      instruction:         decision ?? null,
    },
    ...usageOf(msg),
  }
  return { situation_detectee: result.situation_detectee, body: result.body, solved: result.solved, trace }
}
