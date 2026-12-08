'use client'

export const dynamic = 'force-dynamic'

import { useState, useEffect, useCallback, useRef } from 'react'
import { createBrowserClient } from '@supabase/auth-helpers-nextjs'
import { useBrand } from '@/context/BrandContext'
import { FileText, Loader2, Check, Trash2, Ticket } from 'lucide-react'

const supabase = createBrowserClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
)

interface ImpMonth {
  month: string; ca: number; reverse: number; commission: number
  cogs: number; cogs_matched: number; cogs_total: number
  orders: number; products: number; unmatched: { product: string; qty: number }[]
}
interface SavedRow { id: string | number; month: string; source: string; amount: number; fees: number }
interface ImpPrice { variant_id: string; sku: string; product_title: string; price_ttc: number; payout_ht: number }
// CA reconstitué automatiquement par mois (daily_snapshots.private_sales_*)
interface AutoMonth { month: string; ca: number; ttc: number; orders: number; unpriced: number }

const fmtMonth = (m: string) => {
  const d = new Date(m)
  return isNaN(d.getTime()) ? 'Date inconnue' : d.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' })
}
const eur = (n: number) => `${Math.round(n).toLocaleString('fr-FR')} €`

export default function VentesPriveesPage() {
  const brand = useBrand()
  const [saved, setSaved] = useState<SavedRow[]>([])
  const [loading, setLoading] = useState(true)

  const [importing, setImporting] = useState(false)
  const [impMonths, setImpMonths] = useState<ImpMonth[] | null>(null)
  const [impPrices, setImpPrices] = useState<ImpPrice[]>([])
  const [impRange, setImpRange] = useState<{ from: string | null; to: string | null }>({ from: null, to: null })
  const [impError, setImpError] = useState<string | null>(null)
  const [auto, setAuto] = useState<AutoMonth[]>([])
  const [impSaving, setImpSaving] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const fileRef = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    setLoading(true)
    const { data } = await supabase.from('supplementary_revenue')
      .select('id, month, source, amount, fees').eq('brand', brand).order('month', { ascending: false })
    setSaved((data ?? []) as SavedRow[])
    // Ventes privées calculées automatiquement (commandes Shopify « choose » × grille de prix)
    const { data: days } = await supabase.from('daily_snapshots')
      .select('date, private_sales_ca, private_sales_ttc, private_sales_count, private_sales_unpriced')
      .eq('brand', brand).gt('private_sales_count', 0).order('date', { ascending: false })
    const byMonth = new Map<string, AutoMonth>()
    for (const d of (days ?? []) as { date: string; private_sales_ca: number; private_sales_ttc: number; private_sales_count: number; private_sales_unpriced: number }[]) {
      const m = d.date.slice(0, 7) + '-01'
      const a = byMonth.get(m) ?? { month: m, ca: 0, ttc: 0, orders: 0, unpriced: 0 }
      a.ca += Number(d.private_sales_ca) || 0; a.ttc += Number(d.private_sales_ttc) || 0
      a.orders += d.private_sales_count || 0; a.unpriced += d.private_sales_unpriced || 0
      byMonth.set(m, a)
    }
    setAuto([...byMonth.values()])
    setLoading(false)
  }, [brand])
  useEffect(() => { load() }, [load])

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (fileRef.current) fileRef.current.value = ''
    if (!file) return
    setImporting(true); setImpMonths(null)
    try {
      const csv = await file.text()
      const res = await fetch('/api/ventes-privees/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ csv }),
      })
      const d = await res.json()
      if (d.months) {
        setImpMonths(d.months)
        setImpPrices(d.prices ?? [])
        setImpRange({ from: d.from ?? null, to: d.to ?? null })
        setImpError(null)
      } else { setImpError(d.error ?? 'Import impossible') }
    } catch { setImpError('Import impossible') } finally { setImporting(false) }
  }

  // Enregistre la grille de prix et recalcule les jours de la vente : le CA Choose
  // est ensuite calculé AUTOMATIQUEMENT chaque jour (commandes Shopify « choose » à
  // 0 € × grille). Le coût produit et l'envoi viennent déjà de Shopify → plus de
  // saisie de COGS ici (avant : comptés deux fois).
  async function saveImport() {
    if (!impMonths) return
    setImpSaving('saving'); setImpError(null)
    try {
      const res = await fetch('/api/ventes-privees/apply', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand, source: 'Choose', prices: impPrices, from: impRange.from, to: impRange.to }),
      })
      const d = await res.json().catch(() => ({})) as { error?: string; days?: { date: string; private_sales_ca: number }[] }
      if (!res.ok) throw new Error(d.error ?? `HTTP ${res.status}`)
      // Les mois désormais calculés jour par jour ne doivent plus avoir de ligne
      // manuelle (sinon le CA serait compté deux fois).
      const autoMonths = new Set((d.days ?? []).filter(x => Number(x.private_sales_ca) > 0).map(x => x.date.slice(0, 7) + '-01'))
      for (const m of autoMonths) {
        await supabase.from('supplementary_revenue').delete().eq('brand', brand).eq('month', m).eq('source', 'Choose')
      }
      setImpSaving('saved'); setTimeout(() => { setImpSaving('idle'); setImpMonths(null) }, 1800)
      load()
    } catch (e) {
      setImpError(e instanceof Error ? e.message : 'Enregistrement impossible')
      setImpSaving('error'); setTimeout(() => setImpSaving('idle'), 3000)
    }
  }

  async function delRow(id: string | number) {
    await supabase.from('supplementary_revenue').delete().eq('id', id)
    load()
  }

  return (
    <div className="min-h-screen bg-[#faf9f8]">
      <main className="max-w-4xl mx-auto px-6 py-8 space-y-6">
        <div>
          <div className="flex items-center gap-2">
            <Ticket size={18} className="text-[#1a1a2e]" />
            <h1 className="text-xl font-bold text-[#1a1a18] tracking-tight">Ventes privées</h1>
          </div>
          <p className="text-sm text-[#6b6b63] mt-1">Choose : importe un export CSV au début de la vente (même partiel). Steero en tire les prix, puis calcule le CA chaque jour à partir des commandes Shopify à 0 € taguées « choose ».</p>
        </div>

        {/* Import */}
        <div className="bg-white rounded-[20px] shadow-[0_2px_16px_rgba(0,0,0,0.06)] overflow-hidden">
          <div className="px-6 py-4 border-b border-[#f0f0ee] flex items-center justify-between gap-3 flex-wrap">
            <div>
              <h2 className="text-sm font-semibold text-[#1a1a2e]">Importer un CSV Choose</h2>
              <p className="text-xs text-[#6b6b63] mt-0.5">Enregistre les prix Choose par produit (prix client et reversé) et recalcule les jours de la vente</p>
            </div>
            <input ref={fileRef} type="file" accept=".csv" onChange={handleFile} className="hidden" />
            <button onClick={() => fileRef.current?.click()} disabled={importing}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#1a1a2e] text-white text-sm font-semibold disabled:opacity-50">
              {importing ? <Loader2 size={15} className="animate-spin" /> : <FileText size={15} />}
              {importing ? 'Analyse…' : 'Importer CSV Choose'}
            </button>
          </div>

          {impMonths && (
            <div className="px-6 py-4 space-y-3">
              {impMonths.map(m => {
                return (
                  <div key={m.month} className="rounded-xl border border-[#e8e8e4] p-4">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-sm font-bold text-[#1a1a2e] capitalize">{fmtMonth(m.month)}</span>
                      <span className="text-[11px] text-[#9b9b93]">{m.orders} commandes · {m.products} produits</span>
                    </div>
                    <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm">
                      <span className="text-[#6b6b63]">CA (retail)</span><span className="text-right font-medium">{eur(m.ca)}</span>
                      <span className="text-[#6b6b63]">Commission Choose</span><span className="text-right text-[#c7293a]">− {eur(m.commission)}</span>
                      <span className="text-[#6b6b63]">Reversé HT (TTC compté au CA : × 1,2)</span><span className="text-right font-medium">{eur(m.reverse)}</span>
                      <span className="text-[#6b6b63]">Coût produit (estimé)</span><span className="text-right text-[#9b9b93]">{eur(m.cogs)} · déjà compté via Shopify</span>
                    </div>
                  </div>
                )
              })}
              <p className="text-xs text-[#6b6b63]">{impPrices.length} variantes avec un prix{impRange.from ? ` · vente du ${new Date(impRange.from).toLocaleDateString('fr-FR')} au ${new Date(impRange.to ?? impRange.from).toLocaleDateString('fr-FR')}` : ''}. Les commandes des jours suivants seront calculées automatiquement.</p>
              {impError && <p className="text-xs text-[#c7293a]">{impError}</p>}
              <div className="flex items-center justify-end gap-2">
                <button onClick={() => setImpMonths(null)} className="px-4 py-2 rounded-lg text-sm text-[#6b6b63] hover:bg-[#f0efec]">Annuler</button>
                <button onClick={saveImport} disabled={impSaving === 'saving'}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#1a7f4b] text-white text-sm font-semibold disabled:opacity-50">
                  {impSaving === 'saving' ? <Loader2 size={15} className="animate-spin" /> : impSaving === 'saved' ? <Check size={15} /> : null}
                  {impSaving === 'saving' ? 'Recalcul des jours…' : impSaving === 'saved' ? 'Enregistré' : 'Enregistrer les prix'}
                </button>
              </div>
            </div>
          )}
        </div>

        {impError && !impMonths && <p className="text-sm text-[#c7293a]">{impError}</p>}

        {/* Calcul automatique */}
        {auto.length > 0 && (
          <div className="bg-white rounded-[20px] shadow-[0_2px_16px_rgba(0,0,0,0.06)] overflow-hidden">
            <div className="px-6 py-4 border-b border-[#f0f0ee]">
              <h2 className="text-sm font-semibold text-[#1a1a2e]">Choose — calculé automatiquement</h2>
              <p className="text-xs text-[#6b6b63] mt-0.5">Commandes Shopify « choose » × prix importés · le reversé TTC (prix client − 20 % Choose) est compté au CA du dashboard, jour par jour</p>
            </div>
            <div className="px-6 py-3">
              <div className="grid grid-cols-[1fr_auto_auto_auto] gap-3 px-1 py-2 text-[10px] font-semibold uppercase tracking-wide text-[#9b9b93]">
                <span>Mois</span><span className="text-right">Commandes</span><span className="text-right">Ventes client</span><span className="text-right">Reversé TTC (CA)</span>
              </div>
              {auto.map(a => (
                <div key={a.month} className="px-1 py-2.5 border-t border-[#f5f5f3] text-sm">
                  <div className="grid grid-cols-[1fr_auto_auto_auto] gap-3 items-center">
                    <span className="font-medium capitalize text-[#1a1a2e]">{fmtMonth(a.month)}</span>
                    <span className="text-right tabular-nums">{a.orders}</span>
                    <span className="text-right tabular-nums text-[#6b6b63]">{eur(a.ttc)}</span>
                    <span className="text-right tabular-nums font-semibold text-[#1a7f4b]">{eur(a.ca)}</span>
                  </div>
                  {a.unpriced > 0 && (
                    <p className="text-[11px] text-[#b45309] mt-1">⚠️ {a.unpriced} article{a.unpriced > 1 ? 's' : ''} sans prix connu (produit absent des CSV importés) → réimporte un export Choose plus récent.</p>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Historique */}
        <div className="bg-white rounded-[20px] shadow-[0_2px_16px_rgba(0,0,0,0.06)] overflow-hidden">
          <div className="px-6 py-4 border-b border-[#f0f0ee]">
            <h2 className="text-sm font-semibold text-[#1a1a2e]">Saisies manuelles (anciennes campagnes)</h2>
            <p className="text-xs text-[#6b6b63] mt-0.5">Reversé encaissé (compté au CA) · coût produit non compté par Shopify (déduit du net)</p>
          </div>
          {loading ? (
            <div className="px-6 py-6 text-sm text-[#9b9b93]">Chargement…</div>
          ) : saved.length === 0 ? (
            <div className="px-6 py-10 text-center text-sm text-[#9b9b93]">Aucune vente privée enregistrée. Importe un CSV Choose ci-dessus.</div>
          ) : (
            <div className="px-6 py-3">
              <div className="grid grid-cols-[1fr_auto_auto_auto_32px] gap-3 px-1 py-2 text-[10px] font-semibold uppercase tracking-wide text-[#9b9b93]">
                <span>Mois · source</span><span className="text-right">Reversé</span><span className="text-right">COGS</span><span className="text-right">Profit</span><span />
              </div>
              {saved.map(r => (
                <div key={r.id} className="grid grid-cols-[1fr_auto_auto_auto_32px] gap-3 px-1 py-2.5 border-t border-[#f5f5f3] items-center text-sm">
                  <span className="text-[#1a1a2e]"><span className="font-medium capitalize">{fmtMonth(r.month)}</span> · <span className="text-[#6b6b63]">{r.source}</span></span>
                  <span className="text-right tabular-nums">{eur(r.amount)}</span>
                  <span className="text-right tabular-nums text-[#c7293a]">− {eur(r.fees)}</span>
                  <span className="text-right tabular-nums font-semibold text-[#1a7f4b]">{eur(r.amount - r.fees)}</span>
                  <button onClick={() => delRow(r.id)} className="w-6 h-6 flex items-center justify-center text-[#c7293a] hover:bg-[#fdecec] rounded"><Trash2 size={14} /></button>
                </div>
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  )
}
