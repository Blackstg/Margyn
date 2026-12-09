'use client'

export const dynamic = 'force-dynamic'

import ShopifyConnectCard from '@/components/settings/ShopifyConnectCard'
import React, { useState, useEffect, useCallback, useRef } from 'react'
import { createBrowserClient } from '@supabase/auth-helpers-nextjs'
import { Plus, Trash2, Check, Loader2, ChevronLeft, ChevronRight, Search, X, Pencil, FileText } from 'lucide-react'
import { useBrand } from '@/context/BrandContext'

// ─── Supabase ─────────────────────────────────────────────────────────────────

const supabase = createBrowserClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
)

// ─── Types ────────────────────────────────────────────────────────────────────

type BrandTab = 'bowa' | 'moom' | 'krom' | 'yone'
type SaveState = 'idle' | 'saving' | 'saved' | 'error'

interface CostRow {
  id: string
  dbId?: string
  label: string
  amount: string
}

interface Config {
  roasTarget: string
  stockThreshold: string
}

// ─── Constants ────────────────────────────────────────────────────────────────

const SENTINEL = '1900-01-01'

const BRAND_LABELS: Record<BrandTab, string> = {
  bowa: 'Bowa Concept',
  moom: 'Mōom Paris',
  krom: 'Krom',
  yone: 'Yone',
}

const DEFAULT_BOWA_TEAM: Omit<CostRow, 'id'>[] = [
  { label: 'Léa',      amount: '1300' },
  { label: 'Clem',     amount: '900'  },
  { label: 'Marine',   amount: '850'  },
  { label: 'Flo',      amount: '800'  },
  { label: 'Lennie',   amount: '500'  },
  { label: 'Valentin', amount: '450'  },
  { label: 'Satiana',  amount: '450'  },
]

const DEFAULT_BOWA_INFRA: Omit<CostRow, 'id'>[] = [
  { label: 'Dépôt Bourges', amount: '1233' },
  { label: 'Crédit Camion', amount: '545'  },
  { label: 'Crédit WV',     amount: '1268' },
  { label: 'Dépôt Yvrac',   amount: '1440' },
  { label: 'Crédit Clark',  amount: '184'  },
  { label: 'Compa',         amount: '650'  },
]

const DEFAULT_BOWA_FULFILLMENT_FIXED: Omit<CostRow, 'id'>[] = [
  { label: 'Khalid (livraison)', amount: '5000' },
]

const DEFAULT_BOWA_VARIABLE: Omit<CostRow, 'id'>[] = [
  { label: 'CB Frais Khalid', amount: '' },
  { label: 'CB Frais Enzo',   amount: '' },
  { label: 'Facture Enzo',    amount: '' },
  { label: 'Total Energie',   amount: '' },
]

const DEFAULT_SUPPLEMENTARY: Omit<CostRow, 'id'>[] = [
  { label: 'B2B Pennylane',     amount: '' },
  { label: 'Leroy Merlin (Adeo)', amount: '' },
  { label: 'Zettle (TPE Khalid)', amount: '' },
]
const FIXED_SUPP_LABELS = new Set(DEFAULT_SUPPLEMENTARY.map((s) => s.label))

const DEFAULT_MOOM_TEAM: Omit<CostRow, 'id'>[] = [
  { label: 'Ghiles',   amount: '1000' },
  { label: 'Marine',   amount: '850'  },
  { label: 'Clem',     amount: '700'  },
  { label: 'Flo',      amount: '800'  },
  { label: 'Valentin', amount: '450'  },
  { label: 'Satiana',  amount: '450'  },
]

const DEFAULT_MOOM_APPS: Omit<CostRow, 'id'>[] = [
  { label: 'Trackr',             amount: '8'   },
  { label: 'Hey Low Stock',      amount: '5'   },
  { label: 'Hextom Sales Boost', amount: '9'   },
  { label: 'Rivo Loyalty',       amount: '45'  },
  { label: 'Stamped Reviews',    amount: '17'  },
  { label: 'Timesact Pre-order', amount: '9'   },
  { label: 'ZipChat AI Chatbot', amount: '119' },
  { label: 'Sufio Invoices',     amount: '45'  },
  { label: 'Buddha Mega Menu',   amount: '9'   },
]

const DEFAULT_KROM_TEAM: Omit<CostRow, 'id'>[] = [
  { label: 'Flo', amount: '500' },
]

const DEFAULT_KROM_APPS: Omit<CostRow, 'id'>[] = [
  { label: 'Rapi Tracking',   amount: '14' },
  { label: 'ZipChat',         amount: '45' },
  { label: 'Trackr',          amount: '5'  },
  { label: 'Stamped Reviews', amount: '21' },
]

const DEFAULT_BOWA_APPS: Omit<CostRow, 'id'>[] = [
  { label: 'Essential Countdown Timer', amount: '28'  },
  { label: 'Minmaxify',                 amount: '9'   },
  { label: 'Rivo Loyalty',              amount: '45'  },
  { label: 'Timesact Pre-order',        amount: '19'  },
  { label: 'WOD PreOrder',              amount: '55'  },
  { label: 'Buddha Mega Menu',          amount: '9'   },
  { label: 'ShipX',                     amount: '9'   },
  { label: 'Sufio Invoices',            amount: '45'  },
  { label: 'Essential Free Shipping',   amount: '14'  },
  { label: 'Stamped Reviews',           amount: '21'  },
]

// ─── Helpers ──────────────────────────────────────────────────────────────────

function uid() { return Math.random().toString(36).slice(2) }

function currentMonthStart(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
}

function prevMonthStart(): string {
  const d = new Date()
  d.setDate(1)
  d.setMonth(d.getMonth() - 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
}

function shiftMonth(monthStr: string, delta: number): string {
  const d = new Date(monthStr + 'T00:00:00')
  d.setMonth(d.getMonth() + delta)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
}

function fmtMonthLabel(monthStr: string): string {
  const d = new Date(monthStr + 'T00:00:00')
  return d.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' })
}

function rowsFromDefaults(defs: Omit<CostRow, 'id'>[]): CostRow[] {
  return defs.map((d) => ({ ...d, id: uid() }))
}

interface DbCostRow { id: string; label: string; amount: number | null }

function rowsFromDb(rows: DbCostRow[]): CostRow[] {
  return rows.map((r) => ({ id: uid(), dbId: r.id, label: r.label, amount: String(r.amount ?? '') }))
}

function totalOf(rows: CostRow[]): number {
  return rows.reduce((sum, r) => sum + (parseFloat(r.amount) || 0), 0)
}

const fmtEur = (n: number) =>
  new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n)

// ─── SaveButton ───────────────────────────────────────────────────────────────

