// Helpers purs sur le fil d'un ticket SAV (sans appel réseau → testables).

export interface ThreadComment {
  body:        string
  author_type: 'client' | 'agent'
  created_at:  string
}

/**
 * Dernier message PUBLIC du client dans le fil. Repli sur `fallback`
 * (ticket.description Zendesk = PREMIER message) si le fil est vide ou ne
 * contient aucun message client.
 */
export function lastClientMessage(comments: ThreadComment[] | undefined | null, fallback: string): string {
  if (!comments?.length) return fallback
  const client = [...comments]
    .filter(c => c.author_type === 'client' && c.body?.trim())
    .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
  return client.length ? client[client.length - 1].body : fallback
}

/**
 * Ticket Zendesk « de suivi » : Zendesk crée un nouveau ticket quand le client
 * répond à un ticket déjà clos, avec en tête « Ceci est un suivi concernant votre
 * demande précédente #20176 » (ou la version anglaise). Renvoie l'id du ticket
 * précédent, sinon null.
 */
export function followUpTicketId(...texts: (string | null | undefined)[]): number | null {
  const re = /(?:suivi concernant votre demande pr[ée]c[ée]dente|follow-up to your previous request)\s*#(\d{3,9})/i
  for (const t of texts) {
    const m = t?.match(re)
    if (m) return parseInt(m[1], 10)
  }
  return null
}
