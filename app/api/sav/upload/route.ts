// POST /api/sav/upload
// Envoie une pièce jointe à Zendesk (Uploads API) et renvoie le token d'upload
// à inclure dans le prochain postReply.
//
// Vercel limite le CORPS d'une requête entrante à ~4,5 Mo → une vidéo ne peut pas
// transiter par cette route. Flux en 2 temps :
//   1. POST ?step=sign  {filename}            → URL d'upload signée Supabase Storage
//      (le navigateur y envoie le fichier directement, sans passer par Vercel)
//   2. POST             {path, filename, contentType}
//      → le serveur télécharge le fichier depuis Storage, le pousse à Zendesk
//        (sortant : pas de limite de 4,5 Mo), puis le supprime de Storage.
// L'ancien envoi multipart (champ "file") reste accepté pour les petits fichiers.
//
// Zendesk docs:
//   POST /api/v2/uploads.json?filename={name}
//   → { upload: { token: string, attachment: { file_name, content_url, ... } } }

import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { savGuard } from '@/lib/sav/auth'
import { savBrandFromRequest } from '@/lib/sav/brand'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

// Taille max : 50 Mo (limite Zendesk par pièce jointe)
const MAX_BYTES = 50 * 1024 * 1024
const BUCKET = 'sav-uploads'

function getAdmin() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
}

async function ensureBucket(admin: ReturnType<typeof getAdmin>) {
  const { data: buckets } = await admin.storage.listBuckets()
  if (!buckets?.find((b) => b.name === BUCKET)) {
    await admin.storage.createBucket(BUCKET, { public: false, fileSizeLimit: MAX_BYTES })
  }
}

function zendeskCreds(req: NextRequest) {
  const brand = req.nextUrl.searchParams.get('brand') === 'bowa' ? 'bowa' : 'moom'
  return {
    subdomain: brand === 'bowa' ? process.env.ZENDESK_BOWA_SUBDOMAIN : process.env.ZENDESK_SUBDOMAIN,
    email:     brand === 'bowa' ? process.env.ZENDESK_BOWA_EMAIL     : process.env.ZENDESK_EMAIL,
    token:     brand === 'bowa' ? process.env.ZENDESK_BOWA_API_TOKEN : process.env.ZENDESK_API_TOKEN,
  }
}

async function pushToZendesk(req: NextRequest, name: string, type: string, body: ArrayBuffer) {
  const { subdomain, email, token } = zendeskCreds(req)
  if (!subdomain || !email || !token) {
    return NextResponse.json({ error: 'Variables Zendesk non configurées' }, { status: 500 })
  }
  const auth = Buffer.from(`${email}/token:${token}`).toString('base64')
  const zdRes = await fetch(
    `https://${subdomain}.zendesk.com/api/v2/uploads.json?filename=${encodeURIComponent(name)}`,
    {
      method:  'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': type || 'application/octet-stream' },
      body,
    }
  )
  if (!zdRes.ok) {
    const errText = await zdRes.text().catch(() => '(unreadable)')
    console.error(`[SAV upload] Zendesk ${zdRes.status}: ${errText}`)
    return NextResponse.json({ error: `Zendesk upload échoué (${zdRes.status})` }, { status: 502 })
  }
  const data = await zdRes.json() as { upload: { token: string } }
  return NextResponse.json({ token: data.upload.token, filename: name })
}

export async function POST(req: NextRequest) {
  const denied = await savGuard(req, savBrandFromRequest(req), 'write')
  if (denied) return denied
  const ctype = req.headers.get('content-type') ?? ''

  // ── Étape 1 : URL d'upload signée ──
  if (req.nextUrl.searchParams.get('step') === 'sign') {
    const { filename } = await req.json().catch(() => ({})) as { filename?: string }
    if (!filename) return NextResponse.json({ error: 'filename manquant' }, { status: 400 })
    const admin = getAdmin()
    await ensureBucket(admin)
    const safe = filename.normalize('NFD').replace(/[^\w.\-]+/g, '_').slice(-120)
    const path = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}/${safe}`
    const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(path)
    if (error || !data) {
      return NextResponse.json({ error: `Préparation de l'envoi impossible : ${error?.message ?? 'inconnue'}` }, { status: 500 })
    }
    return NextResponse.json({ path: data.path, token: data.token })
  }

  // ── Étape 2 : fichier déjà dans Storage → Zendesk ──
  if (ctype.includes('application/json')) {
    const { path, filename, contentType } = await req.json().catch(() => ({})) as { path?: string; filename?: string; contentType?: string }
    if (!path || !filename) return NextResponse.json({ error: 'path/filename manquant' }, { status: 400 })
    const admin = getAdmin()
    const { data: blob, error } = await admin.storage.from(BUCKET).download(path)
    if (error || !blob) {
      return NextResponse.json({ error: `Fichier introuvable dans le stockage : ${error?.message ?? ''}` }, { status: 404 })
    }
    if (blob.size > MAX_BYTES) {
      await admin.storage.from(BUCKET).remove([path])
      return NextResponse.json({ error: 'Fichier trop grand (max 50 Mo)' }, { status: 413 })
    }
    const res = await pushToZendesk(req, filename, contentType || blob.type, await blob.arrayBuffer())
    await admin.storage.from(BUCKET).remove([path]).catch(() => {})
    return res
  }

  // ── Ancien flux multipart (petits fichiers < 4,5 Mo) ──
  const formData = await req.formData().catch(() => null)
  if (!formData) {
    return NextResponse.json({ error: 'Requête multipart invalide' }, { status: 400 })
  }
  const file = formData.get('file')
  if (!file || typeof file === 'string') {
    return NextResponse.json({ error: 'Champ "file" manquant' }, { status: 400 })
  }
  const arrayBuffer = await file.arrayBuffer()
  if (arrayBuffer.byteLength > MAX_BYTES) {
    return NextResponse.json({ error: 'Fichier trop grand (max 50 Mo)' }, { status: 413 })
  }
  return pushToZendesk(req, file.name, file.type, arrayBuffer)
}
