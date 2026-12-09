'use client'

import Link from 'next/link'
import { useState } from 'react'

export interface SupplementaryItem {
  source: string
  amount: number
  fees?: number
}

export interface KpiData {
  total_sales: number
  gross_profit: number
  net_profit: number | null
  order_count: number
  marketing: number
  cogs: number
  fulfillment: number
  op_expenses: number
  returns: number
  transaction_fees: number
  app_charges: number
  supplementary_ca?: number
  supplementary_fees?: number
  supplementary_breakdown?: SupplementaryItem[]
  gifting_count?: number
  gifting_cogs?: number
  fulfillment_note?: string
  fulfillment_configured?: boolean
  fulfillment_breakdown?: { label: string; amount: number }[]
  salaires?: number
  charges_infra?: number
}

export interface SparklineData {
  sales: number[]
  gross: number[]
}

interface Props {
  current:    KpiData | null
  previous:   KpiData | null
  loading:    boolean
  brand:      'bowa' | 'moom' | 'krom' | 'yone'
  sparklines?: SparklineData
}

const fmtEur = (n: number) =>
  new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n)

const fmtNum = (n: number) => n.toLocaleString('fr-FR')

// ─── Sparkline ────────────────────────────────────────────────────────────────

function Sparkline({ data, stroke }: { data: number[]; stroke: string }) {
  if (data.length < 2) return null
  const min   = Math.min(...data)
  const max   = Math.max(...data)
  const range = max - min || 1
  const W = 60, H = 28
  const pts = data
    .map((v, i) => `${(i / (data.length - 1)) * W},${H - 2 - ((v - min) / range) * (H - 6)}`)
    .join(' ')
  return (
    <svg width={W} height={H} className="shrink-0 opacity-70">
      <polyline
        points={pts}
        fill="none"
        stroke={stroke}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

// ─── Badge ────────────────────────────────────────────────────────────────────

function Badge({ current, previous, inverse = false, onGradient = false }: {
  current: number
  previous: number
  inverse?: boolean
  onGradient?: boolean
}) {
  if (previous === 0) return null
  const pct       = ((current - previous) / Math.abs(previous)) * 100
  const isGood    = inverse ? pct < 0 : pct > 0
  const isNeutral = Math.abs(pct) < 0.5
  const sign      = pct > 0 ? '+' : ''
  const label     = isNeutral ? '0%' : `${sign}${Math.abs(pct).toFixed(1)}%`

  if (onGradient) {
    return (
      <span className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold ${
        isNeutral ? 'bg-white/15 text-white/70'
        : isGood  ? 'bg-[#dcf5e7]/30 text-white'
                  : 'bg-white/10 text-white/70'
      }`}>
        {label}
      </span>
    )
  }

  return (
    <span className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold ${
      isNeutral ? 'bg-[#f0f0ee] text-[#6b6b63]'
      : isGood  ? 'bg-[#dcf5e7] text-[#1a7f4b]'
                : 'bg-[#fce8ea] text-[#c7293a]'
    }`}>
      {label}
    </span>
  )
}

// ─── KpiCard ─────────────────────────────────────────────────────────────────

function KpiCard({
  label, value, formatted, prevValue, loading,
  inverse = false, note, gradient, gradientText = false,
  isEmpty = false, sparkline, detail, tooltip, unconfiguredHref,
}: {
  label: string
  value: number
  formatted: string
  prevValue: number
  loading: boolean
  inverse?: boolean
  note?: string
  gradient?: string
  gradientText?: boolean
  isEmpty?: boolean
  sparkline?: number[]
  detail?: string
  tooltip?: string
  unconfiguredHref?: string
}) {
  const isGradient = !!gradient
  const [hovered, setHovered] = useState(false)

  const valueEl = isEmpty && value === 0 ? (
    unconfiguredHref ? (
      <Link href={unconfiguredHref} className="text-base font-medium text-[#6b6b63] hover:text-[#1a1a2e] underline decoration-dotted transition-colors">
        À configurer →
      </Link>
    ) : (
      <p className="text-base font-medium text-[#6b6b63]">À configurer</p>
    )
  ) : gradientText ? (
    <p
      className="text-2xl sm:text-[1.75rem] font-bold tracking-tight leading-none"
      style={{
        background: 'linear-gradient(90deg, #8a8db8, #c4788a)',
        WebkitBackgroundClip: 'text',
        WebkitTextFillColor: 'transparent',
        backgroundClip: 'text',
      }}
    >
      {formatted}
    </p>
  ) : (
    <p className={`text-2xl sm:text-[1.75rem] font-bold tracking-tight leading-none ${
      isGradient ? 'text-white' : 'text-[#1a1a2e]'
    }`}>
      {formatted}
    </p>
  )

  return (
    <div
      className="relative rounded-[20px] shadow-[0_2px_16px_rgba(0,0,0,0.06)] p-5 flex flex-col gap-3"
      style={isGradient ? { background: gradient } : { background: '#ffffff' }}
      onMouseEnter={() => tooltip && setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {tooltip && hovered && !loading && (
        <div className="pointer-events-none absolute bottom-full left-0 mb-2 w-[22rem] max-w-[90vw] bg-[#1a1a2e] text-white/90 text-[11px] leading-relaxed px-3.5 py-2.5 rounded-xl shadow-xl z-50 whitespace-pre-wrap">
          {tooltip}
        </div>
      )}
      {/* Label */}
      <p className={`text-[10px] font-semibold uppercase tracking-[0.1em] ${
        isGradient   ? 'text-white/75'
        : gradientText ? 'text-[#4a4a6a]'
        :                'text-[#6b6b63]'
      }`}>
        {label}
      </p>

      {loading ? (
        <div className="space-y-2">
          <div className={`h-8 w-28 rounded-full animate-pulse ${isGradient ? 'bg-white/20' : 'bg-[#f0f0ee]'}`} />
          <div className={`h-3 w-20 rounded-full animate-pulse ${isGradient ? 'bg-white/15' : 'bg-[#f0f0ee]'}`} />
        </div>
      ) : (
        <>
          {/* Value + Sparkline */}
          <div className="flex items-start justify-between gap-2">
            {valueEl}
            {sparkline && sparkline.length >= 2 && (
              <Sparkline
                data={sparkline}
                stroke={isGradient ? 'rgba(255,255,255,0.6)' : '#aeb0c9'}
              />
            )}
          </div>

          {/* Badge + sub-text + note */}
          <div className="flex items-center gap-2 flex-wrap">
            <Badge current={value} previous={prevValue} inverse={inverse} onGradient={isGradient} />
            {prevValue !== 0 && (
              <span className={`text-[11px] ${
                isGradient    ? 'text-white/55'
                : gradientText ? 'text-[#6b6b8a]'
                :                'text-[#9b9b93]'
              }`}>
                vs période précédente
              </span>
            )}
            {note && (
              <span className={`text-[11px] ml-auto ${
                isGradient    ? 'text-white/65'
                : gradientText ? 'text-[#4a4a6a]'
                :                'text-[#6b6b63]'
              }`}>
                {note}
              </span>
            )}
          </div>
          {detail && (
            <p className={`text-[11px] leading-snug mt-0.5 ${
              isGradient ? 'text-white/55' : 'text-[#9b9b93]'
            }`}>
              {detail}
            </p>
          )}
        </>
      )}
    </div>
  )
}

// ─── KpiGrid ─────────────────────────────────────────────────────────────────

export default function KpiGrid({ current, previous, loading, brand, sparklines }: Props) {
  const c = current ?? {
    total_sales: 0, gross_profit: 0, net_profit: null,
    order_count: 0, marketing: 0, cogs: 0, fulfillment: 0, op_expenses: 0,
    returns: 0, transaction_fees: 0, app_charges: 0, gifting_count: 0, gifting_cogs: 0,
  }
  const p = previous ?? {
    total_sales: 0, gross_profit: 0, net_profit: null,
    order_count: 0, marketing: 0, cogs: 0, fulfillment: 0, op_expenses: 0,
    returns: 0, transaction_fees: 0, app_charges: 0, gifting_count: 0, gifting_cogs: 0,
  }

  const totalSales      = c.total_sales + (c.supplementary_ca ?? 0)
  const prevTotalSales  = p.total_sales + (p.supplementary_ca ?? 0)
  const grossProfit     = c.gross_profit
  const prevGrossProfit = p.gross_profit
  const suppFees        = c.supplementary_fees ?? 0
  const prevSuppFees    = p.supplementary_fees ?? 0
  // Fees des ventes privées (Choose…) = coût déduit du net, à la place du marketing.
  const netProfit       = grossProfit - c.marketing - c.fulfillment - c.transaction_fees - c.app_charges - c.op_expenses - suppFees
  const prevNetProfit   = prevGrossProfit - p.marketing - p.fulfillment - p.transaction_fees - p.app_charges - p.op_expenses - prevSuppFees

  // ROAS / CPO basés sur le CA Shopify SEUL (les ventes privées ne viennent pas de la pub → ne doivent pas gonfler le ROAS).
  const roasReel     = c.marketing > 0 ? c.total_sales / c.marketing : 0
  const prevRoasReel = p.marketing > 0 ? p.total_sales / p.marketing : 0

  const cpo     = c.order_count > 0 ? c.marketing / c.order_count : 0
  const prevCpo = p.order_count > 0 ? p.marketing / p.order_count : 0

  const returnRate = totalSales > 0 ? (c.returns / totalSales) * 100 : 0

  const giftingCount    = c.gifting_count ?? 0
  const giftingCogs     = c.gifting_cogs  ?? 0
  const prevGiftingCount = p.gifting_count ?? 0
  const paidOrders      = c.order_count - giftingCount
  const prevPaidOrders  = p.order_count - prevGiftingCount
  const panierMoyen     = paidOrders > 0 ? totalSales / paidOrders : 0
  const prevPanierMoyen = prevPaidOrders > 0 ? prevTotalSales / prevPaidOrders : 0

  const suppCa           = c.supplementary_ca ?? 0
  const tvaCollectee     = brand === 'bowa' ? Math.round((c.total_sales + suppCa) / 6) : Math.round(c.total_sales / 6)
  const prevTvaCollectee = brand === 'bowa' ? Math.round((p.total_sales + (p.supplementary_ca ?? 0)) / 6) : Math.round(p.total_sales / 6)

  // Net Profit tooltip — show HT formula for Bowa, simple formula otherwise
  const netProfitTooltip = brand === 'bowa' ? (() => {
    const caTTC   = c.total_sales + suppCa
    const tva     = Math.round(caTTC / 6)
    const caHT    = caTTC - tva
    const margeHT = caHT - c.cogs
    const lines: string[] = []
    lines.push(`CA Shopify TTC     ${fmtEur(c.total_sales)}`)
    if (suppCa > 0) lines.push(`+ CA complémentaire ${fmtEur(suppCa)}`)
    if (suppCa > 0) lines.push(`= CA TTC total     ${fmtEur(caTTC)}`)
    lines.push(`− TVA (÷6)         ${fmtEur(tva)}`)
    lines.push(`= CA HT            ${fmtEur(caHT)}`)
    lines.push(`− COGS             ${fmtEur(c.cogs)}`)
    lines.push(`= Marge brute HT   ${fmtEur(margeHT)}`)
    lines.push(`− Marketing        ${fmtEur(c.marketing)}`)
    lines.push(`− Fulfillment      ${fmtEur(c.fulfillment)}`)
    lines.push(`− Frais paiement   ${fmtEur(c.transaction_fees)}`)
    lines.push(`− Apps             ${fmtEur(c.app_charges)}`)
    if ((c.salaires ?? 0) > 0)      lines.push(`− Salaires         ${fmtEur(c.salaires!)}`)
    if ((c.charges_infra ?? 0) > 0) lines.push(`− Loyers/crédits   ${fmtEur(c.charges_infra!)}`)
    if ((c.salaires ?? 0) === 0 && (c.charges_infra ?? 0) === 0) lines.push(`− Charges fixes    ${fmtEur(c.op_expenses)}`)
    lines.push(`= ${fmtEur(netProfit)}`)
    return lines.join('\n')
  })() : [
    `CA Shopify       ${fmtEur(c.total_sales)}`,
    ...(suppCa > 0 ? [
      `+ Ventes privées ${fmtEur(suppCa)}`,
      `= CA total       ${fmtEur(totalSales)}`,
    ] : []),
    `− COGS           ${fmtEur(c.cogs)}`,
    `= Marge brute    ${fmtEur(grossProfit)}`,
    `− Marketing      ${fmtEur(c.marketing)}`,
    ...(suppFees > 0 ? [`− Fees ventes priv. ${fmtEur(suppFees)}`] : []),
    `− Fulfillment    ${fmtEur(c.fulfillment)}`,
    `− Frais paiement ${fmtEur(c.transaction_fees)}`,
    `− Apps           ${fmtEur(c.app_charges)}`,
    `− Charges fixes  ${fmtEur(c.op_expenses)}`,
    `= ${fmtEur(netProfit)}`,
  ].join('\n')

  // Fulfillment tooltip
  const fulfillmentPerOrder = c.order_count > 0 ? Math.round(c.fulfillment / c.order_count) : 0
  const fulfillmentTooltip = c.fulfillment_configured === false
    ? undefined
    : c.fulfillment_breakdown?.length
    ? [
        ...c.fulfillment_breakdown.map(r => `${r.label.padEnd(22)}${fmtEur(r.amount)}`),
        `${''.padEnd(22,'─')}`,
        `Total${' '.repeat(17)}${fmtEur(c.fulfillment)}`,
        ...(c.fulfillment_note ? [c.fulfillment_note] : []),
      ].join('\n')
    : `${fmtEur(fulfillmentPerOrder)}/cmd × ${c.order_count} cmd = ${fmtEur(c.fulfillment)}${c.fulfillment_note ? `\n${c.fulfillment_note}` : ''}`

  const fulfillmentIsUnconfigured = brand === 'bowa' && c.fulfillment_configured === false

  // Breakdown detail line for Total Sales card
  const fmtShort = (n: number) => n >= 1000
    ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k€`
    : `${Math.round(n)}€`
  const suppBreakdown = c.supplementary_breakdown?.filter(i => i.amount > 0)
  const salesDetailText = (c.supplementary_ca ?? 0) > 0 && suppBreakdown?.length
    ? `dont Shopify ${fmtShort(c.total_sales)}${suppBreakdown.map(i => ` + ${i.source} ${fmtShort(i.amount)}`).join('')}`
    : undefined

  return (
    <div className="space-y-3">

      {/* ── Top 3 cards ─────────────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">

        {/* Total Sales — mesh radial gradient bg */}
        <KpiCard
          label="Total Sales"
          value={totalSales}
          formatted={fmtEur(totalSales)}
          prevValue={prevTotalSales}
          loading={loading}
          gradient="radial-gradient(ellipse at top left, #8a8db8 0%, transparent 60%), radial-gradient(ellipse at bottom right, #c4788a 0%, transparent 60%), radial-gradient(ellipse at top right, #c9a8b8 0%, transparent 50%), #3d3b5e"
          sparkline={sparklines?.sales}
          detail={salesDetailText}
        />

        {/* Net Profit — white bg + gradient text */}
        <KpiCard
          label="Net Profit"
          value={netProfit}
          formatted={fmtEur(netProfit)}
          prevValue={prevNetProfit}
          loading={loading}
          gradientText
          note={totalSales > 0 ? `${((netProfit / totalSales) * 100).toFixed(1)}% du CA` : undefined}
          sparkline={sparklines?.gross}
          tooltip={netProfitTooltip}
        />

        {/* ROAS Réel — key metric alongside P&L */}
        <KpiCard
          label="ROAS réel"
          value={roasReel}
          formatted={`${roasReel.toFixed(2)}x`}
          prevValue={prevRoasReel}
          loading={loading}
          note="CA / dépense pub"
        />
      </div>

      {/* ── Secondary white cards ────────────────────────────────────────────── */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard label="Commandes"    value={c.order_count}  formatted={fmtNum(c.order_count)}  prevValue={p.order_count}   loading={loading} />
        <KpiCard label="Panier moyen" value={panierMoyen}    formatted={fmtEur(panierMoyen)}    prevValue={prevPanierMoyen} loading={loading} note={giftingCount > 0 ? 'hors gifting' : undefined} />
        <KpiCard
          label="Gifting"
          value={giftingCount}
          formatted={fmtNum(giftingCount)}
          prevValue={prevGiftingCount}
          loading={loading}
          note={giftingCogs > 0 ? `${fmtEur(giftingCogs)} offerts` : undefined}
        />
        <KpiCard label="Marketing"    value={c.marketing}    formatted={fmtEur(c.marketing)}    prevValue={p.marketing}     loading={loading} inverse />
        <KpiCard label="CPA"        value={cpo}      formatted={cpo > 0 ? `${fmtEur(cpo)}` : '—'}    prevValue={prevCpo}     loading={loading} inverse note="coût par achat" />
        <KpiCard label="COGS"       value={c.cogs}   formatted={fmtEur(c.cogs)}  prevValue={p.cogs}  loading={loading} inverse />
        <KpiCard label="Retours"    value={c.returns} formatted={fmtEur(c.returns)} prevValue={p.returns} loading={loading} inverse note={returnRate > 0 ? `${returnRate.toFixed(1)}% du CA` : undefined} />
        <KpiCard label="Transaction Fees" value={c.transaction_fees} formatted={fmtEur(c.transaction_fees)} prevValue={p.transaction_fees} loading={loading} inverse note={totalSales > 0 ? `${((c.transaction_fees / totalSales) * 100).toFixed(1)}% du CA` : undefined} />
        <KpiCard
          label="Fulfillment"
          value={c.fulfillment}
          formatted={fmtEur(c.fulfillment)}
          prevValue={p.fulfillment}
          loading={loading}
          inverse
          note={!fulfillmentIsUnconfigured && c.order_count > 0 && !c.fulfillment_note ? `${fmtEur(fulfillmentPerOrder)}/cmd` : undefined}
          detail={c.fulfillment_note}
          isEmpty={fulfillmentIsUnconfigured}
          unconfiguredHref={fulfillmentIsUnconfigured ? `/${brand}/settings` : undefined}
          tooltip={fulfillmentTooltip}
        />
        <KpiCard label="Apps Shopify"    value={c.app_charges}      formatted={fmtEur(c.app_charges)}   prevValue={p.app_charges}      loading={loading} inverse isEmpty unconfiguredHref={`/${brand}/settings`} />
        <KpiCard
          label="Op. Expenses"
          value={c.op_expenses}
          formatted={fmtEur(c.op_expenses)}
          prevValue={p.op_expenses}
          loading={loading}
          inverse
          isEmpty
          unconfiguredHref={`/${brand}/settings`}
          tooltip={(c.salaires ?? 0) > 0 || (c.charges_infra ?? 0) > 0 ? [
            (c.salaires ?? 0) > 0      ? `Salaires        ${fmtEur(c.salaires!)}` : null,
            (c.charges_infra ?? 0) > 0 ? `Loyers/crédits  ${fmtEur(c.charges_infra!)}` : null,
            `= ${fmtEur(c.op_expenses)}`,
          ].filter(Boolean).join('\n') : undefined}
        />
        {brand === 'bowa' && (
          <KpiCard
            label="TVA collectée"
            value={tvaCollectee}
            formatted={fmtEur(tvaCollectee)}
            prevValue={prevTvaCollectee}
            loading={loading}
            note="CA TTC ÷ 6"
          />
        )}
      </div>

    </div>
  )
}
