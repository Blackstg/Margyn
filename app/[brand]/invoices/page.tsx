'use client'

import { useState, useEffect, useRef } from 'react'
import { useParams } from 'next/navigation'
import { useUrlState } from '@/lib/useUrlState'
import ShippingForecastCheck from '@/components/margins/ShippingForecastCheck'
import { read, utils } from 'xlsx'
import { Upload, TrendingUp, AlertTriangle, CheckCircle, Loader2, Scale, Gavel } from 'lucide-react'
import { toInvoiceLine, aggregate } from '@/lib/invoices/model'

type AnoOrder = { order_key: string; months: string[]; net: number; amount: number; is_split: boolean }
type AnoGroup = { rule: string; label: string; level: 'red' | 'orange'; count: number; total: number; orders: AnoOrder[] }
type AnoResponse = { claim: number; claimOrders: number; potential: number; potentialOrders: number; splits: { count: number; surcout: number; avg: number }; groups: AnoGroup[] }
type DrillLine = { invoice_month: string; raw_order_name: string; line_type: string; line_date: string | null; total: number; shipping: number; service: number; duties: number; is_fw: boolean; origin: string | null }
type AuditOrder = { order: string; zone: string; is_split: boolean; items: number; kg: number; ship: number; serv: number; expShip: number; expServ: number; over: number }
type AuditRow = { month: string; usd_eur: number; orders: number; with_weight: number; weight_coverage: number; surcharge_strong: number; surcharge_ch: number; split_surcharge: number; split_count: number; details: { model: { intercept: number; slope: number; r2: number }; orders: AuditOrder[] }; computed_at: string }
type AuditSummary = { month: string; surcharge_strong: number; surcharge_ch: number; split_surcharge: number; split_count: number; weight_coverage: number }

// Phrase d'explication par règle (affichée sous chaque groupe d'anomalies).
const RULE_HELP: Record<string, string> = {
  R1: 'Commande facturée plusieurs fois sans avoir correspondant : le logisticien doit rembourser les charges en trop.',
  R2: 'Un avoir reçu ne correspond à aucune charge : écart à récupérer auprès du logisticien.',
  J1: 'Refacturée plus cher que la charge annulée : à faire justifier avant de réclamer.',
  J2: 'Expédiée en plusieurs colis (surcoût de transport) : à vérifier que le fractionnement était justifié.',
}

interface InvoiceRow {
  order_name: string
  date: string
  service_price: number
  shipping_price: number
  total_price: number
  isFW: boolean
  sku: string
}

interface Anomaly {
  type: 'double_billing' | 'high_shipping' | 'high_service' | 'suspicious'
  order_name: string
  detail: string
  amount: number
  logistician_shipping?: number  // high_shipping only
  logistician_service?:  number  // high_service only
}

interface SplitShipment {
  order_name: string
  amount: number
}

interface ShippingDetail {
  country:       string
  country_code:  string
  customer_paid: number
}

interface ShippingContext {
  order_item_count:     number
  similar_orders_count: number
  similar_avg_shipping: number
  pct_above:            number
}

interface MonthlySummary {
  month:                string
  fw_count:             number
  fw_total:             number
  normal_total:         number
  double_billing_count: number
  anomaly_count?:       number
}


function excelDate(v: unknown): string {
  if (typeof v === 'number') return new Date((v - 25569) * 86400 * 1000).toISOString().slice(0, 10)
  return String(v ?? '')
}

function toNum(v: unknown): number {
  const n = parseFloat(String(v ?? '').replace(',', '.'))
  return isNaN(n) ? 0 : n
}

function isFW(r: Record<string, unknown>): boolean {
  return String(r['order_id'] ?? '').startsWith('FR_') || r['attributes'] === 'FW'
}

function detectAnomalies(
  rows: InvoiceRow[],
  orderWarehouse: Record<string, string | null>
): { anomalies: Anomaly[]; splitShipments: SplitShipment[] } {
  const anomalies: Anomaly[]            = []
  const splitShipments: SplitShipment[] = []
  const normal = rows.filter(r => !r.isFW)
  const fw     = rows.filter(r => r.isFW)

  // 1. Double billing vs split shipment
  const normalNames = new Set(normal.map(r => r.order_name))
  for (const r of fw) {
    if (!normalNames.has(r.order_name)) continue
    const warehouse = orderWarehouse[r.order_name]
    if (warehouse === 'Les deux') {
      splitShipments.push({ order_name: r.order_name, amount: r.total_price })
    } else {
      anomalies.push({
        type: 'double_billing',
        order_name: r.order_name,
        detail: 'Commande facturée en normal et en renvoi FW',
        amount: r.total_price,
      })
    }
  }

  // 2. Abnormally high shipping: > mean + 2.5 * std dev
  const shippingValues = normal.map(r => r.shipping_price).filter(v => v > 0)
  if (shippingValues.length > 5) {
    const mean = shippingValues.reduce((s, v) => s + v, 0) / shippingValues.length
    const std  = Math.sqrt(shippingValues.reduce((s, v) => s + (v - mean) ** 2, 0) / shippingValues.length)
    const threshold = mean + 2.5 * std
    for (const r of normal) {
      if (r.shipping_price > threshold && r.shipping_price > mean * 3) {
        anomalies.push({
          type: 'high_shipping',
          order_name: r.order_name,
          detail: `Shipping $${r.shipping_price.toFixed(2)} vs moyenne $${mean.toFixed(2)}`,
          amount: r.shipping_price - mean,
          logistician_shipping: r.shipping_price,
        })
      }
    }
  }

  // 2bis. Service fee (frais de prépa) anormalement élevé — ex. bug logisticien qui
  // DOUBLE le service fee sur les commandes multi-produits expédiées de France.
  // Le shipping peut être correct mais le service fee gonflé → on le détecte à part.
  const serviceValues = normal.map(r => r.service_price).filter(v => v > 0)
  if (serviceValues.length > 5) {
    const mean = serviceValues.reduce((s, v) => s + v, 0) / serviceValues.length
    const std  = Math.sqrt(serviceValues.reduce((s, v) => s + (v - mean) ** 2, 0) / serviceValues.length)
    const threshold = mean + 2.5 * std
    for (const r of normal) {
      if (r.service_price > threshold && r.service_price > mean * 3) {
        anomalies.push({
          type: 'high_service',
          order_name: r.order_name,
          detail: `Service fee $${r.service_price.toFixed(2)} vs moyenne $${mean.toFixed(2)}`,
          amount: r.service_price - mean,
          logistician_service: r.service_price,
        })
      }
    }
  }

  // 3. Suspicious: total_price > 99th percentile
  const totals = rows.map(r => r.total_price).sort((a, b) => a - b)
  const p99    = totals[Math.floor(totals.length * 0.99)] ?? Infinity
  for (const r of rows) {
    if (r.total_price > p99 && r.total_price > 100) {
      anomalies.push({
        type: 'suspicious',
        order_name: r.order_name,
        detail: `Montant total $${r.total_price.toFixed(2)} (top 1%)`,
        amount: r.total_price,
      })
    }
  }

  return { anomalies, splitShipments }
}

function computeShippingContext(
  rows: InvoiceRow[],
  highShippingOrders: Record<string, number>,
  itemCounts: Record<string, number>  // sum of line_item quantities from Shopify
): Record<string, ShippingContext> {
  const normal = rows.filter(r => !r.isFW)

  // One shipping value per order (first row seen)
  const shippingPerOrder: Record<string, number> = {}
  const seen = new Set<string>()
  for (const r of normal) {
    if (!seen.has(r.order_name)) {
      shippingPerOrder[r.order_name] = r.shipping_price
      seen.add(r.order_name)
    }
  }

  const result: Record<string, ShippingContext> = {}

  for (const orderName of Object.keys(highShippingOrders)) {
    const n = itemCounts[orderName]
    // Skip if item count unknown — avoids showing misleading "1 article" when API didn't return data
    if (n === undefined || n === 0) continue

    const flaggedShipping = highShippingOrders[orderName]

    // Similar orders: exact same item count, positive shipping, excluding the flagged order
    // Only include orders whose item count was actually fetched from Shopify
    const similarShippings = Object.keys(shippingPerOrder)
      .filter(name => {
        const count = itemCounts[name]
        return name !== orderName && count !== undefined && count > 0 && count === n
      })
      .map(name => shippingPerOrder[name])
      .filter(v => v > 0)

    const avgShipping = similarShippings.length > 0
      ? similarShippings.reduce((s, v) => s + v, 0) / similarShippings.length
      : 0

    const pctAbove = avgShipping > 0
      ? ((flaggedShipping - avgShipping) / avgShipping) * 100
      : 0

    result[orderName] = {
      order_item_count:     n,
      similar_orders_count: similarShippings.length,
      similar_avg_shipping: avgShipping,
      pct_above:            pctAbove,
    }
  }

  return result
}

// Boutique Shopify (handle admin) par marque, pour les liens vers les commandes.
const STORE_HANDLE: Record<string, string> = { moom: 'moom-paris', krom: 'jrgtbb-ru' }

