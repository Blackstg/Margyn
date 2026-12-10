// Aperçus des créatives Meta copiés dans Supabase Storage.
//
// Les URLs d'images renvoyées par Meta (scontent-*.fbcdn.net) sont SIGNÉES et
// expirent au bout de quelques jours (paramètre `oe`, réponse 403 « URL signature
// expired »). Toute pub que la synchro ne rafraîchit plus (supprimée, sortie de la
// liste…) finissait donc avec une image cassée. On copie l'image une fois dans un
// bucket public et on stocke l'URL Storage, qui ne expire pas.
import type { SupabaseClient } from '@supabase/supabase-js'

export const THUMB_BUCKET = 'creative-thumbs'

export function isMirrored(url: string | null | undefined): boolean {
  return !!url && url.includes(`/storage/v1/object/public/${THUMB_BUCKET}/`)
}

let bucketReady = false
export async function ensureThumbBucket(sb: SupabaseClient) {
  if (bucketReady) return
  const { data } = await sb.storage.listBuckets()
  if (!data?.find(b => b.name === THUMB_BUCKET)) {
    await sb.storage.createBucket(THUMB_BUCKET, { public: true, fileSizeLimit: 10 * 1024 * 1024 })
  }
  bucketReady = true
}

/** Télécharge `srcUrl` et le range sous `${brand}/${adId}`. Renvoie l'URL publique, ou null si l'image n'est pas récupérable. */
export async function mirrorThumb(sb: SupabaseClient, brand: string, adId: string, srcUrl: string): Promise<string | null> {
  try {
    const res = await fetch(srcUrl, { cache: 'no-store' })
    const type = res.headers.get('content-type') ?? ''
    if (!res.ok || !type.startsWith('image/')) return null
    const buf = await res.arrayBuffer()
    const ext = type.includes('png') ? 'png' : type.includes('webp') ? 'webp' : 'jpg'
    // suffixe -hd : copie faite depuis une source pleine définition (les premières
    // copies, 64 px pour les créatives dynamiques, sont refaites par la synchro)
    const path = `${brand}/${adId}-hd.${ext}`
    const { error } = await sb.storage.from(THUMB_BUCKET).upload(path, buf, { contentType: type, upsert: true, cacheControl: '31536000' })
    if (error) return null
    return sb.storage.from(THUMB_BUCKET).getPublicUrl(path).data.publicUrl
  } catch {
    return null
  }
}

/** Exécute `fn` sur chaque élément avec au plus `n` appels en parallèle. */
export async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) await fn(items[i++])
  }))
}
