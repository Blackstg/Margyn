'use client'

import { useState, useEffect, useCallback } from 'react'
import { useParams } from 'next/navigation'
import { BellRing, RefreshCw, Loader2, Search, Download, ChevronRight, Info, ArrowRight } from 'lucide-react'
import { eur0, int, CARD } from '@/components/reorder/format'

type BisStatus = 'en_attente' | 'prevenu' | 'ouvert' | 'clique' | 'commande' | 'a_verifier'
type VariantAgg = { variant_id: string | null; variant_name: string | null; pending: number; prevenus: number; commandes: number; last_request_at: string | null; total: number; stock: number | null; price: number | null; image: string | null; potential: number }
type ProductAgg = { product_id: string | null; product_name: string | null; pending: number; prevenus: number; commandes: number; last_request_at: string | null; total: number; potential: number; image: string | null; variants: VariantAgg[] }
type RequestRow = { event_id: string; product_name: string | null; variant_name: string | null; email: string | null; requested_at: string; status: BisStatus; emailed_at: string | null; ordered_at: string | null; order_name: string | null; order_value: number | null; ambiguous: boolean; image: string | null }
type BisData = {
  synced_at: string | null
  kpis: { requests: number; emailed: number; openRate: number | null; clickRate: number | null; orders: number; revenue: number }
  funnel: { demandes: number; prevenus: number; ouverts: number; cliques: number; commandes: number }
  pending: { count: number; potential: number }
  products: ProductAgg[]
  requests: RequestRow[]
}

const STATUS: Record<BisStatus, { label: string; color: string; bg: string }> = {
  en_attente: { label: 'En attente', color: '#6b6b63', bg: '#f0f0ee' },
  prevenu:    { label: 'Prévenu',    color: '#0369a1', bg: '#e0f2fe' },
  ouvert:     { label: 'Ouvert',     color: '#4338ca', bg: '#eef2ff' },
  clique:     { label: 'Cliqué',     color: '#6d28d9', bg: '#f5f3ff' },
  commande:   { label: 'A commandé', color: '#1a7f4b', bg: '#dcf5e7' },
  a_verifier: { label: 'À vérifier', color: '#b45309', bg: '#fef3c7' },
}
const PERIODS: [number, string][] = [[7, '7 jours'], [30, '30 jours'], [90, '90 jours'], [365, '1 an']]

function fmtAgo(iso: string | null): { rel: string; exact: string } {
  if (!iso) return { rel: '—', exact: '' }
  const d = new Date(iso)
  const exact = d.toLocaleString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  const days = Math.floor((Date.now() - d.getTime()) / 86400_000)
  const rel = days <= 0 ? "aujourd'hui" : days === 1 ? 'hier' : days < 30 ? `il y a ${days} j` : days < 60 ? 'il y a 1 mois' : `il y a ${Math.floor(days / 30)} mois`
  return { rel, exact }
}
const rate = (a: number, b: number) => b > 0 ? Math.round((a / b) * 100) : null

function Pill({ s }: { s: BisStatus }) {
  const c = STATUS[s]
  return <span className="inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold whitespace-nowrap" style={{ color: c.color, backgroundColor: c.bg }}>{c.label}</span>
}

function Thumb({ src, size = 36 }: { src: string | null; size?: number }) {
  return src
    ? <img src={src} alt="" width={size} height={size} className="rounded-lg object-cover bg-[#f0f0ee] shrink-0" style={{ width: size, height: size }} />
    : <div className="rounded-lg bg-[#f0f0ee] shrink-0" style={{ width: size, height: size }} />
}