export default function FacturesLogisticienPage() {
  const params = useParams()
  const brand = typeof params?.brand === 'string' ? params.brand : 'moom'
  const storeHandle = STORE_HANDLE[brand] ?? ''
  const fileRef = useRef<HTMLInputElement>(null)

  const [month, setMonth]                   = useState('')
  const [fileName, setFileName]             = useState('')
  const [loading, setLoading]               = useState(false)
  const [lookingUp, setLookingUp]           = useState(false)
  const [loadingHistory, setLoadingHistory] = useState(false)
  const [rows, setRows]                     = useState<InvoiceRow[]>([])
  const [anomalies, setAnomalies]           = useState<Anomaly[]>([])
  const [splitShipments, setSplitShipments] = useState<SplitShipment[]>([])
  const [shippingDetails, setShippingDetails]   = useState<Record<string, ShippingDetail>>({})
  const [shippingContext, setShippingContext]    = useState<Record<string, ShippingContext>>({})
  const [history, setHistory]               = useState<MonthlySummary[]>([])
  const [saving, setSaving]                 = useState(false)
  const [saved, setSaved]                   = useState(false)
  const [parseError, setParseError]         = useState('')
  const [usdEurRate, setUsdEurRate]         = useState(0.92)
  const [monthFx, setMonthFx]               = useState<number | null>(null)  // taux USD→EUR FIGÉ du mois affiché
  const [view, setView]                     = useUrlState<'facture' | 'contestation' | 'prevision'>('view', 'facture')
  const [anoData, setAnoData]               = useState<AnoResponse | null>(null)
  const [anoSearch, setAnoSearch]           = useState('')
  const [anoFilter, setAnoFilter]           = useState<'all' | 'red' | 'orange'>('all')
  const [anoScope, setAnoScope]             = useState<'month' | 'all'>('month')  // liste : ce mois vs toutes périodes
  const [drillKey, setDrillKey]             = useState<string | null>(null)
  const [drillData, setDrillData]           = useState<{ net: number; fx: number; lines: DrillLine[] } | null>(null)
  const [dragOver, setDragOver]             = useState(false)
  // Audit « coût attendu » figé (Lot 3) : mois affiché + liste tous mois.
  const [auditMonthData, setAuditMonthData] = useState<AuditRow | null>(null)
  const [auditAll, setAuditAll]             = useState<AuditSummary[]>([])
  const [auditRefreshing, setAuditRefreshing] = useState(false)

  // Anomalies réelles (Lot 2) — par commande, tous mois confondus (remplace les faux positifs).
  useEffect(() => {
    fetch(`/api/factures-logisticien/anomalies?brand=${brand}`)
      .then(r => r.json()).then(d => setAnoData(d)).catch(() => {})
    fetch(`/api/factures-logisticien/audit?brand=${brand}`)
      .then(r => r.json()).then(d => setAuditAll(d.audits ?? [])).catch(() => {})
  }, [brand])

  // Drill-down : historique complet d'une commande au clic.
  useEffect(() => {
    if (!drillKey) { setDrillData(null); return }
    setDrillData(null)
    fetch(`/api/factures-logisticien/order?brand=${brand}&key=${encodeURIComponent(drillKey)}`)
      .then(r => r.json()).then(d => setDrillData(d)).catch(() => {})
  }, [drillKey, brand])

  // Taux USD→EUR live (frankfurter.app, gratuit sans clé)
  useEffect(() => {
    fetch('https://api.frankfurter.dev/v1/latest?from=USD&to=EUR')
      .then(r => r.json())
      .then(d => { if (d.rates?.EUR) setUsdEurRate(d.rates.EUR) })
      .catch(() => {})
  }, [])

  const autoLoaded = useRef(false)
  useEffect(() => {
    fetch(`/api/factures-logisticien/history?brand=${brand}`)
      .then(r => r.json())
      .then(d => {
        const sums = d.summaries ?? []
        setHistory(sums)
        // Ouvre d'office le dernier mois uploadé (plus de clic manuel).
        if (!autoLoaded.current && sums.length > 0) {
          autoLoaded.current = true
          const latest = [...sums].sort((a: { month: string }, b: { month: string }) => b.month.localeCompare(a.month))[0]
          if (latest?.month) loadHistoricalMonth(latest.month)
        }
      })
      .catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function loadHistoricalMonth(m: string) {
    setLoadingHistory(true)
    setMonth(m)
    // Taux USD→EUR FIGÉ du mois (depuis /summary) → l'euro ne bouge plus d'un jour à l'autre.
    fetch(`/api/factures-logisticien/summary?month=${m}&brand=${brand}`)
      .then(r => r.json()).then(s => { if (s?.fx) setMonthFx(Number(s.fx)) }).catch(() => {})
    // Audit « coût attendu » figé du mois (lecture instantanée du stocké).
    setAuditMonthData(null)
    fetch(`/api/factures-logisticien/audit?month=${m}&brand=${brand}`)
      .then(r => r.json()).then(d => setAuditMonthData(d.audit ?? null)).catch(() => {})
    try {
      const d = await fetch(`/api/factures-logisticien/history?month=${m}&brand=${brand}`).then(r => r.json())
      const s = d.summary
      if (s) {
        setRows(s.invoice_rows ?? [])
        setAnomalies(s.anomalies_data ?? [])
        setSplitShipments(s.split_shipments_data ?? [])
        setShippingDetails(s.shipping_details_data ?? {})
        setShippingContext(s.shipping_context_data ?? {})
        setFileName(`${m} (historique)`)
        setSaved(true)
      }
    } catch { /* ignore */ }
    setLoadingHistory(false)
  }

  // Recalcule l'audit « coût attendu » du mois affiché (join Shopify) et le refige.
  async function refreshAudit() {
    if (!month) return
    setAuditRefreshing(true)
    try {
      const d = await fetch(`/api/factures-logisticien/audit?month=${month}&brand=${brand}`, { method: 'POST', signal: AbortSignal.timeout(180000) }).then(r => r.json())
      if (d.audit) setAuditMonthData(d.audit)
      fetch(`/api/factures-logisticien/audit?brand=${brand}`).then(r => r.json()).then(x => setAuditAll(x.audits ?? [])).catch(() => {})
    } catch { /* ignore */ } finally { setAuditRefreshing(false) }
  }

  function handleFileInput(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    if (fileRef.current) fileRef.current.value = ''
    setFileName(file.name)
    processFile(file)
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault()
    setDragOver(false)
    if (!month) return
    const file = e.dataTransfer.files?.[0]
    if (!file || !/\.(xlsx|xls)$/i.test(file.name)) { setParseError('Dépose un fichier .xlsx'); return }
    setFileName(file.name)
    processFile(file)
  }

  async function processFile(file: File) {
    setLoading(true)
    setSaved(false)
    setRows([])

    let parsed: InvoiceRow[] = []
    try {
      const buf = await file.arrayBuffer()
      const wb  = read(buf)
      const ws  = wb.Sheets[wb.SheetNames[0]]
      const raw: Record<string, unknown>[] = utils.sheet_to_json(ws, { defval: '' })

      // Log columns for debugging
      if (raw.length > 0) console.log('[invoice] colonnes détectées:', Object.keys(raw[0]))

      // Flexible column lookup: case-insensitive, ignores spaces/underscores
      function col(row: Record<string, unknown>, ...candidates: string[]): unknown {
        const keys = Object.keys(row)
        for (const c of candidates) {
          const norm = c.toLowerCase().replace(/[\s_-]/g, '')
          const found = keys.find(k => k.toLowerCase().replace(/[\s_-]/g, '') === norm)
          if (found !== undefined && row[found] !== '' && row[found] !== undefined && row[found] !== null) return row[found]
        }
        return ''
      }

      parsed = raw.map(r => ({
        order_name:     String(col(r, 'order_name', 'order name', 'order', 'reference', 'ref', 'commande', 'numero commande', 'numéro commande')).trim(),
        date:           excelDate(col(r, 'date', 'created', 'created_at', 'created at', 'order_date', 'order date', 'Date')),
        service_price:  toNum(col(r, 'service_price', 'service fee', 'service price', 'serviceprice', 'preparation', 'prep', 'picking', 'service')),
        shipping_price: toNum(col(r, 'shipping_price', 'shipping fee', 'shipping price', 'shippingprice', 'shipping', 'livraison', 'transport', 'frais livraison', 'frais de port')),
        total_price:    toNum(col(r, 'total_price', 'total price', 'total fee', 'totalprice', 'total', 'montant', 'amount', 'prix total')),
        isFW:           isFW(r),
        sku:            String(col(r, 'sku', 'SKU', 'product_sku', 'variant_sku', 'article', 'reference produit', 'réf')).trim(),
      })).filter(r => r.order_name !== '')
    } catch (err) {
      console.error('[invoice] erreur parsing:', err)
      setLoading(false)
      return
    }

    setLoading(false)

    if (parsed.length === 0) {
      setParseError('Aucune ligne reconnue dans ce fichier. Vérifie que les colonnes s\'appellent bien order_name, total_price, etc.')
      return
    }
    setParseError('')

    // Pre-identify double billing candidates
    const parsedNormal  = parsed.filter(r => !r.isFW)
    const parsedFW      = parsed.filter(r => r.isFW)
    const normalNameSet = new Set(parsedNormal.map(r => r.order_name))
    const dbCandidates  = parsedFW.filter(r => normalNameSet.has(r.order_name)).map(r => r.order_name)

    // Pre-identify high shipping candidates (statistical detection)
    const shipVals = parsedNormal.map(r => r.shipping_price).filter(v => v > 0)
    const highShippingOrders: Record<string, number> = {}
    if (shipVals.length > 5) {
      const mean = shipVals.reduce((s, v) => s + v, 0) / shipVals.length
      const std  = Math.sqrt(shipVals.reduce((s, v) => s + (v - mean) ** 2, 0) / shipVals.length)
      const thr  = mean + 2.5 * std
      for (const r of parsedNormal) {
        if (r.shipping_price > thr && r.shipping_price > mean * 3) {
          highShippingOrders[r.order_name] = r.shipping_price
        }
      }
    }

    // Parallel Shopify lookups
    let orderWarehouse:     Record<string, string | null>  = {}
    let newShippingDetails: Record<string, ShippingDetail> = {}
    let itemCounts:         Record<string, number>         = {}

    const hasHighShipping  = Object.keys(highShippingOrders).length > 0
    // Always include high-shipping orders in the item-count batch even if the list is otherwise empty
    const normalOrderNames = hasHighShipping
      ? [...new Set([
          ...Object.keys(highShippingOrders),
          ...parsedNormal.map(r => r.order_name),
        ])]
      : []

    if (dbCandidates.length > 0 || hasHighShipping) {
      setLookingUp(true)
      try {
        const [warehouseRes, shippingRes, itemCountRes] = await Promise.all([
          dbCandidates.length > 0
            ? fetch('/api/shopify/order-warehouse', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ order_names: dbCandidates }),
              }).then(r => r.json()).catch(() => ({ results: {} }))
            : Promise.resolve({ results: {} }),
          hasHighShipping
            ? fetch('/api/shopify/order-shipping', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  order_names: Object.keys(highShippingOrders),
                }),
              }).then(r => r.json()).catch(() => ({ results: {} }))
            : Promise.resolve({ results: {} }),
          normalOrderNames.length > 0
            ? fetch('/api/shopify/order-item-count', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ order_names: normalOrderNames, month }),
              }).then(r => r.json()).catch(() => ({ results: {} }))
            : Promise.resolve({ results: {} }),
        ])
        orderWarehouse     = warehouseRes.results  ?? {}
        newShippingDetails = shippingRes.results   ?? {}
        itemCounts         = itemCountRes.results  ?? {}
      } catch { /* fallback: conservative classification */ }
      setLookingUp(false)
    }

    const newShippingContext = computeShippingContext(parsed, highShippingOrders, itemCounts)
    const { anomalies: detected, splitShipments: splits } = detectAnomalies(parsed, orderWarehouse)
    setRows(parsed)
    setAnomalies(detected)
    setSplitShipments(splits)
    setShippingDetails(newShippingDetails)
    setShippingContext(newShippingContext)
    setSaved(false)
  }

  async function handleSave() {
    if (!month || !rows.length) return
    setSaving(true)
    const normalRows = rows.filter(r => !r.isFW)
    const fwRows     = rows.filter(r => r.isFW)
    const doubles    = anomalies.filter(a => a.type === 'double_billing').length
    await fetch(`/api/factures-logisticien/history?brand=${brand}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        month,
        normal_count:          normalRows.length,
        fw_count:              fwRows.length,
        normal_total:          normalRows.reduce((s, r) => s + r.total_price, 0),
        fw_total:              fwRows.reduce((s, r) => s + r.total_price, 0),
        double_billing_count:  doubles,
        anomaly_count:         anomalies.length,
        invoice_rows:          rows,
        anomalies_data:        anomalies,
        split_shipments_data:  splitShipments,
        shipping_details_data: shippingDetails,
        shipping_context_data: shippingContext,
      }),
    })
    const updated = await fetch(`/api/factures-logisticien/history?brand=${brand}`).then(r => r.json())
    setHistory(updated.summaries ?? [])
    setSaving(false)
    setSaved(true)
  }

  // Totaux SIGNÉS (avoirs déduits), par commande distincte — même modèle testé que la base.
  const signed = aggregate(rows.map(r => toInvoiceLine(r as Parameters<typeof toInvoiceLine>[0])))
  const total         = signed.netTotal
  const shippingTotal = signed.netShipping
  const serviceTotal  = signed.netService
  const dutiesTotal   = signed.netDuties
  const avgPerOrder   = signed.costPerOrder
  // € en principal, $ dessous. Taux FIGÉ du mois affiché (monthFx) → l'euro ne dérive
  // pas d'un jour à l'autre ; fallback sur le taux live tant que le mois n'est pas chargé.
  const fxRate = monthFx ?? usdEurRate
  const eur0 = (usd: number) => `${Math.round(usd * fxRate).toLocaleString('fr-FR')} €`
  const eur2 = (usd: number) => `${(usd * fxRate).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`

  const chartData = [...history].sort((a, b) => a.month.localeCompare(b.month)).slice(-6)
  const maxTotal  = Math.max(...chartData.map(d => d.normal_total || 0), 1)

  const monthLabel = month ? new Date(month + '-02').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }) : ''
  // Mois ayant au moins une commande ROUGE (à réclamer) → point rouge des pills + verdict.
  const claimMonthSet = new Set<string>()
  if (anoData) for (const g of anoData.groups) if (g.level === 'red') for (const o of g.orders) o.months.forEach(mm => claimMonthSet.add(mm))
  // Montant rouge attribuable au mois affiché + mois concernés par le total rouge.
  let monthClaim = 0, monthClaimOrders = 0
  const claimMonthsList: string[] = []
  if (anoData) {
    for (const g of anoData.groups) if (g.level === 'red') for (const o of g.orders) {
      if (month && o.months.includes(month)) { monthClaim += o.amount; monthClaimOrders++ }
      o.months.forEach(mm => { if (!claimMonthsList.includes(mm)) claimMonthsList.push(mm) })
    }
  }
  const fmtMonth = (m: string) => new Date(m + '-02').toLocaleDateString('fr-FR', { month: 'long' })
  const otherClaimMonths = claimMonthsList.filter(m => m !== month).sort()

  // ── Chiffres scope-aware (ce mois vs toutes périodes) ─────────────────────────
  // À réclamer (CERTAIN) = double facturation R1/R2. À justifier = surfacturation vs
  // coût attendu + refacturation (J1) + fractionnement (surcoût vs attendu). Lot 3.
  const j1Orders = anoData?.groups.find(g => g.rule === 'J1')?.orders ?? []
  const monthJ1 = month ? j1Orders.filter(o => o.months.includes(month)).reduce((s, o) => s + o.amount, 0) : 0
  const allJ1 = j1Orders.reduce((s, o) => s + o.amount, 0)
  const auditStrongAll = auditAll.reduce((s, a) => s + (a.surcharge_strong || 0), 0)
  const auditSplitAll = auditAll.reduce((s, a) => s + (a.split_surcharge || 0), 0)

  const isMonthScope = anoScope === 'month'
  const reclamerUsd = isMonthScope ? monthClaim : (anoData?.claim ?? 0)
  const reclamerOrders = isMonthScope ? monthClaimOrders : (anoData?.claimOrders ?? 0)
  const surfacturation = isMonthScope ? (auditMonthData?.surcharge_strong ?? 0) : auditStrongAll
  const fractionnement = isMonthScope ? (auditMonthData?.split_surcharge ?? 0) : auditSplitAll
  const refacturation = isMonthScope ? monthJ1 : allJ1
  const justifierUsd = surfacturation + fractionnement + refacturation
  const scopeLabel = isMonthScope ? (monthLabel || 'ce mois') : 'toutes périodes'

  const sortedHistory = [...history].sort((a, b) => b.month.localeCompare(a.month))

  return (
    <div className="min-h-screen bg-[#f8f7f5] pl-[72px]">
      <div className="max-w-6xl mx-auto px-6 py-8 space-y-6">

        {/* Header */}
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#aeb0c9] mb-1">Mōom</p>
          <h1 className="text-xl font-bold text-[#1a1a2e]">Factures</h1>
        </div>

        {/* Onglets */}
        <div className="flex items-center gap-1 border-b border-[#e8e4e0]">
          {([['facture', 'Facturation'], ['contestation', 'Contestation'], ['prevision', 'Livraison estimée']] as const).map(([v, l]) => (
            <button
              key={v}
              onClick={() => setView(v)}
              className={`flex items-center gap-1.5 px-4 py-2 text-sm font-medium -mb-px border-b-2 transition-colors ${
                view === v ? 'border-[#1a1a2e] text-[#1a1a2e]' : 'border-transparent text-[#9b9b93] hover:text-[#6b6b63]'
              }`}
            >
              {v === 'contestation' && <Gavel size={13} strokeWidth={2} />}
              {l}
            </button>
          ))}
        </div>

        {view === 'prevision' ? (
          <ShippingForecastCheck brand={brand} />
        ) : view === 'contestation' ? (
          <ContestationView
            brand={brand}
            rate={fxRate}
            months={sortedHistory.map(h => h.month)}
            onPickMonth={setMonth}
          />
        ) : (
        <>

        {/* Barre d'outils : navigation par mois (récent → ancien) + import */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-white rounded-[16px] shadow-[0_2px_12px_rgba(0,0,0,0.06)] px-4 py-3">
          <div className="flex items-center gap-1.5 overflow-x-auto">
            <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#9b9b93] mr-1 shrink-0">Période</span>
            {sortedHistory.length === 0 ? (
              <span className="text-sm text-[#9b9b93]">Aucune facture importée</span>
            ) : sortedHistory.map(h => {
              const active = month === h.month && rows.length > 0
              return (
                <button key={h.month} onClick={() => loadHistoricalMonth(h.month)}
                  className={`shrink-0 px-3.5 py-1.5 rounded-xl text-sm font-medium transition-all flex items-center gap-1.5 ${active ? 'bg-[#1a1a2e] text-white shadow-sm' : 'text-[#6b6b63] hover:bg-[#f5f5f3]'}`}>
                  {new Date(h.month + '-02').toLocaleDateString('fr-FR', { month: 'short', year: '2-digit' })}
                  {claimMonthSet.has(h.month) && <span title="Montant à réclamer sur ce mois" className={`w-1.5 h-1.5 rounded-full ${active ? 'bg-[#f8a0a8]' : 'bg-[#c7293a]'}`} />}
                </button>
              )
            })}
          </div>
          <div
            onDragOver={e => { if (month) { e.preventDefault(); setDragOver(true) } }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
            className={`flex items-center gap-2 shrink-0 border-t sm:border-t-0 sm:border-l border-[#f0f0ee] pt-3 sm:pt-0 sm:pl-3 rounded-xl transition-colors ${dragOver ? 'ring-2 ring-[#1a1a2e]/30 bg-[#f5f5f3]' : ''}`}>
            <input type="month" value={month} title="Mois de la facture à importer"
              onChange={e => { setMonth(e.target.value); setRows([]); setAnomalies([]); setSplitShipments([]); setShippingDetails({}); setShippingContext({}); setFileName('') }}
              className="rounded-xl border border-[#e8e4e0] px-3 py-1.5 text-sm text-[#1a1a2e] focus:outline-none focus:ring-2 focus:ring-[#aeb0c9]/40" />
            <label className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${month ? 'bg-[#1a1a2e] text-white cursor-pointer hover:bg-[#2d2d4a]' : 'bg-[#f0f0ee] text-[#9b9b93] cursor-not-allowed'}`}
              title={month ? 'Importer ou glisser un .xlsx pour ce mois' : 'Choisis le mois d’abord'}>
              <Upload size={14} /> {dragOver ? 'Déposer ici' : 'Importer'}
              <input ref={fileRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={handleFileInput} disabled={!month} />
            </label>
          </div>
        </div>

        {loading        && <p className="text-sm text-[#9b9b93] text-center">Lecture du fichier…</p>}
        {lookingUp      && <p className="text-sm text-[#9b9b93] text-center">Vérification auprès de Shopify…</p>}
        {loadingHistory && <p className="text-sm text-[#9b9b93] text-center">Chargement de l&apos;historique…</p>}
        {parseError && (
          <div className="rounded-[14px] bg-[#fef2f2] border border-[#fecaca] px-5 py-4">
            <p className="text-sm font-semibold text-[#c7293a] mb-1">Fichier non reconnu</p>
            <p className="text-xs text-[#6b6b63]">{parseError}</p>
          </div>
        )}

        {rows.length > 0 && (
          <div className={`rounded-[16px] px-5 py-4 flex items-center justify-between gap-4 shadow-[0_2px_12px_rgba(0,0,0,0.08)] ${saved ? 'bg-[#f0fdf4] border border-[#bbf7d0]' : 'bg-[#1a1a2e]'}`}>
            <div>
              {saved ? (
                <p className="text-sm font-semibold text-[#15803d]">✓ {fileName || 'Facture'} — enregistrée dans le système</p>
              ) : (
                <>
                  <p className="text-sm font-semibold text-white">{rows.length} lignes chargées · {anomalies.length} anomalie{anomalies.length !== 1 ? 's' : ''}</p>
                  <p className="text-xs text-white/50 mt-0.5">Clique sur Valider pour enregistrer cette facture</p>
                </>
              )}
            </div>
            {!saved && (
              <button
                onClick={handleSave}
                disabled={saving}
                className="shrink-0 flex items-center gap-2 px-5 py-2.5 rounded-xl bg-white text-[#1a1a2e] text-sm font-bold hover:bg-[#f5f5f3] transition-colors disabled:opacity-50"
              >
                {saving ? (
                  <><svg className="animate-spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>Enregistrement…</>
                ) : (
                  <><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>Valider</>
                )}
              </button>
            )}
          </div>
        )}

        {rows.length > 0 && (
          <>
            {/* KPI — € en principal, $ dessous. Décomposition signée + À réclamer / Potentiel (Lot 2) */}
            <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
              {/* Total net */}
              <div className="bg-white rounded-[14px] shadow-[0_2px_10px_rgba(0,0,0,0.05)] p-4">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-[#6b6b63] mb-2">Total net</p>
                <p className="text-2xl font-bold text-[#1a1a2e]">{eur0(total)}</p>
                <p className="text-[10px] text-[#c0bfba]">${total.toFixed(0)}</p>
                <p className="text-xs text-[#9b9b93] mt-0.5">{signed.orders} cmd · {eur2(avgPerOrder)}/cmd</p>
              </div>
              {/* Transport */}
              <div className="bg-white rounded-[14px] shadow-[0_2px_10px_rgba(0,0,0,0.05)] p-4">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-[#6b6b63] mb-2">Transport</p>
                <p className="text-2xl font-bold text-[#1a1a2e]">{eur0(shippingTotal)}</p>
                <p className="text-[10px] text-[#c0bfba]">${shippingTotal.toFixed(0)}</p>
                <p className="text-xs text-[#9b9b93] mt-0.5">{total > 0 ? `${Math.round(shippingTotal / total * 100)}% du total` : '—'}</p>
              </div>
              {/* Prépa */}
              <div className="bg-white rounded-[14px] shadow-[0_2px_10px_rgba(0,0,0,0.05)] p-4">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-[#6b6b63] mb-2">Prépa</p>
                <p className="text-2xl font-bold text-[#1a1a2e]">{eur0(serviceTotal)}</p>
                <p className="text-[10px] text-[#c0bfba]">${serviceTotal.toFixed(0)}</p>
                <p className="text-xs text-[#9b9b93] mt-0.5">{total > 0 ? `${Math.round(serviceTotal / total * 100)}% du total` : '—'}</p>
              </div>
              {/* Taxes */}
              <div className={`rounded-[14px] shadow-[0_2px_10px_rgba(0,0,0,0.05)] p-4 ${dutiesTotal > 0 ? 'bg-[#fff8ed]' : 'bg-white'}`}>
                <p className="text-[10px] font-semibold uppercase tracking-wide text-[#6b6b63] mb-2">Taxes / douane</p>
                <p className="text-2xl font-bold text-[#1a1a2e]">{eur0(dutiesTotal)}</p>
                <p className="text-[10px] text-[#c0bfba]">${dutiesTotal.toFixed(0)}</p>
                <p className="text-xs text-[#9b9b93] mt-0.5">{total > 0 ? `${Math.round(dutiesTotal / total * 100)}% du total` : '—'}</p>
              </div>
              {/* À réclamer (rouge, CERTAIN) — double facturation R1/R2 */}
              <div className={`rounded-[14px] shadow-[0_2px_10px_rgba(0,0,0,0.05)] p-4 ${reclamerUsd > 0 ? 'bg-[#fef2f2]' : 'bg-white'}`}>
                <div className="flex items-center gap-1.5 mb-2">
                  {reclamerUsd > 0 ? <AlertTriangle size={12} className="text-[#c7293a]" /> : <CheckCircle size={12} className="text-[#1a7f4b]" />}
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-[#6b6b63]">À réclamer</p>
                </div>
                <p className={`text-2xl font-bold ${reclamerUsd > 0 ? 'text-[#c7293a]' : 'text-[#1a7f4b]'}`}>{anoData ? eur0(reclamerUsd) : '…'}</p>
                <p className="text-[10px] text-[#c0bfba]">{anoData ? `$${reclamerUsd.toFixed(0)}` : ''}</p>
                <p className="text-xs text-[#9b9b93] mt-0.5">{anoData ? `${reclamerOrders} cmd · ${scopeLabel} · double facturation` : ''}</p>
              </div>
              {/* À justifier (orange) — surfacturation vs attendu + refacturation + fractionnement */}
              <div className={`rounded-[14px] shadow-[0_2px_10px_rgba(0,0,0,0.05)] p-4 ${justifierUsd > 0 ? 'bg-[#fff8ed]' : 'bg-white'}`}>
                <p className="text-[10px] font-semibold uppercase tracking-wide text-[#6b6b63] mb-2">À justifier</p>
                <p className="text-2xl font-bold text-[#b45309]">{eur0(justifierUsd)}</p>
                <p className="text-[10px] text-[#c0bfba]">${justifierUsd.toFixed(0)} · {scopeLabel}</p>
                <p className="text-xs text-[#9b9b93] mt-0.5">
                  surfact. {eur0(surfacturation)} · refact. {eur0(refacturation)} · fract. {eur0(fractionnement)}
                </p>
              </div>
            </div>

            <div className="flex flex-col lg:flex-row gap-4 items-start">
            {/* Anomalies : verdict du mois + bascule ce mois / toutes périodes + filtres + recherche */}
            <div className="flex-1 min-w-0 bg-white rounded-[16px] shadow-[0_2px_12px_rgba(0,0,0,0.06)] overflow-hidden">
              <div className="px-5 py-4 border-b border-[#f0f0ee] flex items-center gap-3 flex-wrap">
                <AlertTriangle size={13} className={anoData && (anoData.claim + anoData.potential) > 0 ? 'text-[#c7293a]' : 'text-[#1a7f4b]'} />
                <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#6b6b63]">Anomalies</p>
                <div className="flex items-center gap-1 ml-auto bg-[#f5f5f3] rounded-xl p-0.5">
                  <button onClick={() => setAnoScope('month')} className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${anoScope === 'month' ? 'bg-white shadow-sm text-[#1a1a2e]' : 'text-[#6b6b63]'}`}>Ce mois</button>
                  <button onClick={() => setAnoScope('all')} className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${anoScope === 'all' ? 'bg-white shadow-sm text-[#1a1a2e]' : 'text-[#6b6b63]'}`}>Toutes périodes</button>
                </div>
                <div className="flex items-center gap-1 bg-[#f5f5f3] rounded-xl p-0.5">
                  {([['all', 'Tout'], ['red', 'À réclamer'], ['orange', 'À justifier']] as const).map(([k, l]) => (
                    <button key={k} onClick={() => setAnoFilter(k)}
                      className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${anoFilter === k ? 'bg-white shadow-sm text-[#1a1a2e]' : 'text-[#6b6b63]'}`}>{l}</button>
                  ))}
                </div>
                <input value={anoSearch} onChange={e => setAnoSearch(e.target.value)} placeholder="N° de commande…"
                  className="w-40 rounded-xl border border-[#e8e4e0] px-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-[#aeb0c9]/40" />
              </div>
              {/* Verdict du mois affiché */}
              {anoData && month && (
                <div className={`px-5 py-3 border-b text-sm ${monthClaim > 0 ? 'bg-[#fef2f2] border-[#fecaca] text-[#b91c1c]' : 'bg-[#f0fdf4] border-[#bbf7d0] text-[#15803d]'}`}>
                  {monthClaim > 0 ? (
                    <><b className="capitalize">{monthLabel}</b> : <b>{eur0(monthClaim)}</b> à réclamer sur ce mois ({monthClaimOrders} commande{monthClaimOrders > 1 ? 's' : ''}).</>
                  ) : (
                    <><b className="capitalize">{monthLabel}</b> : rien à réclamer sur ce mois.{otherClaimMonths.length > 0 && <span className="text-[#6b6b63]"> Les {eur0(anoData.claim)} à réclamer concernent {otherClaimMonths.map(fmtMonth).join(', ')}.</span>}</>
                  )}
                </div>
              )}
              {(() => {
                const cnt = isMonthScope ? (auditMonthData?.split_count ?? 0) : auditAll.reduce((s, a) => s + (a.split_count || 0), 0)
                if (!cnt) return null
                return (
                  <div className="px-5 py-3 bg-[#f4f6ff] border-b border-[#e8ecfb] text-xs text-[#3730a3]">
                    📦 {cnt} envois fractionnés · surcoût vs coût attendu <b>{eur0(fractionnement)}</b> ({scopeLabel})
                  </div>
                )
              })()}
              {(() => {
                if (!anoData) return <div className="px-5 py-8 text-center text-sm text-[#9b9b93]">Chargement…</div>
                const q = anoSearch.trim().toLowerCase()
                const groups = anoData.groups
                  .filter(g => anoFilter === 'all' || g.level === anoFilter)
                  .map(g => ({ ...g, orders: g.orders.filter(o => (!q || o.order_key.toLowerCase().includes(q)) && (anoScope === 'all' || (month && o.months.includes(month)))) }))
                  .filter(g => g.orders.length > 0)
                if (groups.length === 0) return (
                  <div className="px-5 py-8 flex flex-col items-center gap-2 text-center">
                    <CheckCircle size={24} className="text-[#1a7f4b]" />
                    <p className="text-sm font-medium text-[#1a7f4b]">Aucune anomalie{anoScope === 'month' ? ' sur ce mois' : q || anoFilter !== 'all' ? ' pour ce filtre' : ''}</p>
                  </div>
                )
                return (
                  <div className="divide-y divide-[#f0f0ee]">
                    {groups.map((g) => (
                      <details key={g.rule} open={!!q || anoFilter !== 'all' || anoScope === 'month'}>
                        <summary className="flex items-center gap-2 px-5 py-3 cursor-pointer list-none hover:bg-[#faf9f8]">
                          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-md ${g.level === 'red' ? 'bg-[#fce8ea] text-[#c7293a]' : 'bg-[#fff3cd] text-[#b45309]'}`}>{g.rule}</span>
                          <span className="text-sm font-medium text-[#1a1a2e]">{g.label}</span>
                          <span className="text-xs text-[#9b9b93]">· {g.orders.length} cmd</span>
                          <span className={`ml-auto text-sm font-bold tabular-nums ${g.level === 'red' ? 'text-[#c7293a]' : 'text-[#b45309]'}`}>{eur0(g.orders.reduce((s, o) => s + o.amount, 0))}</span>
                        </summary>
                        {RULE_HELP[g.rule] && <p className="px-5 pb-2 -mt-1 text-[11px] text-[#9b9b93]">{RULE_HELP[g.rule]}</p>}
                        <div className="divide-y divide-[#f8f8f7] bg-[#fcfcfb]">
                          {g.orders.slice(0, 80).map((o) => (
                            <button key={o.order_key} onClick={() => setDrillKey(o.order_key)} className="w-full flex items-center gap-3 px-5 py-2 text-left hover:bg-[#f0f0ee] transition-colors">
                              <span className="font-mono text-xs text-[#4338ca]">{o.order_key}</span>
                              {o.is_split && <span className="text-[9px] px-1 py-0.5 rounded bg-[#eef2ff] text-[#4338ca]">fractionné</span>}
                              <span className="text-[10px] text-[#9b9b93]">{o.months.join(', ')}</span>
                              <span className="ml-auto text-xs font-semibold text-[#1a1a2e] tabular-nums">{eur2(o.amount)}</span>
                              <span className="text-[10px] text-[#c0bfba] w-16 text-right">${o.amount.toFixed(2)}</span>
                            </button>
                          ))}
                          {g.orders.length > 80 && <div className="px-5 py-2 text-[11px] text-[#9b9b93]">… {g.orders.length - 80} autres</div>}
                        </div>
                      </details>
                    ))}
                  </div>
                )
              })()}
            </div>

            {/* Colonne droite collante : coût attendu + évolution */}
            <div className="w-full lg:w-80 shrink-0 lg:sticky lg:top-4 flex flex-col gap-4">

            {/* Coût attendu (audit figé Lot 3) */}
            <div className="bg-white rounded-[16px] shadow-[0_2px_12px_rgba(0,0,0,0.06)] p-5">
              <div className="flex items-center gap-2 mb-4">
                <Scale size={14} className="text-[#aeb0c9]" />
                <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#6b6b63]">Coût attendu — {monthLabel || 'mois'}</p>
                <button onClick={refreshAudit} disabled={auditRefreshing || !month} title="Recalculer depuis Shopify (poids/pays)"
                  className="ml-auto text-[10px] px-2 py-1 rounded-lg border border-[#e8e4e0] text-[#6b6b63] hover:bg-[#f5f5f3] disabled:opacity-40 flex items-center gap-1">
                  {auditRefreshing ? <Loader2 size={11} className="animate-spin" /> : null}{auditRefreshing ? 'Calcul…' : 'Rafraîchir'}
                </button>
              </div>
              {!auditMonthData ? (
                <p className="text-xs text-[#9b9b93]">Audit non calculé pour ce mois. Clique « Rafraîchir » (quelques secondes).</p>
              ) : (
                <div className="space-y-2 text-sm">
                  <div className="flex justify-between"><span className="text-[#6b6b63]">Surfacturation vs attendu</span><b className="text-[#b45309]">{eur0(auditMonthData.surcharge_strong)}</b></div>
                  {auditMonthData.surcharge_ch > 0 && <div className="flex justify-between text-xs"><span className="text-[#9b9b93]">dont Suisse (douane, à part)</span><span className="text-[#9b7d1f]">{eur0(auditMonthData.surcharge_ch)}</span></div>}
                  <div className="flex justify-between"><span className="text-[#6b6b63]">Fractionnement ({auditMonthData.split_count})</span><b className="text-[#b45309]">{eur0(auditMonthData.split_surcharge)}</b></div>
                  <div className="flex justify-between text-xs pt-1 border-t border-[#f0f0ee]"><span className="text-[#9b9b93]">Couverture poids</span><span className="text-[#6b6b63]">{Math.round((auditMonthData.weight_coverage || 0) * 100)}% · {auditMonthData.orders} cmd</span></div>
                  <p className="text-[10px] text-[#c0bfba]">Figé le {new Date(auditMonthData.computed_at).toLocaleDateString('fr-FR')} · 1 $ = {Number(auditMonthData.usd_eur).toFixed(3)} €</p>
                </div>
              )}
            </div>

            {/* Évolution — total facturé par mois */}
            {chartData.length > 0 && (
              <div className="bg-white rounded-[16px] shadow-[0_2px_12px_rgba(0,0,0,0.06)] p-5">
                <div className="flex items-center gap-2 mb-5">
                  <TrendingUp size={14} className="text-[#aeb0c9]" />
                  <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#6b6b63]">Total facturé / mois (€)</p>
                </div>
                <div className="flex items-end gap-2 h-36">
                  {chartData.map((d) => {
                    const h = Math.max(4, Math.round(((d.normal_total || 0) / maxTotal) * 120))
                    const lbl = new Date(d.month + '-02').toLocaleDateString('fr-FR', { month: 'short' })
                    const active = d.month === month
                    return (
                      <button key={d.month} onClick={() => loadHistoricalMonth(d.month)} className="flex-1 flex flex-col items-center gap-1 group">
                        <p className={`text-[9px] font-semibold ${active ? 'text-[#1a1a2e]' : 'text-[#9b9b93]'}`}>{Math.round((d.normal_total || 0) * fxRate / 1000)}k€</p>
                        <div className={`w-full rounded-t-lg transition-colors ${active ? 'bg-[#1a1a2e]' : 'bg-[#aeb0c9]/60 group-hover:bg-[#aeb0c9]'}`} style={{ height: h }} />
                        <p className={`text-[9px] ${active ? 'text-[#1a1a2e] font-semibold' : 'text-[#9b9b93]'}`}>{lbl}</p>
                      </button>
                    )
                  })}
                </div>
                <p className="text-[10px] text-[#c0bfba] mt-3 text-center">Clique une barre pour ouvrir le mois</p>
              </div>
            )}

            </div>{/* fin colonne droite */}
            </div>
          </>
        )}

        {/* Monthly FW chart when no file loaded yet */}
        {rows.length === 0 && chartData.length > 0 && (
          <div className="bg-white rounded-[16px] shadow-[0_2px_12px_rgba(0,0,0,0.06)] p-5">
            <div className="flex items-center gap-2 mb-5">
              <TrendingUp size={14} className="text-[#aeb0c9]" />
              <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#6b6b63]">Total facturé / mois</p>
            </div>
            <div className="flex items-end gap-3 h-28">
              {chartData.map((d) => {
                const h   = Math.max(4, Math.round(((d.normal_total||0) / maxTotal) * 96))
                const lbl = new Date(d.month + '-02').toLocaleDateString('fr-FR', { month: 'short' })
                return (
                  <div key={d.month} className="flex-1 flex flex-col items-center gap-1">
                    <p className="text-[10px] font-semibold text-[#1a1a2e]">${Math.round((d.normal_total||0))}</p>
                    <div className="w-full rounded-t-lg bg-[#aeb0c9]/60" style={{ height: h }} />
                    <p className="text-[10px] text-[#9b9b93]">{lbl}</p>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        </>
        )}

      </div>

      {/* Drill-down : historique complet d'une commande (toutes lignes, tous mois) */}
      {drillKey && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/30 backdrop-blur-sm" onClick={() => setDrillKey(null)}>
          <div className="bg-white rounded-[20px] shadow-2xl w-full max-w-2xl max-h-[85vh] overflow-hidden flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="px-6 py-4 border-b border-[#f0f0ee] flex items-center gap-3">
              <span className="font-mono text-sm font-bold text-[#1a1a2e]">{drillKey}</span>
              {storeHandle && (
                <a href={`https://admin.shopify.com/store/${storeHandle}/orders?query=${encodeURIComponent(drillKey.replace('#', ''))}`} target="_blank" rel="noreferrer"
                  className="text-xs text-[#4338ca] hover:underline">Shopify ↗</a>
              )}
              <button onClick={() => setDrillKey(null)} className="ml-auto text-[#9b9b93] hover:text-[#1a1a2e] text-xl leading-none">×</button>
            </div>
            {!drillData ? (
              <div className="px-6 py-12 text-center text-sm text-[#9b9b93]"><Loader2 size={18} className="inline animate-spin" /> Chargement…</div>
            ) : (
              <div className="overflow-y-auto">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-[#faf9f8] text-[10px] uppercase tracking-wide text-[#9b9b93]">
                    <tr>
                      <th className="text-left px-6 py-2 font-semibold">Mois</th>
                      <th className="text-left px-3 py-2 font-semibold">Type</th>
                      <th className="text-left px-3 py-2 font-semibold">Ligne</th>
                      <th className="text-right px-3 py-2 font-semibold">Transport</th>
                      <th className="text-right px-3 py-2 font-semibold">Prépa</th>
                      <th className="text-right px-3 py-2 font-semibold">Taxes</th>
                      <th className="text-right px-6 py-2 font-semibold">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#f4f4f2]">
                    {drillData.lines.map((l, i) => (
                      <tr key={i} className={l.line_type === 'credit' ? 'bg-[#f0fdf4]' : l.line_type === 'resend' ? 'bg-[#fefce8]' : ''}>
                        <td className="px-6 py-2 text-xs text-[#6b6b63]">{l.invoice_month}</td>
                        <td className="px-3 py-2">
                          <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded ${l.line_type === 'credit' ? 'bg-[#dcfce7] text-[#15803d]' : l.line_type === 'resend' ? 'bg-[#fef9c3] text-[#a16207]' : 'bg-[#f1f5f9] text-[#475569]'}`}>
                            {l.line_type === 'credit' ? 'avoir' : l.line_type === 'resend' ? 'renvoi' : 'charge'}
                          </span>
                          {l.is_fw && <span className="ml-1 text-[9px] px-1 py-0.5 rounded bg-[#eef2ff] text-[#4338ca]">FR</span>}
                        </td>
                        <td className="px-3 py-2 text-[11px] text-[#9b9b93] font-mono truncate max-w-[140px]">{l.raw_order_name}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-xs">{l.shipping ? `$${l.shipping.toFixed(2)}` : '–'}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-xs">{l.service ? `$${l.service.toFixed(2)}` : '–'}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-xs">{l.duties ? `$${l.duties.toFixed(2)}` : '–'}</td>
                        <td className={`px-6 py-2 text-right tabular-nums text-xs font-semibold ${l.total < 0 ? 'text-[#15803d]' : 'text-[#1a1a2e]'}`}>
                          {(l.total * (drillData.fx || fxRate)).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                          <span className="block text-[10px] font-normal text-[#c0bfba]">${l.total.toFixed(2)}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-[#e8e4e0] bg-[#faf9f8]">
                      <td colSpan={6} className="px-6 py-3 text-xs font-semibold text-[#6b6b63]">Solde net de la commande</td>
                      <td className={`px-6 py-3 text-right tabular-nums text-sm font-bold ${drillData.net < 0 ? 'text-[#15803d]' : 'text-[#1a1a2e]'}`}>
                        {(drillData.net * (drillData.fx || fxRate)).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                        <span className="block text-[10px] font-normal text-[#9b9b93]">${drillData.net.toFixed(2)}</span>
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

    </div>
  )
}

// ─── Onglet Contestation (audit live poids/pays/coût juste) ───────────────────

interface ContestItem { order: string; zone: string; cc: string; type: 'shipping' | 'service'; items: number; kg: number; billed: number; fair: number; delta: number; hist: number | null; histN: number; histDelta: number | null }
interface Segment { zone: string; size: string; n: number; ship: number; serv: number; total: number; client: number; loss: number; weight: number }
interface ContestData {
  month: string
  usdEur: number
  counts: { orders: number; noMatch: number; noWeight: number; weightCoverage: number }
  regression: { n: number; intercept: number; slope: number; r2: number; perKgMedian: number; perKgMin: number; perKgMax: number }
  serviceCorr: { r2Weight: number | null }
  segments: Segment[]
  contest: { strong: ContestItem[]; ch: ContestItem[]; strongTotal: number; chTotal: number }
  margin: { zone: string; n: number; clientMed: number; costMed: number; absorbed: number }[]
  frFree: number
  frTot: number
  history?: {
    currentPerKg: number
    prevPerKg: { month: string; perKg: number }[]
    profiles: Record<string, { median: number; n: number }>
  }
}

const ZONE_LABEL: Record<string, string> = { FR: 'France', UE: 'UE hors FR', CH: 'Suisse', DOM: 'DOM-TOM', X: 'Autre' }

function ContestationView({ brand, rate, months, onPickMonth }: { brand: string; rate: number; months: string[]; onPickMonth: (m: string) => void }) {
  const [data, setData]       = useState<ContestData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError]     = useState('')
  const [loadedMonth, setLoadedMonth] = useState('')

  async function run(m: string) {
    if (!m) return
    setLoading(true); setError(''); setData(null)
    try {
      const res = await fetch(`/api/factures-logisticien/contestation?month=${m}&rate=${rate}&brand=${brand}`, { signal: AbortSignal.timeout(120000) })
      const d = await res.json()
      if (d.error) { setError(d.error); return }
      setData(d); setLoadedMonth(m)
    } catch {
      setError("L'audit n'a pas répondu (volume du mois trop lourd ou Shopify lent). Réessaie dans un instant.")
    } finally { setLoading(false) }
  }

  const fmt = (n: number) => `$${n.toFixed(2)}`
  // € pour l'affichage écran, au taux figé du mois audité (data.usdEur) ; le PDF reste en $ (devise de facturation Hao).
  const fxC = data?.usdEur ?? rate
  const eurC0 = (usd: number) => `${Math.round(usd * fxC).toLocaleString('fr-FR')} €`
  const sortedMonths = [...months].sort().reverse()

  // Export PDF : construit un rapport imprimable (→ « Enregistrer en PDF ») à envoyer au logisticien.
  function exportPdf() {
    if (!data) return
    const esc = (s: string) => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!))
    const rows = (items: ContestItem[]) => items.map(c => `
      <tr>
        <td>${esc(c.order)}</td>
        <td>${ZONE_LABEL[c.zone] ?? c.zone}</td>
        <td>${c.type}</td>
        <td style="text-align:right">${c.items}</td>
        <td style="text-align:right">${c.kg > 0 ? c.kg.toFixed(1) + ' kg' : '—'}</td>
        <td style="text-align:right">${fmt(c.billed)}</td>
        <td style="text-align:right">${fmt(c.fair)}</td>
        <td style="text-align:right">${c.hist != null ? fmt(c.hist) + (c.histDelta != null && c.histDelta >= 3 ? ` (↑+${c.histDelta.toFixed(0)})` : '') : '—'}</td>
        <td style="text-align:right;color:#c7293a;font-weight:700">+${c.delta.toFixed(2)}</td>
      </tr>`).join('')
    const head = `<tr style="background:#f3f3f1">
        <th>Commande</th><th>Zone</th><th>Type</th><th style="text-align:right">Art.</th><th style="text-align:right">Poids</th>
        <th style="text-align:right">Facturé</th><th style="text-align:right">Juste</th><th style="text-align:right">Habituel</th><th style="text-align:right">À récupérer</th>
      </tr>`
    const total = data.contest.strongTotal + data.contest.chTotal
    const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Contestation ${esc(data.month)}</title>
      <style>
        body{font-family:Arial,Helvetica,sans-serif;color:#1a1a2e;max-width:900px;margin:24px auto;padding:0 16px;font-size:12px}
        h1{font-size:18px;margin:0 0 4px} h2{font-size:14px;margin:20px 0 6px}
        table{width:100%;border-collapse:collapse;margin-bottom:8px} th,td{border:1px solid #e3e1dd;padding:4px 6px;font-size:11px}
        .muted{color:#6b6b63} .tot{font-weight:700;color:#c7293a}
        @media print{button{display:none}}
      </style></head><body>
      <button onclick="window.print()" style="padding:8px 16px;margin-bottom:12px;cursor:pointer">🖨️ Imprimer / Enregistrer en PDF</button>
      <h1>Contestation facture logistique — Mōom</h1>
      <p class="muted">Mois facturé : <b>${esc(data.month)}</b> · ${data.counts.orders} commandes auditées · taux 1 USD = ${data.usdEur} EUR</p>
      <h2>À régulariser (FR / UE / DOM — sans douane) — total ${fmt(data.contest.strongTotal)}</h2>
      <table>${head}${rows(data.contest.strong) || '<tr><td colspan="9" class="muted">Aucune</td></tr>'}</table>
      <h2>Suisse — à justifier (douane) — total ${fmt(data.contest.chTotal)}</h2>
      <table>${head}${rows(data.contest.ch) || '<tr><td colspan="9" class="muted">Aucune</td></tr>'}</table>
      <p class="tot">Total à récupérer : ${fmt(total)}</p>
      <p class="muted" style="margin-top:16px;font-size:10px">« Habituel » = prix médian facturé par le logisticien pour le même profil (zone × nombre d'articles) sur les 2 mois précédents. ↑ = augmentation par rapport à l'historique.</p>
      </body></html>`
    const w = window.open('', '_blank')
    if (w) { w.document.write(html); w.document.close() }
  }

  function Table({ title, items, total, muted }: { title: string; items: ContestItem[]; total: number; muted?: boolean }) {
    return (
      <div className={`rounded-[16px] border p-4 ${muted ? 'bg-[#faf9f7] border-[#e8e4e0]' : 'bg-white border-[#f3d6d9] shadow-[0_2px_12px_rgba(0,0,0,0.05)]'}`}>
        <div className="flex items-center justify-between mb-3">
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#6b6b63]">{title}</p>
          <p className={`text-sm font-bold text-right ${muted ? 'text-[#9b7d1f]' : 'text-[#c7293a]'}`}>{eurC0(total)}<span className="block text-[10px] font-normal text-[#c0bfba]">{fmt(total)}</span></p>
        </div>
        {items.length === 0 ? (
          <p className="text-xs text-[#9b9b93] py-2">Aucune commande dans cette catégorie ce mois-ci.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-[#9b9b93] text-left">
                  <th className="py-1.5 pr-2 font-medium">Commande</th>
                  <th className="py-1.5 px-2 font-medium">Zone</th>
                  <th className="py-1.5 px-2 font-medium">Type</th>
                  <th className="py-1.5 px-2 font-medium text-right">Art.</th>
                  <th className="py-1.5 px-2 font-medium text-right">Poids</th>
                  <th className="py-1.5 px-2 font-medium text-right">Facturé</th>
                  <th className="py-1.5 px-2 font-medium text-right">Juste</th>
                  <th className="py-1.5 px-2 font-medium text-right">Habituel*</th>
                  <th className="py-1.5 pl-2 font-medium text-right">Δ récup.</th>
                </tr>
              </thead>
              <tbody>
                {items.map((c, i) => (
                  <tr key={c.order + c.type + i} className="border-t border-[#f0ede9]">
                    <td className="py-1.5 pr-2 font-semibold text-[#1a1a2e]">{c.order}</td>
                    <td className="py-1.5 px-2 text-[#6b6b63]">{ZONE_LABEL[c.zone] ?? c.zone}</td>
                    <td className="py-1.5 px-2">
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${c.type === 'service' ? 'bg-[#fff3cd] text-[#b45309]' : 'bg-[#e8eefc] text-[#3457a8]'}`}>
                        {c.type === 'service' ? 'service' : 'shipping'}
                      </span>
                    </td>
                    <td className="py-1.5 px-2 text-right text-[#6b6b63]">{c.items}</td>
                    <td className="py-1.5 px-2 text-right text-[#6b6b63]">{c.kg > 0 ? `${c.kg.toFixed(1)}kg` : '—'}</td>
                    <td className="py-1.5 px-2 text-right font-medium text-[#1a1a2e]">{fmt(c.billed)}</td>
                    <td className="py-1.5 px-2 text-right text-[#9b9b93]">{fmt(c.fair)}</td>
                    <td className="py-1.5 px-2 text-right">
                      {c.hist != null ? (
                        <span title={`Médiane facturée pour ce profil (${ZONE_LABEL[c.zone] ?? c.zone}, ${c.items} art.) sur les 2 mois précédents · ${c.histN} cmd`}>
                          <span className="text-[#6b6b63]">{fmt(c.hist)}</span>
                          {c.histDelta != null && c.histDelta >= 3 && (
                            <span className="ml-1 text-[10px] font-bold text-[#c7293a]">↑+{c.histDelta.toFixed(0)}</span>
                          )}
                        </span>
                      ) : <span className="text-[#cfcfca]">—</span>}
                    </td>
                    <td className="py-1.5 pl-2 text-right font-bold text-[#c7293a]">+{c.delta.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-5">
      {/* Sélecteur de mois + lancement */}
      <div className="bg-white rounded-[16px] shadow-[0_2px_12px_rgba(0,0,0,0.06)] p-5">
        <div className="flex items-center gap-2 mb-3">
          <Scale size={14} className="text-[#aeb0c9]" />
          <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#6b6b63]">Audit contestation — poids & coût juste (live Shopify)</p>
        </div>
        <p className="text-xs text-[#6b6b63] mb-3">
          Recalcule le coût « juste » de chaque commande à partir du <strong>poids réel</strong>, du <strong>pays</strong> et du <strong>nombre d&apos;articles</strong> (Shopify),
          puis liste ce qui est <strong>sur-facturé</strong> par rapport aux commandes similaires. Choisis un mois :
        </p>
        <div className="flex items-center gap-2 flex-wrap">
          {sortedMonths.map(m => (
            <button
              key={m}
              onClick={() => { onPickMonth(m); run(m) }}
              disabled={loading}
              className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-colors ${
                loadedMonth === m ? 'bg-[#1a1a2e] text-white' : 'bg-white border border-[#e8e4e0] text-[#6b6b63] hover:border-[#aeb0c9]'
              }`}
            >
              {new Date(m + '-02').toLocaleDateString('fr-FR', { month: 'short', year: '2-digit' })}
            </button>
          ))}
        </div>
      </div>

      {loading && (
        <div className="flex items-center justify-center gap-3 py-16 text-[#6b6b63] text-sm">
          <Loader2 size={18} className="animate-spin" /> Enrichissement Shopify (poids, pays, articles)…
        </div>
      )}
      {error && (
        <div className="flex items-center gap-3 px-4 py-3 bg-red-50 border border-red-100 rounded-xl text-sm text-red-700">
          <AlertTriangle size={15} className="shrink-0" /> <span className="flex-1">{error}</span>
          {loadedMonth || sortedMonths[0] ? (
            <button onClick={() => run(loadedMonth || sortedMonths[0])} className="shrink-0 px-3 py-1.5 rounded-lg bg-white border border-red-200 text-red-700 font-medium hover:bg-red-100">Réessayer</button>
          ) : null}
        </div>
      )}

      {data && !loading && (
        <>
          {/* Barre : export PDF + tendance $/kg vs mois précédents */}
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="text-xs text-[#6b6b63] max-w-[70%]">
              {data.history && data.history.prevPerKg.length > 0 ? (() => {
                const prev = data.history.prevPerKg[0]?.perKg ?? 0
                const up = prev > 0 && data.history.currentPerKg > prev * 1.1
                return (
                  <span>
                    Tarif médian <b className="text-[#1a1a2e]">${data.history.currentPerKg.toFixed(2)}/kg</b> ce mois-ci
                    {' · '}précédents : {data.history.prevPerKg.map(p => `$${p.perKg.toFixed(2)} (${p.month})`).join(', ')}.
                    {up
                      ? <span className="ml-1 font-bold text-[#c7293a]">↑ hausse générale du tarif au kg.</span>
                      : <span className="ml-1 text-[#2f9e44]">Tarif au kg stable → les surcoûts ci-dessous sont des commandes facturées <b>bien au-dessus</b> du tarif normal (voir colonne « Habituel »).</span>}
                  </span>
                )
              })() : <span>Comparaison historique indisponible (pas de facture les mois précédents).</span>}
            </div>
            <button
              onClick={exportPdf}
              className="flex items-center gap-1.5 px-3 py-2 rounded-[10px] bg-[#1a1a2e] text-white text-xs font-medium hover:bg-[#2a2a4e]"
            >
              📄 Export PDF (à envoyer au logisticien)
            </button>
          </div>

          {/* Verdict argument logisticien */}
          <div className="grid grid-cols-2 gap-4">
            <div className="bg-white rounded-[16px] shadow-[0_2px_12px_rgba(0,0,0,0.06)] p-5">
              <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#6b6b63] mb-2">« Shipping calculé au poids »</p>
              <p className="text-2xl font-bold text-[#1a1a2e]">R² = {data.regression.r2.toFixed(2)}</p>
              <p className="text-xs text-[#6b6b63] mt-1">
                shipping ≈ {fmt(data.regression.intercept)} + {fmt(data.regression.slope)}/kg · $/kg de {data.regression.perKgMin.toFixed(1)} à {data.regression.perKgMax.toFixed(1)}
              </p>
              <p className={`text-xs font-semibold mt-2 ${data.regression.r2 < 0.5 ? 'text-[#c7293a]' : 'text-[#2f9e44]'}`}>
                {data.regression.r2 < 0.5 ? `Le poids n'explique que ${Math.round(data.regression.r2 * 100)}% — pas un vrai barème au poids` : 'Corrélation forte au poids'}
              </p>
            </div>
            <div className="bg-white rounded-[16px] shadow-[0_2px_12px_rgba(0,0,0,0.06)] p-5">
              <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#6b6b63] mb-2">« Service fee tiré par le carton »</p>
              <p className="text-2xl font-bold text-[#1a1a2e]">R² = {data.serviceCorr.r2Weight != null ? data.serviceCorr.r2Weight.toFixed(2) : '—'}</p>
              <p className="text-xs text-[#6b6b63] mt-1">corrélation service fee ↔ poids du colis</p>
              <p className={`text-xs font-semibold mt-2 ${(data.serviceCorr.r2Weight ?? 0) < 0.3 ? 'text-[#c7293a]' : 'text-[#2f9e44]'}`}>
                {(data.serviceCorr.r2Weight ?? 0) < 0.3 ? 'Quasi aucun lien — argument carton non prouvé' : 'Lien mesurable'}
              </p>
            </div>
          </div>

          {/* Tables de contestation */}
          <Table title="À contester sans réserve (FR / UE / DOM — sans douane)" items={data.contest.strong} total={data.contest.strongTotal} />
          <Table title="Suisse — à faire justifier (douane légitime)" items={data.contest.ch} total={data.contest.chTotal} muted />

          {/* Coût réel par segment */}
          <div className="bg-white rounded-[16px] shadow-[0_2px_12px_rgba(0,0,0,0.06)] p-5">
            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#6b6b63] mb-3">Coût réel par destination × taille (médianes facturées)</p>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-[#9b9b93] text-left">
                    <th className="py-1.5 pr-2 font-medium">Destination</th>
                    <th className="py-1.5 px-2 font-medium">Taille</th>
                    <th className="py-1.5 px-2 font-medium text-right">n</th>
                    <th className="py-1.5 px-2 font-medium text-right">Shipping</th>
                    <th className="py-1.5 px-2 font-medium text-right">Service</th>
                    <th className="py-1.5 px-2 font-medium text-right">Coût total</th>
                    <th className="py-1.5 px-2 font-medium text-right">Port client</th>
                    <th className="py-1.5 pl-2 font-medium text-right">Absorbé Mōom</th>
                  </tr>
                </thead>
                <tbody>
                  {data.segments.map((s, i) => (
                    <tr key={i} className="border-t border-[#f0ede9]">
                      <td className="py-1.5 pr-2 text-[#1a1a2e]">{ZONE_LABEL[s.zone] ?? s.zone}</td>
                      <td className="py-1.5 px-2 text-[#6b6b63]">{s.size}</td>
                      <td className="py-1.5 px-2 text-right text-[#9b9b93]">{s.n}</td>
                      <td className="py-1.5 px-2 text-right text-[#6b6b63]">{fmt(s.ship)}</td>
                      <td className="py-1.5 px-2 text-right text-[#6b6b63]">{fmt(s.serv)}</td>
                      <td className="py-1.5 px-2 text-right font-semibold text-[#1a1a2e]">{fmt(s.total)}</td>
                      <td className="py-1.5 px-2 text-right text-[#6b6b63]">{fmt(s.client)}</td>
                      <td className={`py-1.5 pl-2 text-right font-semibold ${s.loss > 0 ? 'text-[#c7293a]' : 'text-[#2f9e44]'}`}>{fmt(s.loss)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-[11px] text-[#6b6b63] mt-3 flex items-start gap-1.5">
              <TrendingUp size={12} className="mt-0.5 shrink-0 text-[#aeb0c9]" />
              France : {data.frFree}/{data.frTot} commandes ({data.frTot ? Math.round(100 * data.frFree / data.frTot) : 0}%) en <strong>&nbsp;port offert</strong>&nbsp; alors qu&apos;elles coûtent 13–32 $ — trou de marge à corriger côté prix client (distinct de la sur-facturation).
            </p>
          </div>

          {/* Limites de données */}
          <div className="bg-[#fff8ed] border border-[#f5e6c8] rounded-[16px] p-4">
            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#9b7d1f] mb-2 flex items-center gap-1.5">
              <AlertTriangle size={13} /> Données manquantes à réclamer à Forrest
            </p>
            <ul className="text-xs text-[#6b6b63] space-y-1 list-disc pl-4">
              <li>Poids <strong>pesé</strong> réel par commande (ici : poids <em>produit</em> Shopify, dispo sur {Math.round(data.counts.weightCoverage * 100)}% des commandes).</li>
              <li><strong>Dimensions + poids volumétrique + coût carton</strong> — sans ça l&apos;argument « service = carton » est invérifiable.</li>
              <li>Grille tarifaire poids→prix par zone · décomposition du service fee · détail douane Suisse.</li>
              <li>Taux de change appliqué (ici supposé 1&nbsp;$&nbsp;=&nbsp;{data.usdEur.toFixed(3)}&nbsp;€, non confirmé par commande).</li>
            </ul>
          </div>

          <p className="text-[10px] text-[#c0bfba]">
            {data.counts.orders} commandes analysées · {data.counts.noMatch} sans correspondance Shopify · mois {loadedMonth}
          </p>
        </>
      )}

      {!data && !loading && !error && (
        <div className="text-center py-16 text-[#9b9b93] text-sm">Choisis un mois ci-dessus pour lancer l&apos;audit.</div>
      )}
    </div>
  )
}
