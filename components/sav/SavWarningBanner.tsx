'use client'
// Avertissement non bloquant renvoyé par /api/sav(-krom)/send|archive :
// { ok: true, warning: "… non marqué comme traité …" }. La réponse au client est
// partie, mais le ticket n'a pas pu être marqué « traité » : il peut réapparaître
// dans la file. Avant, l'erreur était ignorée sans que personne ne le sache.
import { useEffect, useState } from 'react'

const EVENT = 'sav-warning'

/** À appeler après un envoi/archivage réussi : affiche `warning` s'il est présent. */
export async function reportSavWarning(res: Response): Promise<void> {
  try {
    const d = await res.clone().json() as { warning?: string }
    if (d?.warning) window.dispatchEvent(new CustomEvent(EVENT, { detail: d.warning }))
  } catch { /* réponse sans JSON : rien à signaler */ }
}

export function SavWarningBanner() {
  const [msg, setMsg] = useState<string | null>(null)
  useEffect(() => {
    const on = (e: Event) => setMsg((e as CustomEvent<string>).detail)
    window.addEventListener(EVENT, on)
    return () => window.removeEventListener(EVENT, on)
  }, [])
  if (!msg) return null
  return (
    <div role="alert" className="fixed bottom-4 right-4 z-50 max-w-md rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 shadow-lg">
      <div className="flex items-start gap-3">
        <span aria-hidden>⚠️</span>
        <div className="flex-1">
          <p className="font-medium">Envoyé, mais pas marqué comme traité</p>
          <p className="mt-1 text-amber-800">{msg}</p>
          <p className="mt-1 text-amber-700">Le ticket peut réapparaître dans la file : ne réponds pas une deuxième fois.</p>
        </div>
        <button onClick={() => setMsg(null)} className="text-amber-700 hover:text-amber-900" aria-label="Fermer">✕</button>
      </div>
    </div>
  )
}