export default function RetourStockPage() {
  const params = useParams()
  const brand = typeof params?.brand === 'string' ? params.brand : 'moom'

  const [period, setPeriod] = useState(30)
  const [data, setData] = useState<BisData | null>(null)
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [err, setErr] = useState('')
  const [view, setView] = useState<'produit' | 'demande'>('produit')
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [q, setQ] = useState('')
  const [statusFilter, setStatusFilter] = useState<'' | BisStatus>('')

  const load = useCallback(async () => {
    setLoading(true); setErr('')
    try {
      const d = await fetch(`/api/retour-stock/data?brand=${brand}&period=${period}`).then(r => r.ok ? r.json() : Promise.reject(r))
      setData(d)
    } catch { setErr('Chargement impossible (accès non autorisé ou données indisponibles).') } finally { setLoading(false) }
  }, [brand, period])

  useEffect(() => { load() }, [load])

  async function sync() {
    setSyncing(true); setErr('')
    try {
      const r = await fetch(`/api/retour-stock/sync?brand=${brand}`, { method: 'POST', signal: AbortSignal.timeout(290000) })
      if (!r.ok) throw new Error()
      await load()
    } catch { setErr('La synchronisation a échoué. Réessaie dans un instant.') } finally { setSyncing(false) }
  }

  function openVariant(variantName: string | null) {
    setQ(variantName ?? ''); setStatusFilter(''); setView('demande')
  }

  const f = data?.funnel
  const noEmailYet = !!f && f.prevenus === 0
  const maxPending = Math.max(1, ...(data?.products ?? []).flatMap(p => p.variants.map(v => v.pending)))

  const requests = (data?.requests ?? []).filter(r =>
    (!statusFilter || r.status === statusFilter) &&
    (!q || (r.email ?? '').toLowerCase().includes(q.toLowerCase()) || (r.product_name ?? '').toLowerCase().includes(q.toLowerCase()) || (r.variant_name ?? '').toLowerCase().includes(q.toLowerCase())))
  const exportHref = `/api/retour-stock/export?brand=${brand}&period=${period}&status=${statusFilter}&q=${encodeURIComponent(q)}`
  const synced = fmtAgo(data?.synced_at ?? null)

  return (
    <div className="min-h-screen bg-[#f8f7f5] pl-[72px]">
      <div className="max-w-6xl mx-auto px-6 py-8 space-y-6">

        {/* Header */}
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#aeb0c9] mb-1">Mōom</p>
            <h1 className="text-xl font-bold text-[#1a1a2e] flex items-center gap-2"><BellRing size={18} className="text-[#aeb0c9]" /> Retour en stock</h1>
          </div>
          <div className="flex items-center gap-2">
            <select value={period} onChange={e => setPeriod(Number(e.target.value))}
              className="rounded-xl border border-[#e8e4e0] bg-white px-3 py-2 text-sm text-[#1a1a2e] focus:outline-none focus:ring-2 focus:ring-[#aeb0c9]/40">
              {PERIODS.map(([d, l]) => <option key={d} value={d}>{l}</option>)}
            </select>
            <button onClick={sync} disabled={syncing}
              className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[#1a1a2e] text-white text-sm font-semibold hover:bg-[#2d2d4a] transition-colors disabled:opacity-60">
              {syncing ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}{syncing ? 'Synchro…' : 'Rafraîchir'}
            </button>
          </div>
        </div>
        <p className="text-xs text-[#9b9b93] -mt-4" title={synced.exact}>
          {syncing ? 'Synchronisation en cours…' : data?.synced_at ? `Dernière mise à jour ${synced.rel}` : 'Jamais synchronisé — clique sur Rafraîchir.'}
        </p>

        {err && <div className="rounded-xl bg-[#fce8ea] border border-[#f3d6d9] px-4 py-3 text-sm text-[#c7293a]">{err}</div>}

        {/* Indicateurs de décision + entonnoir */}
        {loading && !data ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className={`${CARD} p-5 h-24 animate-pulse`} /><div className={`${CARD} p-5 h-24 animate-pulse`} />
            </div>
            <div className={`${CARD} p-5 h-28 animate-pulse`} />
          </div>
        ) : data && (
          <>
            {/* 2 indicateurs de décision */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className={`${CARD} p-5 border-l-4`} style={{ borderLeftColor: data.pending.count > 0 ? '#b45309' : '#1a7f4b' }}>
                <p className="text-3xl font-bold tabular-nums leading-none" style={{ color: data.pending.count > 0 ? '#b45309' : '#1a7f4b' }}>{int(data.pending.count)}</p>
                <p className="text-sm font-semibold text-[#1a1a2e] mt-2">demandes en attente</p>
                <p className="text-[11px] text-[#6b6b63] mt-1">À notifier au prochain réassort de ces coloris.</p>
              </div>
              <div className={`${CARD} p-5 border-l-4`} style={{ borderLeftColor: '#6f739f' }}>
                <div className="flex items-center gap-1.5">
                  <p className="text-3xl font-bold tabular-nums leading-none text-[#6f739f]">{eur0(data.pending.potential)}</p>
                  <span title="Somme des demandes en attente × prix de vente de leur variante. Montant théorique maximal si toutes commandaient."><Info size={14} className="text-[#c0bfba]" /></span>
                </div>
                <p className="text-sm font-semibold text-[#1a1a2e] mt-2">de CA potentiel en attente</p>
                <p className="text-[11px] text-[#6b6b63] mt-1">Demandes en attente × prix de la variante.</p>
              </div>
            </div>

            {/* Entonnoir */}
            <div className={`${CARD} p-5`}>
              {noEmailYet ? (
                <div className="flex items-center gap-4 flex-wrap">
                  <div>
                    <p className="text-2xl font-bold tabular-nums leading-none text-[#1a1a2e]">{int(f!.demandes)}</p>
                    <p className="text-sm font-semibold text-[#1a1a2e] mt-1">demandes sur la période</p>
                  </div>
                  <p className="text-sm text-[#6b6b63] bg-[#f8f7f5] rounded-xl px-4 py-2.5 flex-1 min-w-[260px]">
                    Aucun e-mail envoyé pour l&apos;instant : ils partiront au prochain réassort.
                  </p>
                </div>
              ) : (
                <div className="flex items-stretch gap-1 overflow-x-auto">
                  {([
                    ['Demandes', f!.demandes, null],
                    ['Prévenus', f!.prevenus, rate(f!.prevenus, f!.demandes)],
                    ['Ouverts', f!.ouverts, rate(f!.ouverts, f!.prevenus)],
                    ['Cliqués', f!.cliques, rate(f!.cliques, f!.ouverts)],
                    ['Commandes', f!.commandes, rate(f!.commandes, f!.cliques)],
                  ] as [string, number, number | null][]).map(([label, n, conv], i) => (
                    <div key={label} className="flex items-center gap-1 shrink-0">
                      {i > 0 && (
                        <div className="flex flex-col items-center text-[#c0bfba] px-1">
                          <ArrowRight size={14} />
                          <span className="text-[10px] font-medium text-[#9b9b93]">{conv == null ? '—' : `${conv} %`}</span>
                        </div>
                      )}
                      <div className="text-center px-3 py-1 min-w-[72px]">
                        <p className="text-2xl font-bold tabular-nums leading-none text-[#1a1a2e]">{int(n)}</p>
                        <p className="text-[11px] text-[#6b6b63] mt-1">{label}</p>
                      </div>
                    </div>
                  ))}
                  <div className="ml-auto text-right pl-4 border-l border-[#f0f0ee] self-center">
                    <p className="text-2xl font-bold tabular-nums leading-none text-[#1a7f4b]">{eur0(data.kpis.revenue)}</p>
                    <p className="text-[11px] text-[#6b6b63] mt-1">CA généré</p>
                  </div>
                </div>
              )}
            </div>
          </>
        )}

        {/* Bascule de vue */}
        <div className="flex items-center gap-1 w-fit rounded-xl p-0.5" style={{ background: '#efeeea' }}>
          {([['produit', 'Par produit'], ['demande', 'Par demande']] as const).map(([v, l]) => (
            <button key={v} onClick={() => setView(v)}
              className={`px-4 py-1.5 rounded-lg text-sm font-medium transition-colors ${view === v ? 'bg-white shadow-sm text-[#1a1a2e]' : 'text-[#6b6b63]'}`}>{l}</button>
          ))}
        </div>

        {/* Squelette tableau */}
        {loading && (
          <div className={`${CARD} p-4 space-y-3`}>
            {[0, 1, 2, 3].map(i => <div key={i} className="h-10 rounded-lg bg-[#f4f4f2] animate-pulse" />)}
          </div>
        )}

        {/* VUE PAR PRODUIT */}
        {!loading && data && view === 'produit' && (
          <div className={`${CARD} overflow-hidden max-w-4xl`}>
            <div className="px-4 py-2.5 border-b border-[#f0f0ee] grid grid-cols-[minmax(0,1fr)_84px_70px_70px_90px_96px] gap-2 text-[10px] font-semibold uppercase tracking-wide text-[#9b9b93]">
              <span>Produit</span><span className="text-right">En attente</span><span className="text-right">Prévenus</span><span className="text-right">Cmd.</span><span className="text-right">CA potentiel</span><span className="text-right">Dernière</span>
            </div>
            {data.products.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-[#9b9b93]">Aucune demande.</p>
            ) : data.products.map(p => {
              const key = p.product_id ?? p.product_name ?? '—'
              const isOpen = open.has(key)
              const ago = fmtAgo(p.last_request_at)
              return (
                <div key={key} className="border-b border-[#f4f4f2] last:border-0">
                  <button onClick={() => setOpen(s => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n })}
                    className="w-full grid grid-cols-[minmax(0,1fr)_84px_70px_70px_90px_96px] gap-2 items-center px-4 py-2.5 text-left hover:bg-[#faf9f8]">
                    <span className="flex items-center gap-2 min-w-0">
                      <ChevronRight size={14} className={`text-[#c0bfba] shrink-0 transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                      <Thumb src={p.image} />
                      <span className="text-sm font-medium text-[#1a1a2e] truncate">{p.product_name ?? '—'}</span>
                    </span>
                    <span className="text-right text-sm font-bold tabular-nums" style={{ color: p.pending > 0 ? '#b45309' : '#9b9b93' }}>{p.pending}</span>
                    <span className="text-right text-sm text-[#6b6b63] tabular-nums">{p.prevenus || '—'}</span>
                    <span className="text-right text-sm tabular-nums" style={{ color: p.commandes > 0 ? '#1a7f4b' : '#9b9b93' }}>{p.commandes || '—'}</span>
                    <span className="text-right text-sm text-[#1a1a2e] tabular-nums">{eur0(p.potential)}</span>
                    <span className="text-right text-xs text-[#9b9b93]" title={ago.exact}>{ago.rel}</span>
                  </button>
                  {isOpen && (
                    <div className="bg-[#fcfcfb] divide-y divide-[#f4f4f2]">
                      {p.variants.map(v => {
                        const vago = fmtAgo(v.last_request_at)
                        const barW = Math.round((v.pending / maxPending) * 100)
                        return (
                          <button key={(v.variant_id ?? v.variant_name) ?? '—'} onClick={() => openVariant(v.variant_name)}
                            className="w-full grid grid-cols-[minmax(0,1fr)_84px_70px_70px_90px_96px] gap-2 items-center px-4 py-2 pl-8 text-left hover:bg-[#f3f2ef] transition-colors">
                            <span className="flex items-center gap-2 min-w-0">
                              <Thumb src={v.image} size={26} />
                              <span className="text-sm text-[#4b4b53] truncate">{v.variant_name ?? '—'}</span>
                              {v.stock != null && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded-md shrink-0" style={{ color: v.stock > 0 ? '#1a7f4b' : '#c7293a', backgroundColor: v.stock > 0 ? '#dcf5e7' : '#fce8ea' }}>
                                  stock {v.stock > 0 ? v.stock : 0}
                                </span>
                              )}
                            </span>
                            <span className="text-right relative">
                              <span className="text-sm font-semibold tabular-nums relative z-10" style={{ color: v.pending > 0 ? '#b45309' : '#9b9b93' }}>{v.pending}</span>
                              <span className="absolute right-0 bottom-0 h-[3px] rounded-full bg-[#e7b486]" style={{ width: `${barW}%`, maxWidth: '72px' }} />
                            </span>
                            <span className="text-right text-sm text-[#6b6b63] tabular-nums">{v.prevenus || '—'}</span>
                            <span className="text-right text-sm tabular-nums" style={{ color: v.commandes > 0 ? '#1a7f4b' : '#9b9b93' }}>{v.commandes || '—'}</span>
                            <span className="text-right text-sm text-[#6b6b63] tabular-nums">{eur0(v.potential)}</span>
                            <span className="text-right text-xs text-[#9b9b93]" title={vago.exact}>{vago.rel}</span>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {/* VUE PAR DEMANDE */}
        {!loading && data && view === 'demande' && (
          <div className={`${CARD} overflow-hidden`}>
            <div className="px-4 py-2.5 border-b border-[#f0f0ee] flex items-center gap-2 flex-wrap">
              <div className="relative">
                <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#c0bfba]" />
                <input value={q} onChange={e => setQ(e.target.value)} placeholder="E-mail, produit ou coloris…"
                  className="w-60 rounded-xl border border-[#e8e4e0] pl-8 pr-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-[#aeb0c9]/40" />
              </div>
              <select value={statusFilter} onChange={e => setStatusFilter(e.target.value as '' | BisStatus)}
                className="rounded-xl border border-[#e8e4e0] bg-white px-3 py-1.5 text-xs text-[#1a1a2e] focus:outline-none">
                <option value="">Tous les statuts</option>
                {(Object.keys(STATUS) as BisStatus[]).map(s => <option key={s} value={s}>{STATUS[s].label}</option>)}
              </select>
              <span className="text-xs text-[#9b9b93]">{int(requests.length)} demande{requests.length > 1 ? 's' : ''}</span>
              <a href={exportHref} className="ml-auto flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#e8e4e0] text-xs font-medium text-[#6b6b63] hover:bg-[#f5f5f3]">
                <Download size={13} /> Export CSV
              </a>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-[#faf9f8] text-[10px] uppercase tracking-wide text-[#9b9b93]">
                  <tr>
                    <th className="text-left px-4 py-2 font-semibold">Produit · coloris</th>
                    <th className="text-left px-3 py-2 font-semibold">E-mail</th>
                    <th className="text-left px-3 py-2 font-semibold">Demande</th>
                    <th className="text-left px-3 py-2 font-semibold">Statut</th>
                    <th className="text-left px-3 py-2 font-semibold">E-mail envoyé</th>
                    <th className="text-left px-4 py-2 font-semibold">Commande</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f4f4f2]">
                  {requests.slice(0, 500).map(r => {
                    const ago = fmtAgo(r.requested_at)
                    const em = fmtAgo(r.emailed_at)
                    return (
                      <tr key={r.event_id} className="hover:bg-[#faf9f8]">
                        <td className="px-4 py-2">
                          <span className="flex items-center gap-2 min-w-0">
                            <Thumb src={r.image} size={28} />
                            <span className="min-w-0"><span className="text-[#1a1a2e]">{r.product_name ?? '—'}</span> <span className="text-[#9b9b93]">· {r.variant_name ?? '—'}</span></span>
                          </span>
                        </td>
                        <td className="px-3 py-2 text-[#4b4b53]">{r.email ?? '—'}</td>
                        <td className="px-3 py-2 text-xs text-[#6b6b63]" title={ago.exact}>{ago.rel}</td>
                        <td className="px-3 py-2"><Pill s={r.status} /></td>
                        <td className="px-3 py-2 text-xs text-[#6b6b63]" title={em.exact}>{r.emailed_at ? em.rel : '—'}</td>
                        <td className="px-4 py-2 text-xs">{r.order_name ? <span className="text-[#1a7f4b] font-medium">{r.order_name}{r.order_value ? ` · ${eur0(r.order_value)}` : ''}</span> : <span className="text-[#c0bfba]">—</span>}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              {requests.length === 0 && <p className="px-4 py-10 text-center text-sm text-[#9b9b93]">Aucune demande pour ce filtre.</p>}
              {requests.length > 500 && <p className="px-4 py-2 text-[11px] text-[#9b9b93]">… {int(requests.length - 500)} autres (affine la recherche ou exporte en CSV)</p>}
            </div>
          </div>
        )}

      </div>
    </div>
  )
}
