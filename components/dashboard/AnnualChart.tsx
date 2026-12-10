'use client'

import { useState } from 'react'
import {
  ResponsiveContainer, ComposedChart, Bar, Line, Area,
  XAxis, YAxis, CartesianGrid, Tooltip,
} from 'recharts'

// ─── Types ────────────────────────────────────────────────────────────────────

export interface MonthPoint {
  month: number
  label: string
  ca: number
  net_margin: number
  isFuture: boolean
  ca_prev: number
  net_margin_prev: number
}

interface Props {
  data: MonthPoint[]
  loading: boolean
  stockValue?: number | null
  stockLoading?: boolean
  stockSyncedAt?: string | null
  onRefreshStock?: () => void
  stockRefreshing?: boolean
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const fmtEur = (n: number) =>
  new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n)

const fmtAxis = (v: number): string => {
  if (!v) return '0'
  if (Math.abs(v) >= 1000) return `${Math.round(v / 1000)}k`
  return `${Math.round(v)}`
}

function fmtSyncedAt(iso: string | null | undefined): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (isNaN(d.getTime())) return null
  return d.toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
}

// Palette
const C = {
  caN: '#a5a7c4',    // CA année en cours (lavande)
  caP: '#e7c0c0',    // CA N-1 (rose)
  mN:  '#6366f1',    // Marge en cours (indigo)
  mP:  '#c98a8a',    // Marge N-1
}

// ─── Tooltip ─────────────────────────────────────────────────────────────────

type Row = {
  label: string; isFuture: boolean
  ca: number | null; ca_prev: number; margin: number | null; margin_prev: number
  caCum: number | null; caPrevCum: number; mCum: number | null; mPrevCum: number
}

function Pct({ cur, prev }: { cur: number; prev: number }) {
  if (!prev) return null
  const p = ((cur - prev) / Math.abs(prev)) * 100
  return (
    <span className={`text-[11px] font-bold tabular-nums ${p >= 0 ? 'text-[#1a7f4b]' : 'text-[#c7293a]'}`}>
      {p >= 0 ? '+' : ''}{p.toFixed(0)}%
    </span>
  )
}

function ChartTooltip({ active, payload, isCumul, year }: {
  active?: boolean; payload?: { payload: Row }[]; isCumul: boolean; year: number
}) {
  if (!active || !payload?.length) return null
  const r = payload[0].payload
  const caN = isCumul ? r.caCum : r.ca
  const caP = isCumul ? r.caPrevCum : r.ca_prev
  const mN  = isCumul ? r.mCum : r.margin
  const mP  = isCumul ? r.mPrevCum : r.margin_prev
  const mPct = (caN && caN > 0 && mN != null) ? (mN / caN) * 100 : null

  const RowLine = ({ color, label, value }: { color: string; label: string; value: number | null }) => (
    <div className="flex items-center justify-between gap-5">
      <div className="flex items-center gap-1.5">
        <span className="w-2 h-2 rounded-full shrink-0" style={{ background: color }} />
        <span className="text-[#6b6b63]">{label}</span>
      </div>
      <span className="font-semibold text-[#1a1a2e] tabular-nums">{value == null ? '—' : fmtEur(value)}</span>
    </div>
  )

  return (
    <div className="bg-white rounded-xl shadow-[0_4px_24px_rgba(0,0,0,0.12)] border border-[#f0ede9] p-3 text-xs min-w-[190px]">
      <p className="font-semibold text-[#1a1a18] mb-2">{r.label}{isCumul && <span className="text-[#9b9b93] font-normal"> · cumulé</span>}</p>
      <p className="text-[9px] font-semibold uppercase tracking-widest text-[#aeb0c9] mb-1">Chiffre d&apos;affaires</p>
      <div className="space-y-1">
        <RowLine color={C.caN} label={`${year}`} value={caN} />
        <RowLine color={C.caP} label={`${year - 1}`} value={caP} />
        {caN != null && caP > 0 && (
          <div className="flex justify-end pt-0.5"><Pct cur={caN} prev={caP} /></div>
        )}
      </div>
      <p className="text-[9px] font-semibold uppercase tracking-widest text-[#aeb0c9] mt-2 mb-1">Marge nette</p>
      <div className="space-y-1">
        <RowLine color={C.mN} label={`${year}`} value={mN} />
        <RowLine color={C.mP} label={`${year - 1}`} value={mP} />
        {mPct != null && <p className="text-[10px] text-[#9b9b93] text-right">{mPct.toFixed(0)}% du CA</p>}
      </div>
    </div>
  )
}