function SaveButton({ state, onClick }: { state: SaveState; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      disabled={state === 'saving' || state === 'saved'}
      className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all ${
        state === 'saved'  ? 'bg-[#f0edf8] text-[#6d6e8a] border border-[#c9b8d8]' :
        state === 'error'  ? 'bg-[#fde8ea] text-[#c7293a] border border-[#f5b8be]' :
        'bg-[#1a1a2e] text-white hover:bg-[#2d2d4a] border border-transparent'
      }`}
    >
      {state === 'saving' && <Loader2 size={14} className="animate-spin" />}
      {state === 'saved'  && <Check size={14} />}
      {state === 'saving' ? 'Enregistrement…' : state === 'saved' ? 'Enregistré' : state === 'error' ? 'Erreur' : 'Enregistrer'}
    </button>
  )
}

// ─── MonthNav ─────────────────────────────────────────────────────────────────

function MonthNav({ month, onChange, maxMonth }: { month: string; onChange: (m: string) => void; maxMonth?: string }) {
  const max = maxMonth ?? currentMonthStart()
  return (
    <div className="flex items-center gap-1">
      <button
        onClick={() => onChange(shiftMonth(month, -1))}
        className="p-1.5 rounded-lg text-[#6b6b63] hover:text-[#1a1a2e] hover:bg-[#f0f0ee] transition-all"
      >
        <ChevronLeft size={15} strokeWidth={2} />
      </button>
      <span className="text-sm font-semibold text-[#1a1a2e] w-36 text-center capitalize">
        {fmtMonthLabel(month)}
      </span>
      <button
        onClick={() => onChange(shiftMonth(month, 1))}
        disabled={month >= max}
        className="p-1.5 rounded-lg text-[#6b6b63] hover:text-[#1a1a2e] hover:bg-[#f0f0ee] transition-all disabled:opacity-30 disabled:cursor-not-allowed"
      >
        <ChevronRight size={15} strokeWidth={2} />
      </button>
    </div>
  )
}

// ─── FixedSubSection — read-only with inline edit toggle ─────────────────────

function FixedSubSection({
  title,
  note,
  rows,
  onRowChange,
  onAdd,
  onDelete,
  saveState,
  onSave,
}: {
  title: string
  note?: string
  rows: CostRow[]
  onRowChange: (id: string, field: 'label' | 'amount', value: string) => void
  onAdd: () => void
  onDelete: (id: string) => void
  saveState: SaveState
  onSave: () => void
}) {
  const [editing, setEditing] = useState(false)
  const total = totalOf(rows)

  return (
    <div className="border-b border-[#f0f0ee] last:border-0">
      <div className="flex items-center justify-between px-6 py-3">
        <div>
          <p className="text-sm font-medium text-[#1a1a2e]">{title}</p>
          {note && <p className="text-xs text-[#9b9b93] mt-0.5">{note}</p>}
        </div>
        <div className="flex items-center gap-3">
          <span className="text-sm font-semibold text-[#1a1a2e]">{fmtEur(total)}<span className="text-xs font-normal text-[#9b9b93]">/mois</span></span>
          {!editing && (
            <button
              onClick={() => setEditing(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-[#6b6b63] border border-[#e8e8e4] hover:border-[#1a1a2e] hover:text-[#1a1a2e] transition-all"
            >
              <Pencil size={11} strokeWidth={2} />
              Modifier
            </button>
          )}
        </div>
      </div>

      {/* Compact view */}
      {!editing && (
        <div className="px-6 pb-3 flex flex-wrap gap-x-4 gap-y-1">
          {rows.map((r) => (
            <span key={r.id} className="text-xs text-[#6b6b63]">
              {r.label} <span className="font-medium text-[#1a1a2e]">{fmtEur(parseFloat(r.amount) || 0)}</span>
            </span>
          ))}
        </div>
      )}

      {/* Edit mode */}
      {editing && (
        <div className="px-6 pb-4 space-y-2">
          {rows.map((row) => (
            <div key={row.id} className="flex items-center gap-3">
              <input
                type="text"
                value={row.label}
                onChange={(e) => onRowChange(row.id, 'label', e.target.value)}
                placeholder="Label"
                className="flex-1 text-sm text-[#1a1a18] bg-[#faf9f8] border border-[#e8e8e4] rounded-lg px-3 py-1.5 focus:border-[#1a1a2e] outline-none transition-colors"
              />
              <input
                type="number"
                value={row.amount}
                onChange={(e) => onRowChange(row.id, 'amount', e.target.value)}
                min="0"
                step="50"
                className="w-24 text-right text-sm text-[#1a1a18] bg-[#faf9f8] border border-[#e8e8e4] rounded-lg px-3 py-1.5 focus:border-[#1a1a2e] outline-none transition-colors"
              />
              <span className="text-xs text-[#6b6b63] shrink-0">€/mois</span>
              <button
                onClick={() => onDelete(row.id)}
                className="p-1.5 rounded-md text-[#6b6b63] hover:text-[#c7293a] hover:bg-[#fde8ea] transition-all"
              >
                <Trash2 size={13} strokeWidth={1.8} />
              </button>
            </div>
          ))}
          <button
            onClick={onAdd}
            className="inline-flex items-center gap-1.5 text-xs text-[#6b6b63] hover:text-[#1a1a2e] transition-colors mt-1"
          >
            <Plus size={12} strokeWidth={2} /> Ajouter une ligne
          </button>
          <div className="flex items-center justify-end gap-3 mt-3 pt-3 border-t border-[#f0f0ee]">
            <button
              onClick={() => setEditing(false)}
              className="text-sm text-[#6b6b63] hover:text-[#1a1a2e] transition-colors"
            >
              Annuler
            </button>
            <SaveButton
              state={saveState}
              onClick={() => { onSave(); if (saveState !== 'error') setTimeout(() => setEditing(false), 800) }}
            />
          </div>
        </div>
      )}
    </div>
  )
}

// ─── VariableSection — monthly inputs with fixed defaults + free rows ─────────

function VariableSection({
  title,
  note,
  rows,
  fixedLabels,
  onRowChange,
  onAdd,
  onDelete,
  saveState,
  onSave,
  loading,
  unit = '€',
}: {
  title: string
  note?: string
  rows: CostRow[]
  fixedLabels?: Set<string>
  onRowChange: (id: string, field: 'label' | 'amount', value: string) => void
  onAdd: () => void
  onDelete: (id: string) => void
  saveState: SaveState
  onSave: () => void
  loading?: boolean
  unit?: string
}) {
  const total = totalOf(rows)

  return (
    <div className="bg-white rounded-[20px] shadow-[0_2px_16px_rgba(0,0,0,0.06)] overflow-hidden">
      <div className="px-6 py-4 border-b border-[#f0f0ee]">
        <h3 className="text-sm font-semibold text-[#1a1a2e]">{title}</h3>
        {note && <p className="text-xs text-[#6b6b63] mt-0.5">{note}</p>}
      </div>

      <div className="divide-y divide-[#f0f0ee]">
        {loading ? (
          <div className="px-6 py-4 space-y-2">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-8 bg-[#f5f5f3] rounded-lg animate-pulse" />
            ))}
          </div>
        ) : rows.map((row) => (
          <div key={row.id} className="flex items-center gap-3 px-6 py-3">
            {fixedLabels?.has(row.label) ? (
              <span className="flex-1 text-sm text-[#1a1a18] font-medium">{row.label}</span>
            ) : (
              <input
                type="text"
                value={row.label}
                onChange={(e) => onRowChange(row.id, 'label', e.target.value)}
                placeholder="Libellé"
                className="flex-1 text-sm text-[#1a1a18] bg-transparent border-b border-transparent hover:border-[#e8e8e4] focus:border-[#1a1a18] outline-none transition-colors py-0.5"
              />
            )}
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                value={row.amount}
                onChange={(e) => onRowChange(row.id, 'amount', e.target.value)}
                min="0"
                step="50"
                placeholder="0"
                className="w-28 text-right text-sm text-[#1a1a18] bg-[#faf9f8] border border-[#e8e8e4] rounded-lg px-3 py-1.5 focus:border-[#1a1a2e] outline-none transition-colors"
              />
              <span className="text-xs text-[#6b6b63] shrink-0">{unit}</span>
            </div>
            {!fixedLabels?.has(row.label) && (
              <button
                onClick={() => onDelete(row.id)}
                className="p-1.5 rounded-md text-[#6b6b63] hover:text-[#c7293a] hover:bg-[#fde8ea] transition-all"
              >
                <Trash2 size={13} strokeWidth={1.8} />
              </button>
            )}
            {fixedLabels?.has(row.label) && <div className="w-7" />}
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between px-6 py-4 border-t border-[#f0f0ee] bg-[#f8f8f6]">
        <div className="flex items-center gap-3">
          <button
            onClick={onAdd}
            className="inline-flex items-center gap-1.5 text-xs text-[#6b6b63] hover:text-[#1a1a2e] transition-colors"
          >
            <Plus size={12} strokeWidth={2} /> Ajouter une ligne
          </button>
          {total > 0 && (
            <span className="text-xs text-[#6b6b63]">
              Total : <span className="font-semibold text-[#1a1a18]">{fmtEur(total)}</span>
            </span>
          )}
        </div>
        <SaveButton state={saveState} onClick={onSave} />
      </div>
    </div>
  )
}

// ─── ExclusionSection ─────────────────────────────────────────────────────────

function ExclusionSection({ brand }: { brand: BrandTab }) {
  const [excluded, setExcluded]     = useState<string[]>([])
  const [query, setQuery]           = useState('')
  const [results, setResults]       = useState<string[]>([])
  const [open, setOpen]             = useState(false)
  const [searching, setSearching]   = useState(false)
  const wrapperRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    async function init() {
      const [{ data: excl }, { data: strapProducts }] = await Promise.all([
        supabase.from('product_exclusions').select('product_title').eq('brand', brand),
        supabase.from('products').select('title').eq('brand', brand).ilike('title', '%Strap%'),
      ])
      const currentExcluded = (excl ?? []).map((r) => r.product_title)
      const strapTitles = [...new Set((strapProducts ?? []).map((r) => r.title))]
      const toAdd = strapTitles.filter((t) => !currentExcluded.includes(t))
      if (toAdd.length > 0) {
        const { error } = await supabase.from('product_exclusions').upsert(
          toAdd.map((product_title) => ({ brand, product_title })),
          { onConflict: 'brand,product_title' }
        )
        setExcluded(error ? currentExcluded : [...currentExcluded, ...toAdd])
      } else {
        setExcluded(currentExcluded)
      }
    }
    init()
  }, [brand])

  useEffect(() => {
    if (!query.trim()) { setResults([]); setOpen(false); return }
    const timer = setTimeout(async () => {
      setSearching(true)
      const { data } = await supabase
        .from('products').select('title').eq('brand', brand).ilike('title', `%${query}%`).limit(8)
      setResults((data ?? []).map((r) => r.title))
      setOpen(true)
      setSearching(false)
    }, 300)
    return () => clearTimeout(timer)
  }, [query, brand])

  useEffect(() => {
    function handle(e: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handle)
    return () => document.removeEventListener('mousedown', handle)
  }, [])

  async function addExclusion(title: string) {
    const { error } = await supabase.from('product_exclusions').upsert({ brand, product_title: title }, { onConflict: 'brand,product_title' })
    if (!error) setExcluded((prev) => [...prev, title])
    setQuery(''); setResults([]); setOpen(false)
  }

  async function removeExclusion(title: string) {
    const { error } = await supabase.from('product_exclusions').delete().eq('brand', brand).eq('product_title', title)
    if (!error) setExcluded((prev) => prev.filter((t) => t !== title))
  }

  const available = results.filter((t) => !excluded.includes(t))

  return (
    <div className="bg-white rounded-[20px] shadow-[0_2px_16px_rgba(0,0,0,0.06)]">
      <div className="px-6 py-4 border-b border-[#f0f0ee] rounded-t-[20px]">
        <h3 className="text-sm font-semibold text-[#1a1a2e]">Produits exclus du suivi</h3>
        <p className="text-xs text-[#6b6b63] mt-0.5">Ces produits n&apos;apparaissent pas dans Meilleures ventes ni Stock critique</p>
      </div>
      <div ref={wrapperRef} className="px-6 py-4 border-b border-[#f0f0ee] relative">
        <div className="relative">
          <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#9b9b93]" />
          {searching && <Loader2 size={13} className="absolute right-3 top-1/2 -translate-y-1/2 text-[#9b9b93] animate-spin" />}
          <input
            type="text" value={query}
            onChange={(e) => setQuery(e.target.value)}
            onFocus={() => available.length > 0 && setOpen(true)}
            placeholder="Rechercher un produit à exclure…"
            className="w-full pl-8 pr-8 py-2 text-sm border border-[#e8e8e4] rounded-lg focus:border-[#1a1a2e] outline-none transition-colors bg-[#faf9f8]"
          />
        </div>
        {open && available.length > 0 && (
          <div className="absolute left-6 right-6 top-[calc(100%-8px)] mt-1 bg-white border border-[#e8e8e4] rounded-xl shadow-[0_8px_24px_rgba(0,0,0,0.12)] z-50 max-h-[240px] overflow-y-auto">
            {available.map((title) => (
              <button key={title} onMouseDown={(e) => e.preventDefault()} onClick={() => addExclusion(title)}
                className="w-full text-left px-4 py-2.5 text-sm text-[#1a1a2e] hover:bg-[#faf9f8] transition-colors flex items-center justify-between gap-2 border-b border-[#f0f0ee] last:border-0">
                <span className="truncate">{title}</span>
                <span className="text-[10px] text-[#aeb0c9] font-medium shrink-0">Exclure</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="px-6 py-4 rounded-b-[20px]">
        {excluded.length === 0 ? (
          <p className="text-sm text-[#9b9b93]">Aucun produit exclu.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {excluded.map((title) => (
              <span key={title} className="inline-flex items-center gap-1.5 pl-3 pr-1.5 py-1 rounded-full bg-[#f5f0f2] text-xs font-medium text-[#1a1a2e] max-w-[260px]">
                <span className="truncate">{title}</span>
                <button onClick={() => removeExclusion(title)} className="shrink-0 w-4 h-4 rounded-full flex items-center justify-center text-[#9b9b93] hover:text-[#c7293a] hover:bg-[#fde8ea] transition-all">
                  <X size={10} strokeWidth={2.5} />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ─── InvoiceSettingsSection ───────────────────────────────────────────────────

interface InvoiceSettings {
  company_name:  string
  address_line1: string
  address_line2: string
  city:          string
  zip:           string
  country:       string
  vat_number:    string
  siret:         string
  email:         string
  phone:         string
  logo_url:      string
  tva_rate:      string
  tva_enabled:   boolean
  payment_terms: string
  footer_notes:  string
  color_primary: string
  bank_iban:     string
  bank_bic:      string
  logo_size:     number
}

const INVOICE_DEFAULTS: InvoiceSettings = {
  company_name: '', address_line1: '', address_line2: '', city: '', zip: '',
  country: 'France', vat_number: '', siret: '', email: '', phone: '',
  logo_url: '', tva_rate: '20', tva_enabled: true,
  payment_terms: '30 jours nets', footer_notes: '', color_primary: '#1a1a2e',
  bank_iban: '', bank_bic: '', logo_size: 36,
}

function InvoiceSettingsSection({ brand }: { brand: BrandTab }) {
  const [form, setForm]       = useState<InvoiceSettings>(INVOICE_DEFAULTS)
  const [saveState, setSave]  = useState<SaveState>('idle')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    setLoading(true)
    fetch(`/api/billing/settings?brand=${brand}`)
      .then(r => r.json())
      .then(({ settings }) => {
        if (settings) {
          setForm({
            ...INVOICE_DEFAULTS,
            ...settings,
            tva_rate:  String(settings.tva_rate ?? 20),
            logo_size: settings.logo_size ?? 36,
          })
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [brand])

  function set(k: keyof InvoiceSettings, v: string | boolean | number) {
    setForm(prev => ({ ...prev, [k]: v }))
  }

  async function save() {
    setSave('saving')
    try {
      const body = { ...form, tva_rate: parseFloat(form.tva_rate) || 20 }
      const res  = await fetch(`/api/billing/settings?brand=${brand}`, {
        method:  'PUT',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(body),
      })
      const data = await res.json()
      if (data.error) throw new Error(data.error)
      setSave('saved')
      setTimeout(() => setSave('idle'), 2500)
    } catch {
      setSave('error')
      setTimeout(() => setSave('idle'), 3000)
    }
  }

  if (loading) {
    return (
      <div className="bg-white rounded-[20px] shadow-[0_2px_16px_rgba(0,0,0,0.06)] h-32 animate-pulse" />
    )
  }

  return (
    <div className="bg-white rounded-[20px] shadow-[0_2px_16px_rgba(0,0,0,0.06)] overflow-hidden">
      <div className="px-6 py-4 border-b border-[#f0f0ee] flex items-center gap-2">
        <FileText size={15} strokeWidth={1.8} className="text-[#6b6b63]" />
        <div>
          <h3 className="text-sm font-semibold text-[#1a1a2e]">Paramètres de facturation</h3>
          <p className="text-xs text-[#6b6b63] mt-0.5">Informations émetteur sur les factures PDF</p>
        </div>
      </div>

      <div className="divide-y divide-[#f0f0ee]">
        {/* Company */}
        <div className="px-6 py-4">
          <p className="text-xs font-semibold text-[#9b9b93] uppercase tracking-wider mb-3">Société</p>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Nom de la société" value={form.company_name} onChange={v => set('company_name', v)} />
            <Field label="URL du logo" value={form.logo_url} onChange={v => set('logo_url', v)} placeholder="https://..." />
            <Field label="SIRET" value={form.siret} onChange={v => set('siret', v)} />
            <Field label="N° TVA intracommunautaire" value={form.vat_number} onChange={v => set('vat_number', v)} />
            <Field label="Email" value={form.email} onChange={v => set('email', v)} type="email" />
            <Field label="Téléphone" value={form.phone} onChange={v => set('phone', v)} />
          </div>
          {/* Logo size slider */}
          <div className="mt-4">
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-medium text-[#6b6b63]">Taille du logo</label>
              <span className="text-xs font-semibold text-[#1a1a2e]">{form.logo_size} px</span>
            </div>
            <input
              type="range" min={20} max={80} step={2}
              value={form.logo_size}
              onChange={e => set('logo_size', parseInt(e.target.value))}
              className="w-full accent-[#1a1a2e]"
            />
            <div className="flex justify-between text-[10px] text-[#c0c0b8] mt-0.5">
              <span>Petit</span><span>Grand</span>
            </div>
            {form.logo_url && (
              <div className="mt-3 p-3 bg-[#faf9f8] border border-[#e8e8e4] rounded-lg flex items-center gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={form.logo_url} alt="logo preview" style={{ height: form.logo_size, objectFit: 'contain' }} />
                <span className="text-xs text-[#9b9b93]">Aperçu</span>
              </div>
            )}
          </div>
        </div>

        {/* Address */}
        <div className="px-6 py-4">
          <p className="text-xs font-semibold text-[#9b9b93] uppercase tracking-wider mb-3">Adresse</p>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Ligne 1" value={form.address_line1} onChange={v => set('address_line1', v)} className="col-span-2" />
            <Field label="Ligne 2" value={form.address_line2} onChange={v => set('address_line2', v)} className="col-span-2" />
            <Field label="Code postal" value={form.zip} onChange={v => set('zip', v)} />
            <Field label="Ville" value={form.city} onChange={v => set('city', v)} />
            <Field label="Pays" value={form.country} onChange={v => set('country', v)} />
          </div>
        </div>

        {/* TVA */}
        <div className="px-6 py-4">
          <p className="text-xs font-semibold text-[#9b9b93] uppercase tracking-wider mb-3">TVA</p>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.tva_enabled}
                  onChange={e => set('tva_enabled', e.target.checked)}
                  className="sr-only peer"
                />
                <div className="w-9 h-5 bg-[#e8e8e4] peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-[#1a1a2e]"></div>
              </label>
              <span className="text-sm text-[#1a1a2e] font-medium">TVA applicable</span>
            </div>
            {form.tva_enabled && (
              <div className="flex items-center gap-2">
                <input
                  type="number" value={form.tva_rate}
                  onChange={e => set('tva_rate', e.target.value)}
                  min="0" max="100" step="0.1"
                  className="w-20 text-right text-sm text-[#1a1a18] border border-[#e8e8e4] rounded-lg px-3 py-1.5 focus:border-[#1a1a2e] focus:outline-none transition-colors"
                />
                <span className="text-xs text-[#6b6b63]">%</span>
              </div>
            )}
          </div>
        </div>

        {/* Paiement */}
        <div className="px-6 py-4">
          <p className="text-xs font-semibold text-[#9b9b93] uppercase tracking-wider mb-3">Paiement</p>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Conditions de paiement" value={form.payment_terms} onChange={v => set('payment_terms', v)} />
            <div style={{ display: 'flex', gap: 8 }}>
              <div style={{ flex: 1 }}>
                <Field label="Couleur principale" value={form.color_primary} onChange={v => set('color_primary', v)} />
              </div>
              {form.color_primary && /^#[0-9a-fA-F]{6}$/.test(form.color_primary) && (
                <div className="w-9 h-9 rounded-lg border border-[#e8e8e4] mt-5 shrink-0" style={{ backgroundColor: form.color_primary }} />
              )}
            </div>
            <Field label="IBAN" value={form.bank_iban} onChange={v => set('bank_iban', v)} className="col-span-2" />
            <Field label="BIC" value={form.bank_bic} onChange={v => set('bank_bic', v)} />
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4">
          <label className="block text-xs font-medium text-[#6b6b63] mb-1">Notes de bas de page</label>
          <textarea
            value={form.footer_notes}
            onChange={e => set('footer_notes', e.target.value)}
            rows={2}
            placeholder="Ex: Société au capital de 10 000€ — RCS Paris B 123 456 789"
            className="w-full text-sm text-[#1a1a18] bg-[#faf9f8] border border-[#e8e8e4] rounded-lg px-3 py-2 focus:border-[#1a1a2e] focus:outline-none transition-colors resize-none"
          />
        </div>
      </div>

      <div className="flex justify-end px-6 py-4 border-t border-[#f0f0ee] bg-[#f8f8f6]">
        <SaveButton state={saveState} onClick={save} />
      </div>
    </div>
  )
}

function Field({
  label, value, onChange, placeholder, type = 'text', className,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  placeholder?: string
  type?: string
  className?: string
}) {
  return (
    <div className={className}>
      <label className="block text-xs font-medium text-[#6b6b63] mb-1">{label}</label>
      <input
        type={type}
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full text-sm text-[#1a1a18] bg-[#faf9f8] border border-[#e8e8e4] rounded-lg px-3 py-1.5 focus:border-[#1a1a2e] focus:outline-none transition-colors"
      />
    </div>
  )
}

// ─── TrackingSettingsSection ──────────────────────────────────────────────────

interface TrackingSettings {
  brand_website:        string
  show_products:        boolean
  show_address:         boolean
  show_tracking_number: boolean
  show_tracking_link:   boolean
  estimated_days_min:   number
  estimated_days_max:   number
}

const TRACKING_DEFAULTS: TrackingSettings = {
  brand_website:        '',
  show_products:        true,
  show_address:         true,
  show_tracking_number: true,
  show_tracking_link:   true,
  estimated_days_min:   10,
  estimated_days_max:   15,
}

const BRAND_DELIVERY_DEFAULTS: Record<string, { estimated_days_min: number; estimated_days_max: number }> = {
  moom: { estimated_days_min: 8,  estimated_days_max: 10 },
  krom: { estimated_days_min: 12, estimated_days_max: 14 },
}

const CARRIER_LABELS: Record<string, string> = {
  colissimo:     'Colissimo',
  'colis-prive': 'Colis Privé',
  gofo:          'Gofo',
}

function TrackingSettingsSection({ brand }: { brand: BrandTab }) {
  const [form, setForm]           = useState<TrackingSettings>(TRACKING_DEFAULTS)
  const [save, setSave]           = useState<SaveState>('idle')
  const [carrierLogos, setCarrierLogos] = useState<Record<string, string>>({})
  const [uploading, setUploading] = useState<string | null>(null)

  useEffect(() => {
    const brandDefaults = { ...TRACKING_DEFAULTS, ...(BRAND_DELIVERY_DEFAULTS[brand] ?? {}) }
    fetch(`/api/tracking/settings?brand=${brand}`)
      .then((r) => r.json())
      .then((d) => {
        if (d.settings) setForm({ ...brandDefaults, ...d.settings })
        else setForm(brandDefaults)
      })
      .catch(() => null)
    // Load carrier logos (shared across brands)
    fetch('/api/tracking/carrier-logos')
      .then((r) => r.json())
      .then((d) => { if (d.logos) setCarrierLogos(d.logos) })
      .catch(() => null)
  }, [brand])

  async function handleLogoUpload(carrierId: string, file: File) {
    setUploading(carrierId)
    try {
      const fd = new FormData()
      fd.append('file', file)
      const res  = await fetch(`/api/tracking/carrier-logos?id=${carrierId}`, { method: 'POST', body: fd })
      const data = await res.json() as { url?: string; error?: string }
      if (data.url) setCarrierLogos((prev) => ({ ...prev, [carrierId]: data.url! + '?t=' + Date.now() }))
    } catch { /* ignore */ } finally {
      setUploading(null)
    }
  }

  function setField(k: keyof TrackingSettings, v: string | boolean | number) {
    setForm((prev) => ({ ...prev, [k]: v }))
  }

  async function handleSave() {
    setSave('saving')
    try {
      const res = await fetch(`/api/tracking/settings?brand=${brand}`, {
        method:  'PUT',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(form),
      })
      setSave(res.ok ? 'saved' : 'error')
      setTimeout(() => setSave('idle'), 2500)
    } catch {
      setSave('error')
      setTimeout(() => setSave('idle'), 2500)
    }
  }

  const trackingUrl = typeof window !== 'undefined'
    ? `${window.location.origin}/tracking/${brand}`
    : `/tracking/${brand}`

  return (
    <section style={{ background: '#fff', borderRadius: 16, border: '1px solid #ececea' }} className="p-6 space-y-5">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="text-[15px] font-semibold text-[#1a1a18]">Page de suivi de commande</h2>
          <a href={trackingUrl} target="_blank" rel="noopener noreferrer"
            className="text-xs text-[#6b6b63] hover:text-[#1a1a2e] underline underline-offset-2 transition-colors">
            {trackingUrl}
          </a>
        </div>
        <button
          onClick={handleSave} disabled={save === 'saving'}
          style={{ borderRadius: 10, background: save === 'saved' ? '#22c55e' : save === 'error' ? '#ef4444' : '#1a1a2e', color: '#fff' }}
          className="px-4 py-2 text-sm font-medium transition-colors shrink-0 disabled:opacity-60"
        >
          {save === 'saving' ? 'Enregistrement…' : save === 'saved' ? 'Enregistré ✓' : save === 'error' ? 'Erreur' : 'Enregistrer'}
        </button>
      </div>

      {/* Site web */}
      <div>
        <p className="text-xs font-semibold text-[#9b9b93] uppercase tracking-wide mb-2">Lien site web</p>
        <p className="text-xs text-[#9b9b93] mb-2">Le logo et les couleurs sont repris automatiquement depuis vos paramètres de facturation.</p>
        <input
          type="url" value={form.brand_website} placeholder="https://…"
          onChange={(e) => setField('brand_website', e.target.value)}
          style={{ borderRadius: 10, border: '1px solid #ececea' }}
          className="w-full px-3 py-2 text-sm outline-none focus:border-[#1a1a2e] transition-colors bg-[#fafafa]"
        />
      </div>

      {/* Délai estimé */}
      <div className="space-y-3">
        <p className="text-xs font-semibold text-[#9b9b93] uppercase tracking-wide">Délai de livraison estimé</p>
        <div className="flex items-center gap-3">
          <div className="flex-1">
            <label className="block text-xs text-[#9b9b93] mb-1">Minimum (jours ouvrés)</label>
            <input
              type="number" min={1} max={60} value={form.estimated_days_min}
              onChange={(e) => setField('estimated_days_min', parseInt(e.target.value) || 8)}
              style={{ borderRadius: 10, border: '1px solid #ececea' }}
              className="w-full px-3 py-2 text-sm outline-none focus:border-[#1a1a2e] transition-colors bg-[#fafafa]"
            />
          </div>
          <span className="text-sm text-[#9b9b93] mt-5">—</span>
          <div className="flex-1">
            <label className="block text-xs text-[#9b9b93] mb-1">Maximum (jours ouvrés)</label>
            <input
              type="number" min={1} max={60} value={form.estimated_days_max}
              onChange={(e) => setField('estimated_days_max', parseInt(e.target.value) || 10)}
              style={{ borderRadius: 10, border: '1px solid #ececea' }}
              className="w-full px-3 py-2 text-sm outline-none focus:border-[#1a1a2e] transition-colors bg-[#fafafa]"
            />
          </div>
        </div>
      </div>

      {/* Fonctionnalités */}
      <div className="space-y-3">
        <p className="text-xs font-semibold text-[#9b9b93] uppercase tracking-wide">Fonctionnalités affichées</p>
        <div className="space-y-2">
          {([
            ['show_products',        'Liste des produits commandés'],
            ['show_address',         'Adresse de livraison'],
            ['show_tracking_number', 'Numéro de suivi transporteur'],
            ['show_tracking_link',   'Lien "Suivre mon colis"'],
          ] as [keyof TrackingSettings, string][]).map(([k, label]) => (
            <label key={k} className="flex items-center gap-3 cursor-pointer group">
              <div
                onClick={() => setField(k, !form[k])}
                style={{
                  width: 36, height: 20, borderRadius: 999, cursor: 'pointer', flexShrink: 0,
                  background: form[k] ? '#1a1a2e' : '#e0e0dc',
                  position: 'relative', transition: 'background 0.2s',
                }}
              >
                <div style={{
                  position: 'absolute', top: 2, left: form[k] ? 18 : 2,
                  width: 16, height: 16, borderRadius: '50%', background: '#fff',
                  transition: 'left 0.2s', boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                }} />
              </div>
              <span className="text-sm text-[#1a1a18]">{label}</span>
            </label>
          ))}
        </div>
      </div>

      {/* Logos transporteurs */}
      <div className="space-y-3">
        <p className="text-xs font-semibold text-[#9b9b93] uppercase tracking-wide">Logos des transporteurs</p>
        <p className="text-xs text-[#9b9b93]">Communs à toutes les marques. Formats acceptés&nbsp;: PNG, JPG, SVG, WebP.</p>
        <div className="space-y-2">
          {Object.entries(CARRIER_LABELS).map(([id, label]) => (
            <div key={id} className="flex items-center gap-3">
              {/* Preview */}
              <div style={{ width: 44, height: 44, borderRadius: 10, border: '1px solid #ececea', background: '#fafafa', flexShrink: 0, overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {carrierLogos[id]
                  ? <img src={carrierLogos[id]} alt={label} style={{ width: 36, height: 36, objectFit: 'contain' }} />
                  : <span style={{ fontSize: 11, color: '#c0c0b8', fontWeight: 600 }}>?</span>
                }
              </div>
              {/* Label */}
              <span className="text-sm font-medium text-[#1a1a18] flex-1">{label}</span>
              {/* Upload button */}
              <label style={{ cursor: 'pointer' }}>
                <input
                  type="file" accept="image/*" className="sr-only"
                  disabled={uploading === id}
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    if (file) handleLogoUpload(id, file)
                    e.target.value = ''
                  }}
                />
                <span style={{
                  display: 'inline-flex', alignItems: 'center', gap: 5,
                  borderRadius: 8, border: '1px solid #ececea', background: '#fff',
                  padding: '6px 12px', fontSize: 12, fontWeight: 600,
                  color: uploading === id ? '#9b9b93' : '#1a1a18',
                  cursor: uploading === id ? 'not-allowed' : 'pointer',
                }}>
                  {uploading === id ? 'Envoi…' : carrierLogos[id] ? 'Remplacer' : 'Importer'}
                </span>
              </label>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

// ─── Page ─────────────────────────────────────────────────────────────────────

type FixedKey = 'bowaTeam' | 'bowaInfra' | 'bowaFulfillmentFixed'
type AppKey   = 'bowaApp' | 'moomTeam' | 'moomApp' | 'kromTeam' | 'kromApp' | 'yoneTeam' | 'yoneApp'
type AllKey   = FixedKey | AppKey

export default function SettingsPage() {
  const activeBrand = useBrand()

  // ── Fixed sentinel rows ──────────────────────────────────────────────────
  const [fixedRows, setFixedRows] = useState<Record<AllKey, CostRow[]>>({
    bowaTeam:            rowsFromDefaults(DEFAULT_BOWA_TEAM),
    bowaInfra:           rowsFromDefaults(DEFAULT_BOWA_INFRA),
    bowaFulfillmentFixed:rowsFromDefaults(DEFAULT_BOWA_FULFILLMENT_FIXED),
    bowaApp:             rowsFromDefaults(DEFAULT_BOWA_APPS),
    moomTeam:            rowsFromDefaults(DEFAULT_MOOM_TEAM),
    moomApp:             rowsFromDefaults(DEFAULT_MOOM_APPS),
    kromTeam:            rowsFromDefaults(DEFAULT_KROM_TEAM),
    kromApp:             rowsFromDefaults(DEFAULT_KROM_APPS),
    yoneTeam:            [],
    yoneApp:             [],
  })
  const [fixedSave, setFixedSave] = useState<Record<AllKey, SaveState>>({
    bowaTeam: 'idle', bowaInfra: 'idle', bowaFulfillmentFixed: 'idle',
    bowaApp: 'idle', moomTeam: 'idle', moomApp: 'idle', kromTeam: 'idle', kromApp: 'idle', yoneTeam: 'idle', yoneApp: 'idle',
  })

  // ── Monthly variable charges (bowa only) ─────────────────────────────────
  const [selectedMonth, setSelectedMonth]   = useState<string>(prevMonthStart)
  const [varRows, setVarRows]               = useState<CostRow[]>(rowsFromDefaults(DEFAULT_BOWA_VARIABLE))
  const [varSave, setVarSave]               = useState<SaveState>('idle')
  const [varLoading, setVarLoading]         = useState(false)
  // Import des charges variables depuis la feuille Google Sheets publiée.
  const [sheetImport, setSheetImport]       = useState<'idle' | 'loading' | 'done' | 'error'>('idle')
  const [sheetMsg, setSheetMsg]             = useState<string>('')

  // ── Monthly supplementary CA (bowa only) ─────────────────────────────────
  const [suppRows, setSuppRows]             = useState<CostRow[]>(rowsFromDefaults(DEFAULT_SUPPLEMENTARY))
  const [suppSave, setSuppSave]             = useState<SaveState>('idle')
  const [suppLoading, setSuppLoading]       = useState(false)

  // ── Shipping (moom / krom) ───────────────────────────────────────────────
  const [shippingCosts, setShippingCosts]   = useState<Record<BrandTab, string>>({ bowa: '17', moom: '17', krom: '27.21', yone: '0' })
  const [shippingSave, setShippingSave]     = useState<Record<BrandTab, SaveState>>({ bowa: 'idle', moom: 'idle', krom: 'idle', yone: 'idle' })
  const [extraItemCosts, setExtraItemCosts] = useState<Record<BrandTab, string>>({ bowa: '0', moom: '0', krom: '0', yone: '0' })

  // ── Config ───────────────────────────────────────────────────────────────
  const [config, setConfig]                 = useState<Config>({ roasTarget: '3.0', stockThreshold: '20' })
  const [configSave, setConfigSave]         = useState<SaveState>('idle')
  const [loading, setLoading]               = useState(true)

  // ─── Load sentinel costs ──────────────────────────────────────────────────

  const loadFixed = useCallback(async () => {
    setLoading(true)
    const [{ data }, { data: shippingData }] = await Promise.all([
      supabase.from('fixed_costs').select('id, label, amount, category, brand').eq('month', SENTINEL),
      supabase.from('brand_settings').select('brand, shipping_cost_per_order, extra_item_cost'),
    ])

    const get = (brand: string, category: string) =>
      (data ?? []).filter((r) => r.brand === brand && r.category === category)

    const bowaTeamDb        = get('bowa', 'team')
    const bowaInfraDb       = get('bowa', 'infra')
    const bowaFulfillmentDb = get('bowa', 'fulfillment')
    const bowaAppDb         = get('bowa', 'app')
    const moomTeamDb        = get('moom', 'team')
    const moomAppDb         = get('moom', 'app')
    const kromTeamDb        = get('krom', 'team')
    const kromAppDb         = get('krom', 'app')
    const yoneTeamDb        = get('yone', 'team')
    const yoneAppDb         = get('yone', 'app')

    setFixedRows((prev) => ({
      ...prev,
      bowaTeam:             bowaTeamDb.length        > 0 ? rowsFromDb(bowaTeamDb)        : rowsFromDefaults(DEFAULT_BOWA_TEAM),
      bowaInfra:            bowaInfraDb.length       > 0 ? rowsFromDb(bowaInfraDb)       : rowsFromDefaults(DEFAULT_BOWA_INFRA),
      bowaFulfillmentFixed: bowaFulfillmentDb.length > 0 ? rowsFromDb(bowaFulfillmentDb) : rowsFromDefaults(DEFAULT_BOWA_FULFILLMENT_FIXED),
      bowaApp:              bowaAppDb.length         > 0 ? rowsFromDb(bowaAppDb)         : rowsFromDefaults(DEFAULT_BOWA_APPS),
      moomTeam:             moomTeamDb.length        > 0 ? rowsFromDb(moomTeamDb)        : rowsFromDefaults(DEFAULT_MOOM_TEAM),
      moomApp:              moomAppDb.length         > 0 ? rowsFromDb(moomAppDb)         : rowsFromDefaults(DEFAULT_MOOM_APPS),
      kromTeam:             kromTeamDb.length        > 0 ? rowsFromDb(kromTeamDb)        : rowsFromDefaults(DEFAULT_KROM_TEAM),
      kromApp:              kromAppDb.length         > 0 ? rowsFromDb(kromAppDb)         : rowsFromDefaults(DEFAULT_KROM_APPS),
      yoneTeam:             rowsFromDb(yoneTeamDb),
      yoneApp:              rowsFromDb(yoneAppDb),
    }))

    if (shippingData) {
      const map = Object.fromEntries(shippingData.map((r) => [r.brand, String(r.shipping_cost_per_order ?? 17)])) as Partial<Record<BrandTab, string>>
      setShippingCosts((prev) => ({ ...prev, ...map }))
      const extra = Object.fromEntries(shippingData.map((r) => [r.brand, String(r.extra_item_cost ?? 0)])) as Partial<Record<BrandTab, string>>
      setExtraItemCosts((prev) => ({ ...prev, ...extra }))
    }
    setLoading(false)
  }, [])

  // ─── Load monthly variable fulfillment charges ────────────────────────────

  const loadVar = useCallback(async (month: string) => {
    setVarLoading(true)
    const { data } = await supabase
      .from('fixed_costs').select('id, label, amount')
      .eq('month', month).eq('brand', 'bowa').eq('category', 'fulfillment')
      .neq('month', SENTINEL)

    if (data && data.length > 0) {
      // Merge DB rows with defaults: show defaults first, then extra rows
      const dbMap = new Map<string, DbCostRow>(data.map((r) => [r.label, r as DbCostRow]))
      const defaultLabels = DEFAULT_BOWA_VARIABLE.map((d) => d.label)
      const merged: CostRow[] = DEFAULT_BOWA_VARIABLE.map((d) => {
        const dbRow = dbMap.get(d.label)
        if (dbRow) {
          return { id: uid(), dbId: dbRow.id, label: dbRow.label, amount: String(dbRow.amount ?? '') }
        }
        return { id: uid(), label: d.label, amount: '' }
      })
      // Extra rows not in defaults
      const extras = data.filter((r) => !defaultLabels.includes(r.label))
      setVarRows([...merged, ...rowsFromDb(extras as DbCostRow[])])
    } else {
      setVarRows(rowsFromDefaults(DEFAULT_BOWA_VARIABLE))
    }
    setVarLoading(false)
  }, [])

  // ─── Load monthly supplementary CA ───────────────────────────────────────

  const loadSupp = useCallback(async (month: string) => {
    setSuppLoading(true)
    const { data } = await supabase
      .from('supplementary_revenue').select('id, source, amount')
      .eq('brand', 'bowa').eq('month', month)

    if (!data || data.length === 0) {
      setSuppRows(rowsFromDefaults(DEFAULT_SUPPLEMENTARY))
    } else {
      const dbMap = new Map(data.map((r) => [r.source, r]))
      const defaultLabels = DEFAULT_SUPPLEMENTARY.map((d) => d.label)
      const merged: CostRow[] = DEFAULT_SUPPLEMENTARY.map((d) => {
        const dbRow = dbMap.get(d.label)
        if (dbRow) return { id: uid(), dbId: String(dbRow.id), label: dbRow.source, amount: String(dbRow.amount ?? '') }
        return { id: uid(), label: d.label, amount: '' }
      })
      const extras = data.filter((r) => !defaultLabels.includes(r.source))
      setSuppRows([...merged, ...extras.map((r) => ({ id: uid(), dbId: String(r.id), label: r.source, amount: String(r.amount ?? '') }))])
    }
    setSuppLoading(false)
  }, [])

  // ─── Effects ──────────────────────────────────────────────────────────────

  useEffect(() => {
    loadFixed()
    const stored = localStorage.getItem('steero_config')
    if (stored) { try { setConfig(JSON.parse(stored)) } catch {} }
  }, [loadFixed])

  useEffect(() => { loadVar(selectedMonth) }, [selectedMonth, loadVar])
  useEffect(() => { loadSupp(selectedMonth) }, [selectedMonth, loadSupp])

  // ─── Fixed rows helpers ───────────────────────────────────────────────────

  function makeFixedHandlers(key: AllKey) {
    return {
      onRowChange: (id: string, field: 'label' | 'amount', value: string) =>
        setFixedRows((prev) => ({ ...prev, [key]: prev[key].map((r) => r.id === id ? { ...r, [field]: value } : r) })),
      onAdd: () =>
        setFixedRows((prev) => ({ ...prev, [key]: [...prev[key], { id: uid(), label: '', amount: '' }] })),
      onDelete: (id: string) =>
        setFixedRows((prev) => ({ ...prev, [key]: prev[key].filter((r) => r.id !== id) })),
    }
  }

  // ─── Save fixed sentinel ──────────────────────────────────────────────────

  async function saveFixed(key: AllKey, brand: string, category: string) {
    const currentRows = fixedRows[key]
    setFixedSave((prev) => ({ ...prev, [key]: 'saving' }))
    const valid = currentRows.filter((r) => r.label.trim() && parseFloat(r.amount) > 0)
    try {
      const { error: delError } = await supabase.from('fixed_costs').delete()
        .eq('month', SENTINEL).eq('category', category).eq('brand', brand)
      if (delError) throw delError
      if (valid.length > 0) {
        const { error: insError } = await supabase.from('fixed_costs').insert(
          valid.map((r) => ({ month: SENTINEL, category, brand, label: r.label.trim(), amount: parseFloat(r.amount) }))
        )
        if (insError) throw insError
      }
      setFixedSave((prev) => ({ ...prev, [key]: 'saved' }))
      setTimeout(() => setFixedSave((prev) => ({ ...prev, [key]: 'idle' })), 2500)
      loadFixed()
    } catch {
      setFixedSave((prev) => ({ ...prev, [key]: 'error' }))
      setTimeout(() => setFixedSave((prev) => ({ ...prev, [key]: 'idle' })), 3000)
    }
  }

  // ─── Import des charges variables depuis Google Sheets ────────────────────
  // Remplit les lignes du mois sélectionné depuis la feuille publiée. On NE
  // sauvegarde pas automatiquement : l'utilisateur vérifie puis clique Enregistrer.

  async function importVarFromSheet() {
    setSheetImport('loading'); setSheetMsg('')
    try {
      const ym = selectedMonth.slice(0, 7)   // 'YYYY-MM'
      const r = await fetch(`/api/margins/fulfillment-import?brand=bowa&month=${ym}`)
      const d = await r.json()
      if (!r.ok || d.error) throw new Error(d.error || `HTTP ${r.status}`)
      if (!d.found || !Array.isArray(d.rows) || d.rows.length === 0) {
        setSheetImport('error')
        setSheetMsg(d.error || "Aucune donnée pour ce mois dans la feuille.")
        return
      }
      setVarRows(d.rows.map((x: { label: string; amount: number }) => ({ id: uid(), label: x.label, amount: String(x.amount) })))
      setSheetImport('done')
      const total = Math.round(d.total ?? 0).toLocaleString('fr-FR')
      setSheetMsg(`${d.rows.length} postes importés · total ${total} €${d.yearMismatch ? " ⚠️ l'année de la feuille diffère du mois choisi" : ''} — vérifie puis Enregistre.`)
    } catch (e) {
      setSheetImport('error')
      setSheetMsg(e instanceof Error ? e.message : 'Erreur')
    }
  }

  // ─── Save monthly variable fulfillment charges ────────────────────────────

  async function saveVar() {
    setVarSave('saving')
    const valid = varRows.filter((r) => r.label.trim() && parseFloat(r.amount) > 0)
    try {
      await supabase.from('fixed_costs').delete()
        .eq('month', selectedMonth).eq('brand', 'bowa').eq('category', 'fulfillment')
      if (valid.length > 0) {
        const { error } = await supabase.from('fixed_costs').insert(
          valid.map((r) => ({ month: selectedMonth, brand: 'bowa', category: 'fulfillment', label: r.label.trim(), amount: parseFloat(r.amount) }))
        )
        if (error) throw error
      }
      setVarSave('saved')
      setTimeout(() => setVarSave('idle'), 2500)
      loadVar(selectedMonth)
    } catch {
      setVarSave('error')
      setTimeout(() => setVarSave('idle'), 3000)
    }
  }

  // ─── Save monthly supplementary CA ───────────────────────────────────────

  async function saveSupp() {
    setSuppSave('saving')
    const valid = suppRows.filter((r) => r.label.trim() && parseFloat(r.amount) > 0)
    try {
      await supabase.from('supplementary_revenue').delete().eq('brand', 'bowa').eq('month', selectedMonth)
      if (valid.length > 0) {
        const { error } = await supabase.from('supplementary_revenue').insert(
          valid.map((r) => ({ brand: 'bowa', month: selectedMonth, source: r.label.trim(), amount: parseFloat(r.amount) }))
        )
        if (error) throw error
      }
      setSuppSave('saved')
      setTimeout(() => setSuppSave('idle'), 2500)
      loadSupp(selectedMonth)
    } catch {
      setSuppSave('error')
      setTimeout(() => setSuppSave('idle'), 3000)
    }
  }

  // ─── Save shipping ────────────────────────────────────────────────────────

  async function saveShipping(brand: BrandTab) {
    const rate = parseFloat(shippingCosts[brand])
    const extra = parseFloat(extraItemCosts[brand] || '0')
    if (isNaN(rate) || rate < 0 || isNaN(extra) || extra < 0) return
    setShippingSave((prev) => ({ ...prev, [brand]: 'saving' }))
    try {
      const { error } = await supabase.from('brand_settings').upsert({ brand, shipping_cost_per_order: rate, extra_item_cost: extra }, { onConflict: 'brand' })
      if (error) throw error
      setShippingSave((prev) => ({ ...prev, [brand]: 'saved' }))
      setTimeout(() => setShippingSave((prev) => ({ ...prev, [brand]: 'idle' })), 2500)
    } catch {
      setShippingSave((prev) => ({ ...prev, [brand]: 'error' }))
      setTimeout(() => setShippingSave((prev) => ({ ...prev, [brand]: 'idle' })), 3000)
    }
  }

  // ─── Save config ──────────────────────────────────────────────────────────

  function saveConfig() {
    setConfigSave('saving')
    try {
      localStorage.setItem('steero_config', JSON.stringify(config))
      setConfigSave('saved')
      setTimeout(() => setConfigSave('idle'), 2500)
    } catch {
      setConfigSave('error')
      setTimeout(() => setConfigSave('idle'), 3000)
    }
  }

  // ─── Var row helpers ──────────────────────────────────────────────────────

  const varFixedLabels = new Set(DEFAULT_BOWA_VARIABLE.map((d) => d.label))

  function varChange(id: string, field: 'label' | 'amount', value: string) {
    setVarRows((prev) => prev.map((r) => r.id === id ? { ...r, [field]: value } : r))
  }
  function varAdd() { setVarRows((prev) => [...prev, { id: uid(), label: '', amount: '' }]) }
  function varDelete(id: string) { setVarRows((prev) => prev.filter((r) => r.id !== id)) }

  function suppChange(id: string, field: 'label' | 'amount', value: string) {
    setSuppRows((prev) => prev.map((r) => r.id === id ? { ...r, [field]: value } : r))
  }
  function suppAdd() { setSuppRows((prev) => [...prev, { id: uid(), label: '', amount: '' }]) }
  function suppDelete(id: string) { setSuppRows((prev) => prev.filter((r) => r.id !== id)) }

  // ─── Totals ───────────────────────────────────────────────────────────────

  const b = activeBrand
  const totalFixed = b === 'bowa'
    ? totalOf(fixedRows.bowaTeam) + totalOf(fixedRows.bowaInfra) + totalOf(fixedRows.bowaFulfillmentFixed)
    : b === 'moom'
    ? totalOf(fixedRows.moomTeam) + totalOf(fixedRows.moomApp)
    : b === 'yone'
    ? totalOf(fixedRows.yoneTeam) + totalOf(fixedRows.yoneApp)
    : totalOf(fixedRows.kromTeam) + totalOf(fixedRows.kromApp)

  // ─── Render ───────────────────────────────────────────────────────────────

  return (
    <div className="min-h-screen bg-[#faf9f8]">
      <main className="max-w-3xl mx-auto px-6 py-8 space-y-6">

        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-bold text-[#1a1a18] tracking-tight">Paramètres — {BRAND_LABELS[activeBrand]}</h1>
            <p className="text-sm text-[#6b6b63] mt-1">Charges et revenus</p>
          </div>
          {!loading && (
            <span className="text-sm text-[#6b6b63]">
              Fixes : <span className="font-semibold text-[#1a1a18]">{fmtEur(totalFixed)}/mois</span>
            </span>
          )}
        </div>

        <ShopifyConnectCard brand={activeBrand} />

        {loading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((i) => <div key={i} className="bg-white rounded-[20px] h-40 animate-pulse shadow-[0_2px_16px_rgba(0,0,0,0.06)]" />)}
          </div>
        ) : (
          <div className="space-y-5">

            {/* ── BOWA SECTION ───────────────────────────────────────────── */}
            {b === 'bowa' && (
              <>
                {/* Charges fixes */}
                <div>
                  <p className="text-xs font-semibold text-[#6b6b63] uppercase tracking-wider mb-3">Charges fixes — reconduites automatiquement</p>
                  <div className="bg-white rounded-[20px] shadow-[0_2px_16px_rgba(0,0,0,0.06)] overflow-hidden">
                    <FixedSubSection
                      title="Salaires équipe"
                      rows={fixedRows.bowaTeam}
                      {...makeFixedHandlers('bowaTeam')}
                      saveState={fixedSave.bowaTeam}
                      onSave={() => saveFixed('bowaTeam', 'bowa', 'team')}
                    />
                    <FixedSubSection
                      title="Loyers & crédits"
                      note="Dépôts, crédits véhicules, charges fixes"
                      rows={fixedRows.bowaInfra}
                      {...makeFixedHandlers('bowaInfra')}
                      saveState={fixedSave.bowaInfra}
                      onSave={() => saveFixed('bowaInfra', 'bowa', 'infra')}
                    />
                    <FixedSubSection
                      title="Fulfillment fixe"
                      note="Khalid — proratisé sur la période"
                      rows={fixedRows.bowaFulfillmentFixed}
                      {...makeFixedHandlers('bowaFulfillmentFixed')}
                      saveState={fixedSave.bowaFulfillmentFixed}
                      onSave={() => saveFixed('bowaFulfillmentFixed', 'bowa', 'fulfillment')}
                    />
                  </div>
                </div>

                {/* Month selector — shared between Variable + CA */}
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <p className="text-xs font-semibold text-[#6b6b63] uppercase tracking-wider">Données mensuelles</p>
                    <MonthNav month={selectedMonth} onChange={setSelectedMonth} />
                  </div>

                  <div className="space-y-4">

                    {/* Import Google Sheets — remplit les charges variables du mois */}
                    <div className="rounded-[12px] bg-[#eef6ff] border border-[#cfe3ff] px-4 py-3">
                      <div className="flex items-center justify-between gap-3 flex-wrap">
                        <div>
                          <p className="text-[12px] font-semibold text-[#1e4a7a]">📄 Synchronisé depuis Google Sheets</p>
                          <p className="text-[11px] text-[#4a6fa5] mt-0.5">Le fulfillment Bowa reflète automatiquement la feuille « Coût du transport » (mis à jour chaque jour). Bouton ci-contre pour forcer le mois affiché dans le tableau et le vérifier.</p>
                        </div>
                        <button
                          type="button"
                          onClick={importVarFromSheet}
                          disabled={sheetImport === 'loading'}
                          className="text-[12px] font-semibold rounded-[8px] px-3 py-2 bg-[#1e66c4] text-white hover:bg-[#1a56a8] disabled:opacity-40 whitespace-nowrap"
                        >
                          {sheetImport === 'loading' ? 'Import…' : 'Importer le mois'}
                        </button>
                      </div>
                      {sheetMsg && (
                        <p className={`text-[11px] mt-2 ${sheetImport === 'error' ? 'text-[#c7293a]' : 'text-[#1a7f4b]'}`}>{sheetMsg}</p>
                      )}
                    </div>

                    {/* Charges variables */}
                    <VariableSection
                      title="Charges variables fulfillment"
                      note="Coûts de livraison variables du mois · Intégrés dans Fulfillment sur le dashboard"
                      rows={varRows}
                      fixedLabels={varFixedLabels}
                      onRowChange={varChange}
                      onAdd={varAdd}
                      onDelete={varDelete}
                      saveState={varSave}
                      onSave={saveVar}
                      loading={varLoading}
                    />

                    {/* CA complémentaire */}
                    <VariableSection
                      title="CA complémentaire"
                      note="Revenus hors Shopify — ajoutés au Total Sales sur le dashboard"
                      rows={suppRows}
                      fixedLabels={FIXED_SUPP_LABELS}
                      onRowChange={suppChange}
                      onAdd={suppAdd}
                      onDelete={suppDelete}
                      saveState={suppSave}
                      onSave={saveSupp}
                      loading={suppLoading}
                      unit="€"
                    />

                  </div>
                </div>

                {/* Apps (secondary, collapsed feel) */}
                <div>
                  <p className="text-xs font-semibold text-[#6b6b63] uppercase tracking-wider mb-3">Apps & outils Shopify</p>
                  <div className="bg-white rounded-[20px] shadow-[0_2px_16px_rgba(0,0,0,0.06)] overflow-hidden">
                    <FixedSubSection
                      title="Abonnements apps"
                      note="Apparaissent sous 'Apps Shopify' sur le dashboard"
                      rows={fixedRows.bowaApp}
                      {...makeFixedHandlers('bowaApp')}
                      saveState={fixedSave.bowaApp}
                      onSave={() => saveFixed('bowaApp', 'bowa', 'app')}
                    />
                  </div>
                </div>
              </>
            )}

            {/* ── YONE SECTION ───────────────────────────────────────────── */}
            {b === 'yone' && (
              <div>
                <p className="text-xs font-semibold text-[#6b6b63] uppercase tracking-wider mb-3">Charges fixes — reconduites chaque mois</p>
                <div className="bg-white rounded-[20px] shadow-[0_2px_16px_rgba(0,0,0,0.06)] overflow-hidden">
                  <FixedSubSection
                    title="Salaires & prestataires"
                    rows={fixedRows.yoneTeam}
                    {...makeFixedHandlers('yoneTeam')}
                    saveState={fixedSave.yoneTeam}
                    onSave={() => saveFixed('yoneTeam', 'yone', 'team')}
                  />
                  <FixedSubSection
                    title="Apps & outils"
                    rows={fixedRows.yoneApp}
                    {...makeFixedHandlers('yoneApp')}
                    saveState={fixedSave.yoneApp}
                    onSave={() => saveFixed('yoneApp', 'yone', 'app')}
                  />
                </div>
              </div>
            )}

            {/* ── MOOM / KROM SECTION ────────────────────────────────────── */}
            {(b === 'moom' || b === 'krom') && (
              <>
                <div>
                  <p className="text-xs font-semibold text-[#6b6b63] uppercase tracking-wider mb-3">Charges fixes</p>
                  <div className="bg-white rounded-[20px] shadow-[0_2px_16px_rgba(0,0,0,0.06)] overflow-hidden">
                    {b === 'moom' && (
                      <>
                        <FixedSubSection
                          title="Salaires équipe"
                          rows={fixedRows.moomTeam}
                          {...makeFixedHandlers('moomTeam')}
                          saveState={fixedSave.moomTeam}
                          onSave={() => saveFixed('moomTeam', 'moom', 'team')}
                        />
                        <FixedSubSection
                          title="Apps & outils"
                          rows={fixedRows.moomApp}
                          {...makeFixedHandlers('moomApp')}
                          saveState={fixedSave.moomApp}
                          onSave={() => saveFixed('moomApp', 'moom', 'app')}
                        />
                      </>
                    )}
                    {b === 'krom' && (
                      <>
                        <FixedSubSection
                          title="Salaires équipe"
                          rows={fixedRows.kromTeam}
                          {...makeFixedHandlers('kromTeam')}
                          saveState={fixedSave.kromTeam}
                          onSave={() => saveFixed('kromTeam', 'krom', 'team')}
                        />
                        <FixedSubSection
                          title="Apps & outils"
                          rows={fixedRows.kromApp}
                          {...makeFixedHandlers('kromApp')}
                          saveState={fixedSave.kromApp}
                          onSave={() => saveFixed('kromApp', 'krom', 'app')}
                        />
                      </>
                    )}
                  </div>
                </div>

                {/* Ventes privées (Choose, Veepee…) */}
                <PrivateSalesSection brand={b} />

                {/* Shipping */}
                <div className="bg-white rounded-[20px] shadow-[0_2px_16px_rgba(0,0,0,0.06)] overflow-hidden">
                  <div className="px-6 py-4 border-b border-[#f0f0ee]">
                    <h3 className="text-sm font-semibold text-[#1a1a2e]">Livraison — {BRAND_LABELS[b]}</h3>
                    <p className="text-xs text-[#6b6b63] mt-0.5">Coût moyen par commande · Calculé sur la période (taux × nb commandes)</p>
                  </div>
                  <div className="flex items-center justify-between px-6 py-4">
                    <p className="text-sm font-medium text-[#1a1a2e]">Coût moyen de livraison</p>
                    <div className="flex items-center gap-2">
                      <input type="number" value={shippingCosts[b]}
                        onChange={(e) => setShippingCosts((prev) => ({ ...prev, [b]: e.target.value }))}
                        min="0" step="0.01"
                        className="w-24 text-right text-sm text-[#1a1a18] border border-[#e8e8e4] rounded-lg px-3 py-1.5 focus:border-[#1a1a2e] focus:outline-none transition-colors"
                      />
                      <span className="text-xs text-[#6b6b63]">€ / commande</span>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-4 px-6 py-4 border-t border-[#f0f0ee]">
                    <div>
                      <p className="text-sm font-medium text-[#1a1a2e]">Coût par article supplémentaire</p>
                      <p className="text-xs text-[#6b6b63] mt-0.5">Marges, vue « Marginale » : la livraison est portée par l&apos;article principal, chaque article en plus ne coûte que ce montant (articles offerts à 0 € exclus)</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <input type="number" value={extraItemCosts[b]}
                        onChange={(e) => setExtraItemCosts((prev) => ({ ...prev, [b]: e.target.value }))}
                        min="0" step="0.01"
                        className="w-24 text-right text-sm text-[#1a1a18] border border-[#e8e8e4] rounded-lg px-3 py-1.5 focus:border-[#1a1a2e] focus:outline-none transition-colors"
                      />
                      <span className="text-xs text-[#6b6b63]">€ / article</span>
                    </div>
                  </div>
                  <div className="flex items-center justify-end px-6 py-4 border-t border-[#f0f0ee] bg-[#faf9f8]">
                    <SaveButton state={shippingSave[b]} onClick={() => saveShipping(b)} />
                  </div>
                </div>
              </>
            )}

            {/* ── Configuration (global) ─────────────────────────────────── */}
            <div className="bg-white rounded-[20px] shadow-[0_2px_16px_rgba(0,0,0,0.06)] overflow-hidden">
              <div className="px-6 py-4 border-b border-[#f0f0ee]">
                <h2 className="text-sm font-semibold text-[#1a1a18]">Configuration</h2>
              </div>
              <div className="divide-y divide-[#f0f0ee]">
                <div className="flex items-center justify-between px-6 py-4">
                  <div>
                    <p className="text-sm font-medium text-[#1a1a2e]">ROAS cible</p>
                    <p className="text-xs text-[#6b6b63] mt-0.5">Retour sur dépenses publicitaires minimum</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <input type="number" value={config.roasTarget}
                      onChange={(e) => setConfig((c) => ({ ...c, roasTarget: e.target.value }))}
                      min="0.1" step="0.1"
                      className="w-20 text-right text-sm text-[#1a1a18] border border-[#e8e8e4] rounded-lg px-3 py-1.5 focus:border-[#1a1a2e] focus:outline-none transition-colors"
                    />
                    <span className="text-xs text-[#6b6b63] w-6">×</span>
                  </div>
                </div>
                <div className="flex items-center justify-between px-6 py-4">
                  <div>
                    <p className="text-sm font-medium text-[#1a1a2e]">Seuil d&apos;alerte stock</p>
                    <p className="text-xs text-[#6b6b63] mt-0.5">Alerte quand le stock descend sous ce niveau</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <input type="number" value={config.stockThreshold}
                      onChange={(e) => setConfig((c) => ({ ...c, stockThreshold: e.target.value }))}
                      min="0" step="5"
                      className="w-20 text-right text-sm text-[#1a1a18] border border-[#e8e8e4] rounded-lg px-3 py-1.5 focus:border-[#1a1a2e] focus:outline-none transition-colors"
                    />
                    <span className="text-xs text-[#6b6b63] w-6">uté</span>
                  </div>
                </div>
              </div>
              <div className="flex justify-end px-6 py-4 border-t border-[#f0f0ee] bg-[#F0F0EE]">
                <SaveButton state={configSave} onClick={saveConfig} />
              </div>
            </div>

          </div>
        )}

        {/* Suivi de commande */}
        <TrackingSettingsSection brand={activeBrand} />

        {/* Facturation */}
        <InvoiceSettingsSection brand={activeBrand} />

        {/* Produits exclus */}
        <ExclusionSection brand={activeBrand} />

      </main>
    </div>
  )
}

// ─── Ventes privées (Choose, Veepee…) ────────────────────────────────────────
// Ventes sur sites de vente privés : à 0 sur Shopify → on saisit le CA réel + les
// fees de la plateforme. Le CA s'ajoute au dashboard, les fees sont déduites du net.
interface PrivateSaleRow { id: string; source: string; amount: string; fees: string }
function PrivateSalesSection({ brand }: { brand: string }) {
  const [month, setMonth] = useState<string>(() => {
    const d = new Date(); d.setMonth(d.getMonth() - 1)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
  })
  const [rows, setRows] = useState<PrivateSaleRow[]>([])
  const [loading, setLoading] = useState(true)
  const [save, setSave] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')

  // Import CSV Choose
  interface ImpMonth { month: string; ca: number; reverse: number; commission: number; cogs: number; cogs_matched: number; cogs_total: number; orders: number; products: number; unmatched: { product: string; qty: number }[] }
  const [importing, setImporting] = useState(false)
  const [impMonths, setImpMonths] = useState<ImpMonth[] | null>(null)
  const [impCogs, setImpCogs] = useState<Record<string, string>>({})
  const [impSaving, setImpSaving] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const impFileRef = useRef<HTMLInputElement>(null)

  async function handleImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (impFileRef.current) impFileRef.current.value = ''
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
        setImpCogs(Object.fromEntries((d.months as ImpMonth[]).map(m => [m.month, String(Math.round(m.cogs))])))
      }
    } catch { /* ignore */ } finally { setImporting(false) }
  }

  async function saveImport() {
    if (!impMonths) return
    setImpSaving('saving')
    try {
      for (const m of impMonths) {
        const cogs = parseFloat(impCogs[m.month]) || 0
        // Reversé Choose = revenu net (CA − commission) ; COGS = coût produit déduit du net.
        await supabase.from('supplementary_revenue').delete().eq('brand', brand).eq('month', m.month).eq('source', 'Choose')
        await supabase.from('supplementary_revenue').insert({ brand, month: m.month, source: 'Choose', amount: Math.round(m.reverse), fees: Math.round(cogs) })
      }
      setImpSaving('saved'); setTimeout(() => { setImpSaving('idle'); setImpMonths(null) }, 2000)
      load(month)
    } catch { setImpSaving('error'); setTimeout(() => setImpSaving('idle'), 3000) }
  }

  const load = useCallback(async (m: string) => {
    setLoading(true)
    const { data } = await supabase.from('supplementary_revenue')
      .select('id, source, amount, fees').eq('brand', brand).eq('month', m)
    const list = (data ?? []) as { id: string | number; source: string | null; amount: number | null; fees: number | null }[]
    setRows(list.map((r) => ({ id: uid(), source: r.source ?? '', amount: String(r.amount ?? ''), fees: String(r.fees ?? '') })))
    setLoading(false)
  }, [brand])

  useEffect(() => { load(month) }, [month, load])

  const change = (id: string, field: 'source' | 'amount' | 'fees', v: string) =>
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, [field]: v } : r)))
  const add = () => setRows((prev) => [...prev, { id: uid(), source: '', amount: '', fees: '' }])
  const del = (id: string) => setRows((prev) => prev.filter((r) => r.id !== id))

  const totalCa   = rows.reduce((s, r) => s + (parseFloat(r.amount) || 0), 0)
  const totalFees = rows.reduce((s, r) => s + (parseFloat(r.fees) || 0), 0)

  async function onSave() {
    setSave('saving')
    const valid = rows.filter((r) => r.source.trim() && parseFloat(r.amount) > 0)
    try {
      await supabase.from('supplementary_revenue').delete().eq('brand', brand).eq('month', month)
      if (valid.length > 0) {
        const { error } = await supabase.from('supplementary_revenue').insert(
          valid.map((r) => ({ brand, month, source: r.source.trim(), amount: parseFloat(r.amount), fees: parseFloat(r.fees) || 0 }))
        )
        if (error) throw error
      }
      setSave('saved'); setTimeout(() => setSave('idle'), 2500)
      load(month)
    } catch { setSave('error'); setTimeout(() => setSave('idle'), 3000) }
  }

  return (
    <div>
      <p className="text-xs font-semibold text-[#6b6b63] uppercase tracking-wider mb-3">Ventes privées (Choose, Veepee…)</p>
      <div className="bg-white rounded-[20px] shadow-[0_2px_16px_rgba(0,0,0,0.06)] overflow-hidden">
        <div className="px-6 py-4 border-b border-[#f0f0ee] flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h3 className="text-sm font-semibold text-[#1a1a2e]">Ventes sur sites de vente privés</h3>
            <p className="text-xs text-[#6b6b63] mt-0.5">CA réel encaissé (Shopify à 0) + fees plateforme · +CA sur le dashboard, fees déduites du net (hors ROAS)</p>
          </div>
          <MonthNav month={month} onChange={setMonth} />
        </div>
        {/* Import CSV Choose */}
        <div className="px-6 py-3 border-b border-[#f0f0ee] bg-[#faf9f7]">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <p className="text-xs text-[#6b6b63]">Importer l&apos;export CSV Choose — calcule le CA, le reversé et le COGS (Shopify) par mois</p>
            <input ref={impFileRef} type="file" accept=".csv" onChange={handleImportFile} className="hidden" />
            <button onClick={() => impFileRef.current?.click()} disabled={importing}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#e8e8e4] text-sm font-medium text-[#1a1a2e] hover:bg-[#f0efec] disabled:opacity-50">
              {importing ? <Loader2 size={14} className="animate-spin" /> : <FileText size={14} />}
              {importing ? 'Analyse…' : 'Importer CSV Choose'}
            </button>
          </div>

          {impMonths && (
            <div className="mt-3 space-y-2">
              {impMonths.map(m => {
                const cogs = parseFloat(impCogs[m.month]) || 0
                const profit = Math.round(m.reverse - cogs)
                return (
                  <div key={m.month} className="rounded-xl border border-[#e8e8e4] bg-white p-3">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-sm font-bold text-[#1a1a2e]">{new Date(m.month).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' })}</span>
                      <span className="text-[10px] text-[#9b9b93]">{m.orders} cmd · {m.products} produits</span>
                    </div>
                    <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
                      <span className="text-[#6b6b63]">CA (retail)</span><span className="text-right font-medium">{Math.round(m.ca).toLocaleString('fr-FR')} €</span>
                      <span className="text-[#6b6b63]">Commission Choose</span><span className="text-right text-[#c7293a]">− {Math.round(m.commission).toLocaleString('fr-FR')} €</span>
                      <span className="text-[#6b6b63]">Reversé (encaissé)</span><span className="text-right font-medium">{Math.round(m.reverse).toLocaleString('fr-FR')} €</span>
                      <span className="text-[#6b6b63] flex items-center gap-1">COGS
                        <span className="text-[9px] text-[#9b9b93]">({m.cogs_matched}/{m.cogs_total} matchés)</span>
                      </span>
                      <span className="text-right flex items-center justify-end gap-1">
                        <span className="text-[#c7293a]">−</span>
                        <input type="number" value={impCogs[m.month] ?? ''} onChange={e => setImpCogs(p => ({ ...p, [m.month]: e.target.value }))}
                          className="w-20 px-2 py-1 rounded border border-[#e8e8e4] text-xs text-right tabular-nums" /> €
                      </span>
                    </div>
                    <div className="flex items-center justify-between mt-2 pt-2 border-t border-[#f0f0ee]">
                      <span className="text-xs font-bold text-[#1a1a2e]">Profit vente privée</span>
                      <span className={`text-sm font-bold ${profit >= 0 ? 'text-[#1a7f4b]' : 'text-[#c7293a]'}`}>{profit.toLocaleString('fr-FR')} €</span>
                    </div>
                    {m.unmatched.length > 0 && (
                      <p className="text-[10px] text-[#b45309] mt-1.5 leading-snug">⚠️ COGS non trouvé pour : {m.unmatched.map(u => `${u.product} (×${u.qty})`).join(', ')} → ajuste le COGS ci-dessus.</p>
                    )}
                  </div>
                )
              })}
              <div className="flex items-center justify-end gap-2">
                <button onClick={() => setImpMonths(null)} className="px-3 py-2 rounded-lg text-sm text-[#6b6b63] hover:bg-[#f0efec]">Annuler</button>
                <button onClick={saveImport} disabled={impSaving === 'saving'}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#1a7f4b] text-white text-sm font-semibold disabled:opacity-50">
                  {impSaving === 'saving' ? <Loader2 size={15} className="animate-spin" /> : impSaving === 'saved' ? <Check size={15} /> : null}
                  {impSaving === 'saving' ? 'Enregistrement…' : impSaving === 'saved' ? 'Enregistré' : 'Enregistrer dans le dashboard'}
                </button>
              </div>
            </div>
          )}
        </div>

        {loading ? (
          <div className="px-6 py-6 text-sm text-[#9b9b93]">Chargement…</div>
        ) : (
          <div className="px-6 py-4 space-y-2">
            <div className="flex items-center gap-2 text-[10px] font-semibold text-[#9b9b93] uppercase tracking-wide px-1">
              <span className="flex-1">Plateforme / campagne</span>
              <span className="w-24 text-right">CA €</span>
              <span className="w-24 text-right">Fees €</span>
              <span className="w-6" />
            </div>
            {rows.length === 0 && <p className="text-sm text-[#9b9b93] px-1 py-2">Aucune vente privée ce mois-ci.</p>}
            {rows.map((r) => (
              <div key={r.id} className="flex items-center gap-2">
                <input value={r.source} onChange={(e) => change(r.id, 'source', e.target.value)} placeholder="Choose"
                  className="flex-1 px-3 py-2 rounded-lg border border-[#e8e8e4] text-sm focus:outline-none focus:border-[#1a1a2e]" />
                <input type="number" value={r.amount} onChange={(e) => change(r.id, 'amount', e.target.value)} placeholder="0"
                  className="w-24 px-3 py-2 rounded-lg border border-[#e8e8e4] text-sm text-right tabular-nums focus:outline-none focus:border-[#1a1a2e]" />
                <input type="number" value={r.fees} onChange={(e) => change(r.id, 'fees', e.target.value)} placeholder="0"
                  className="w-24 px-3 py-2 rounded-lg border border-[#e8e8e4] text-sm text-right tabular-nums focus:outline-none focus:border-[#1a1a2e]" />
                <button onClick={() => del(r.id)} className="w-6 h-6 flex items-center justify-center text-[#c7293a] hover:bg-[#fdecec] rounded shrink-0">
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
            {rows.length > 0 && (
              <div className="flex items-center gap-2 px-1 pt-1 text-xs font-semibold text-[#1a1a2e]">
                <span className="flex-1">Total</span>
                <span className="w-24 text-right tabular-nums">{Math.round(totalCa).toLocaleString('fr-FR')} €</span>
                <span className="w-24 text-right tabular-nums">{Math.round(totalFees).toLocaleString('fr-FR')} €</span>
                <span className="w-6" />
              </div>
            )}
            <div className="flex items-center justify-between pt-2">
              <button onClick={add} className="inline-flex items-center gap-1 text-sm font-medium text-[#1a1a2e] hover:underline">
                <Plus size={15} /> Ajouter une vente
              </button>
              <button onClick={onSave} disabled={save === 'saving'}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#1a1a2e] text-white text-sm font-semibold disabled:opacity-50">
                {save === 'saving' ? <Loader2 size={15} className="animate-spin" /> : save === 'saved' ? <Check size={15} /> : null}
                {save === 'saving' ? 'Enregistrement…' : save === 'saved' ? 'Enregistré' : save === 'error' ? 'Erreur' : 'Enregistrer'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
