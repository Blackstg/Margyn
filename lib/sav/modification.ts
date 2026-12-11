// Degré de modification entre un brouillon IA et le texte envoyé.
// 0 = identique, 1 = entièrement réécrit. Levenshtein normalisé par la longueur
// du plus long texte, borné à 4 000 caractères pour rester rapide.
// Utilisé côté serveur (calcul de référence à l'envoi) et côté page (aperçu).

export function normalizeForCompare(s: string | null | undefined): string {
  return (s ?? '').replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').trim()
}

export function modificationRatio(aiDraft: string, sent: string): number {
  const a = normalizeForCompare(aiDraft), b = normalizeForCompare(sent)
  if (a === b) return 0
  if (!a || !b) return 1
  const CAP = 4000
  const x = a.length > CAP ? a.slice(0, CAP) : a
  const y = b.length > CAP ? b.slice(0, CAP) : b
  const n = y.length
  let prev = Array.from({ length: n + 1 }, (_, j) => j)
  for (let i = 1; i <= x.length; i++) {
    const cur = [i]
    for (let j = 1; j <= n; j++) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
    }
    prev = cur
  }
  return Math.min(1, prev[n] / Math.max(x.length, y.length))
}