// ─── AnnualChart ──────────────────────────────────────────────────────────────

export default function AnnualChart({ data, loading, stockValue, stockLoading, stockSyncedAt, onRefreshStock, stockRefreshing }: Props) {
  const [focus, setFocus] = useState<'current' | 'prev' | null>(null)
  const [mode, setMode]   = useState<'monthly' | 'cumul'>('monthly')
  const year = new Date().getFullYear()
  const isCumul = mode === 'cumul'

  // Données + cumuls YTD
  let accCA = 0, accCAp = 0, accM = 0, accMp = 0
  const rows: Row[] = data.map((d) => {
    accCAp += d.ca_prev; accMp += d.net_margin_prev
    if (!d.isFuture) { accCA += d.ca; accM += d.net_margin }
    return {
      label: d.label, isFuture: d.isFuture,
      ca: d.isFuture ? null : d.ca, ca_prev: d.ca_prev,
      margin: d.isFuture ? null : d.net_margin, margin_prev: d.net_margin_prev,
      caCum: d.isFuture ? null : accCA, caPrevCum: accCAp,
      mCum: d.isFuture ? null : accM, mPrevCum: accMp,
    }
  })

  // Opacités selon la mise en avant
  const opN = focus === 'prev' ? 0.2 : 1
  const opP = focus === 'current' ? 0.2 : 1

  // Récap à l'année
  const past            = data.filter((d) => !d.isFuture)
  const totalCA         = past.reduce((s, d) => s + d.ca, 0)
  const totalMargin     = past.reduce((s, d) => s + d.net_margin, 0)
  const totalCAprev     = past.reduce((s, d) => s + d.ca_prev, 0)
  const totalMarginPrev = past.reduce((s, d) => s + d.net_margin_prev, 0)
  const marginPct       = totalCA > 0 ? (totalMargin / totalCA) * 100 : 0
  const caYoY           = totalCAprev > 0 ? ((totalCA - totalCAprev) / totalCAprev) * 100 : null
  const marginYoY       = totalMarginPrev > 0 ? ((totalMargin - totalMarginPrev) / totalMarginPrev) * 100 : null
  const monthsElapsed   = past.length
  const avgCA           = monthsElapsed > 0 ? totalCA / monthsElapsed : 0
  const projCA          = avgCA * 12
  const projMargin      = monthsElapsed > 0 ? (totalMargin / monthsElapsed) * 12 : 0

  const yoyBadge = (v: number | null) =>
    v === null ? null : (
      <span className={`text-[11px] font-bold ${v >= 0 ? 'text-[#1a7f4b]' : 'text-[#c7293a]'}`}>
        {v >= 0 ? '↑ ' : '↓ '}{Math.abs(v).toFixed(0)}% <span className="font-medium text-[#9b9b93]">vs {year - 1}</span>
      </span>
    )

  const LegendChip = ({ color, label, line, dashed }: { color: string; label: string; line?: boolean; dashed?: boolean }) => (
    <div className="flex items-center gap-1.5">
      {line ? (
        <svg width="16" height="8"><line x1="0" y1="4" x2="16" y2="4" stroke={color} strokeWidth="2.4" strokeDasharray={dashed ? '3 2' : undefined} strokeLinecap="round" /></svg>
      ) : (
        <span className="w-2.5 h-2.5 rounded-[3px]" style={{ background: color }} />
      )}
      <span className="text-[10px] text-[#6b6b63]">{label}</span>
    </div>
  )

  return (
    <div className="bg-white rounded-[20px] shadow-[0_2px_16px_rgba(0,0,0,0.06)] p-5 sm:p-6">

      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between mb-5">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#aeb0c9] mb-3">Vue annuelle</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <LegendChip color={C.caN} label={`CA ${year}`} />
            <LegendChip color={C.caP} label={`CA ${year - 1}`} />
            <LegendChip color={C.mN} label={`Marge ${year}`} line />
            <LegendChip color={C.mP} label={`Marge ${year - 1}`} line dashed />
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* Mensuel / Cumulé */}
          <div className="inline-flex items-center bg-[#faf9f8] rounded-xl p-1 gap-0.5">
            {(['monthly', 'cumul'] as const).map((m) => (
              <button key={m} onClick={() => setMode(m)}
                title={m === 'cumul' ? 'Cumul depuis janvier, comparé à l’an dernier' : 'Valeurs mois par mois'}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                  mode === m ? 'bg-[#1a1a2e] text-white shadow-sm' : 'text-[#6b6b63] hover:text-[#1a1a2e]'
                }`}>
                {m === 'monthly' ? 'Mensuel' : 'Cumulé'}
              </button>
            ))}
          </div>
          {/* Focus année */}
          <div className="inline-flex items-center bg-[#faf9f8] rounded-xl p-1 gap-0.5">
            <button onClick={() => setFocus(focus === 'current' ? null : 'current')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${focus === 'current' ? 'bg-[#a5a7c4] text-white' : 'text-[#6b6b63] hover:text-[#1a1a2e]'}`}>
              {year}
            </button>
            <button onClick={() => setFocus(focus === 'prev' ? null : 'prev')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${focus === 'prev' ? 'bg-[#e7c0c0] text-[#1a1a2e]' : 'text-[#6b6b63] hover:text-[#1a1a2e]'}`}>
              {year - 1}
            </button>
          </div>
        </div>
      </div>

      {/* Chart */}
      {loading ? (
        <div className="h-[260px] bg-[#f5f0f2] rounded-xl animate-pulse" />
      ) : (
        <ResponsiveContainer width="100%" height={260}>
          <ComposedChart data={rows} margin={{ top: 10, right: 6, bottom: 0, left: 0 }} barGap={2} barCategoryGap="22%">
            <defs>
              <linearGradient id="gCaN" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={C.caN} stopOpacity={0.95} />
                <stop offset="100%" stopColor={C.caN} stopOpacity={0.65} />
              </linearGradient>
              <linearGradient id="gArea" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={C.caN} stopOpacity={0.28} />
                <stop offset="100%" stopColor={C.caN} stopOpacity={0.01} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="#f0ede9" vertical={false} />
            <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#9b9b93' }} axisLine={false} tickLine={false} interval={0} />
            <YAxis tickFormatter={fmtAxis} tick={{ fontSize: 10, fill: '#9b9b93' }} axisLine={false} tickLine={false}
              width={38} domain={[0, (dataMax: number) => Math.ceil((dataMax * 1.12) / 1000) * 1000]} />
            <Tooltip content={<ChartTooltip isCumul={isCumul} year={year} />} cursor={{ fill: 'rgba(26,26,46,0.04)' }} />

            {!isCumul && <Bar dataKey="ca" name={`CA ${year}`} fill="url(#gCaN)" fillOpacity={opN} radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={false} />}
            {!isCumul && <Bar dataKey="ca_prev" name={`CA ${year - 1}`} fill={C.caP} fillOpacity={0.9 * opP} radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={false} />}
            {!isCumul && <Line dataKey="margin_prev" name={`Marge ${year - 1}`} type="monotone" stroke={C.mP} strokeOpacity={opP} strokeWidth={2} strokeDasharray="4 3" dot={false} isAnimationActive={false} />}
            {!isCumul && <Line dataKey="margin" name={`Marge ${year}`} type="monotone" stroke={C.mN} strokeOpacity={opN} strokeWidth={2.6} dot={{ r: 2.5, fill: '#fff', stroke: C.mN, strokeWidth: 1.6 }} activeDot={{ r: 4 }} connectNulls={false} isAnimationActive={false} />}

            {isCumul && <Area dataKey="caCum" name={`CA ${year}`} type="monotone" stroke={C.caN} strokeWidth={2.6} strokeOpacity={opN} fill="url(#gArea)" fillOpacity={opN} dot={false} activeDot={{ r: 4 }} connectNulls={false} isAnimationActive={false} />}
            {isCumul && <Line dataKey="caPrevCum" name={`CA ${year - 1}`} type="monotone" stroke={C.caP} strokeWidth={2.4} strokeOpacity={opP} strokeDasharray="4 3" dot={false} isAnimationActive={false} />}
            {isCumul && <Line dataKey="mPrevCum" name={`Marge ${year - 1}`} type="monotone" stroke={C.mP} strokeWidth={1.6} strokeOpacity={0.8 * opP} strokeDasharray="3 2" dot={false} isAnimationActive={false} />}
            {isCumul && <Line dataKey="mCum" name={`Marge ${year}`} type="monotone" stroke={C.mN} strokeWidth={2} strokeOpacity={opN} dot={false} connectNulls={false} isAnimationActive={false} />}
          </ComposedChart>
        </ResponsiveContainer>
      )}

      {/* Récap à l'année */}
      {!loading && past.length > 0 && (
        <div className="mt-5 pt-4 border-t border-[#f0ede9] grid grid-cols-2 gap-3">
          <div className="rounded-[14px] bg-[#faf9f8] px-4 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#aeb0c9]">CA à l&apos;année</p>
            <p className="text-2xl font-bold text-[#1a1a2e] tabular-nums mt-0.5">{fmtEur(totalCA)}</p>
            <div className="mt-0.5 flex items-center gap-2 flex-wrap">{yoyBadge(caYoY)}<span className="text-[10px] text-[#9b9b93]">· {fmtEur(avgCA)}/mois</span></div>
            <p className="text-[10px] text-[#6b6b63] mt-1.5">Projection <span className="font-semibold text-[#1a1a2e] tabular-nums">{fmtEur(projCA)}</span> <span className="text-[#9b9b93]">au rythme actuel</span></p>
          </div>
          <div className="rounded-[14px] bg-[#faf9f8] px-4 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#aeb0c9]">Marge à l&apos;année</p>
            <p className="text-2xl font-bold text-[#1a1a2e] tabular-nums mt-0.5">{fmtEur(totalMargin)}</p>
            <div className="mt-0.5 flex items-center gap-2 flex-wrap"><span className="text-[10px] text-[#6b6b63]">{marginPct.toFixed(0)}% du CA</span>{yoyBadge(marginYoY)}</div>
            <p className="text-[10px] text-[#6b6b63] mt-1.5">Projection <span className="font-semibold text-[#1a1a2e] tabular-nums">{fmtEur(projMargin)}</span> <span className="text-[#9b9b93]">au rythme actuel</span></p>
          </div>
          {/* Stock immobilisé */}
          <div className="rounded-[14px] bg-[#faf9f8] px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#aeb0c9]">Stock immobilisé</p>
              {onRefreshStock && (
                <button onClick={onRefreshStock} disabled={stockRefreshing}
                  className="text-[10px] font-medium text-[#6b21a8] hover:underline disabled:opacity-50 disabled:cursor-wait shrink-0">
                  {stockRefreshing ? 'Synchro…' : '↻ Rafraîchir'}
                </button>
              )}
            </div>
            <p className="text-2xl font-bold text-[#1a1a2e] tabular-nums mt-0.5">{stockLoading ? '…' : (stockValue != null ? fmtEur(stockValue) : '—')}</p>
            <p className="text-[10px] text-[#6b6b63] mt-0.5">Stock actuel au coût d&apos;achat (cash bloqué, hors marge)</p>
            {fmtSyncedAt(stockSyncedAt) && <p className="text-[10px] text-[#9b9b93] mt-0.5">Dernière synchro : {fmtSyncedAt(stockSyncedAt)}</p>}
          </div>
          {/* Cash-flow estimé */}
          <div className="rounded-[14px] bg-[#faf9f8] px-4 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#aeb0c9]">Cash-flow (marge − stock)</p>
            <p className={`text-2xl font-bold tabular-nums mt-0.5 ${stockValue != null && (totalMargin - stockValue) < 0 ? 'text-[#c2410c]' : 'text-[#1a1a2e]'}`}>
              {stockLoading ? '…' : (stockValue != null ? fmtEur(totalMargin - stockValue) : '—')}
            </p>
            <p className="text-[10px] text-[#6b6b63] mt-0.5">Marge à l&apos;année moins le stock immobilisé (proxy, hors acomptes, impôts &amp; prélèvements)</p>
          </div>
        </div>
      )}
    </div>
  )
}
