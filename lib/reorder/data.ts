// Chargement côté serveur des données Réappro (variantes, ventes sur un an, relevés
// de stock, commandes, lignes ignorées, réglages) et écritures associées.
import { mergeSettings, addDays, arrivalFor, fabEnd, type ReorderSettings } from './plan'
import type { ReorderInputs, ReorderOrder } from './compute'
import { parisDay } from './snapshots'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

// PostgREST plafonne à 1000 lignes : on pagine.
async function all<T>(q: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = []
  for (let p = 0; ; p++) {
    const { data, error } = await q(p * 1000, p * 1000 + 999)
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
    if ((data ?? []).length < 1000) return out
  }
}

export async function loadSettings(db: Db, brand: string): Promise<ReorderSettings> {
  const { data } = await db.from('reorder_settings').select('settings').eq('brand', brand).maybeSingle()
  return mergeSettings(data?.settings)
}

export async function saveSettings(db: Db, brand: string, patch: Partial<ReorderSettings>): Promise<ReorderSettings> {
  const next = { ...(await loadSettings(db, brand)), ...patch }
  const { error } = await db.from('reorder_settings').upsert({ brand, settings: next, updated_at: new Date().toISOString() }, { onConflict: 'brand' })
  if (error) throw new Error(error.message)
  return next
}

type OrderRow = {
  id: string; ordered_on: string; prod_done_on: string; arrival_on: string; status: ReorderOrder['status']; source: ReorderOrder['source']
  total_cost: number; received_on: string | null; note: string | null
  supplier: string | null; invoice_number: string | null; currency: string | null; invoice_total: number | null; deposit_paid: number | null; balance_due: number | null
  purchase_order_lines: { id: string; shopify_variant_id: string; product_title: string; variant_title: string | null; sku: string | null; qty: number; unit_cost: number; received_qty: number }[]
}

export async function loadOrders(db: Db, brand: string, today: string): Promise<ReorderOrder[]> {
  const { data, error } = await db.from('purchase_orders')
    .select('id, ordered_on, prod_done_on, arrival_on, status, source, total_cost, received_on, note, supplier, invoice_number, currency, invoice_total, deposit_paid, balance_due, purchase_order_lines(id, shopify_variant_id, product_title, variant_title, sku, qty, unit_cost, received_qty)')
    .eq('brand', brand)
    .or(`status.eq.open,ordered_on.gte.${addDays(today, -180)}`)
    .order('ordered_on', { ascending: false })
  if (error) throw new Error(error.message)
  return ((data ?? []) as OrderRow[]).map((o) => ({
    id: o.id, orderedOn: o.ordered_on, prodDoneOn: o.prod_done_on, arrivalOn: o.arrival_on, status: o.status, source: o.source,
    totalCost: Number(o.total_cost), receivedOn: o.received_on, note: o.note, supplier: o.supplier,
    invoice: o.invoice_total != null ? {
      supplier: o.supplier, number: o.invoice_number, currency: o.currency ?? 'USD',
      total: Number(o.invoice_total), deposit: Number(o.deposit_paid ?? 0), balance: Number(o.balance_due ?? 0),
    } : null,
    lines: o.purchase_order_lines.map((l) => ({
      id: l.id, variantId: l.shopify_variant_id, title: l.product_title, variantTitle: l.variant_title, sku: l.sku,
      qty: l.qty, unitCost: Number(l.unit_cost), receivedQty: l.received_qty,
    })),
  }))
}

export async function loadReorderInputs(db: Db, brand: string): Promise<ReorderInputs> {
  const today = parisDay()
  const settings = await loadSettings(db, brand)
  const salesFrom = addDays(today, -Math.max(settings.maxLookbackDays, 365))

  const [variantRows, exclRows, salesRows, snapRows, orders, snoozeRows, manualRows] = await Promise.all([
    all<{ shopify_variant_id: string; shopify_product_id: string; product_title: string; variant_title: string | null; sku: string | null; stock_quantity: number; image_url: string | null; sell_price: number | null; cost_price: number | null; product_status: string | null; shopify_created_at: string | null }>((a, b) =>
      db.from('product_variants').select('shopify_variant_id, shopify_product_id, product_title, variant_title, sku, stock_quantity, image_url, sell_price, cost_price, product_status, shopify_created_at').eq('brand', brand).order('shopify_variant_id').range(a, b)),
    all<{ product_title: string }>((a, b) => db.from('product_exclusions').select('product_title').eq('brand', brand).range(a, b)),
    all<{ variant_id: string; date: string; quantity: number }>((a, b) =>
      db.from('product_sales').select('variant_id, date, quantity').eq('brand', brand).gte('date', salesFrom).not('variant_id', 'is', null).neq('variant_id', '').order('date').order('order_id').range(a, b)),
    all<{ shopify_variant_id: string; day: string; stock: number }>((a, b) =>
      db.from('stock_snapshots').select('shopify_variant_id, day, stock').eq('brand', brand).gte('day', addDays(today, -180)).order('day').order('shopify_variant_id').order('location_id').range(a, b)),
    loadOrders(db, brand, today),
    all<{ shopify_variant_id: string; until: string }>((a, b) => db.from('reorder_snoozes').select('shopify_variant_id, until').eq('brand', brand).range(a, b)),
    all<{ shopify_variant_id: string; qty: number }>((a, b) => db.from('reorder_production').select('shopify_variant_id, qty').eq('brand', brand).range(a, b)),
  ])

  const sales: ReorderInputs['sales'] = {}
  const firstSale: ReorderInputs['firstSale'] = {}
  for (const r of salesRows) {
    const m = (sales[r.variant_id] ??= {})
    m[r.date] = (m[r.date] ?? 0) + (r.quantity ?? 0)
    if (!firstSale[r.variant_id] || r.date < firstSale[r.variant_id]) firstSale[r.variant_id] = r.date
  }
  const snapshots: ReorderInputs['snapshots'] = {}
  let earliestSnapshot: string | null = null
  for (const r of snapRows) {
    const m = (snapshots[r.shopify_variant_id] ??= {})
    m[r.day] = (m[r.day] ?? 0) + r.stock           // somme des entrepôts
    if (!earliestSnapshot || r.day < earliestSnapshot) earliestSnapshot = r.day
  }

  const excluded = new Set(exclRows.map((r) => r.product_title))
  const ordered = new Set(orders.filter((o) => o.status === 'open').flatMap((o) => o.lines.map((l) => l.variantId)))
  // Nouveauté : jamais vendue, sans stock ni commande, et créée dans Shopify il y a
  // moins de NEW_DAYS jours, brouillon ou non (un vieux brouillon oublié n'en est pas une).
  const NEW_DAYS = 180
  const newSince = addDays(today, -NEW_DAYS)
  const isNew = (v: (typeof variantRows)[number]) =>
    !sales[v.shopify_variant_id] && (v.stock_quantity ?? 0) <= 0 && !ordered.has(v.shopify_variant_id)
    && !!v.shopify_created_at && v.shopify_created_at.slice(0, 10) >= newSince
  const variants = variantRows
    .filter((v) => !excluded.has(v.product_title) && !v.product_title.includes(' + '))
    // sans vente sur un an, sans stock et sans commande : rien à piloter (sauf nouveauté)
    .filter((v) => sales[v.shopify_variant_id] || v.stock_quantity !== 0 || ordered.has(v.shopify_variant_id) || isNew(v))
    .map((v) => ({
      id: v.shopify_variant_id, productId: v.shopify_product_id, title: v.product_title, variantTitle: v.variant_title,
      sku: v.sku, image: v.image_url, stock: v.stock_quantity ?? 0, price: Number(v.sell_price ?? 0), cost: Number(v.cost_price ?? 0),
      isNew: isNew(v), draft: v.product_status === 'draft',
    }))

  return {
    today, variants, sales, firstSale, snapshots, earliestSnapshot, orders,
    snoozes: Object.fromEntries(snoozeRows.filter((r) => r.until > today).map((r) => [r.shopify_variant_id, r.until])),
    manual: Object.fromEntries(manualRows.filter((r) => r.qty > 0).map((r) => [r.shopify_variant_id, r.qty])),
    settings,
  }
}

// ─── Commandes ────────────────────────────────────────────────────────────────

export type NewOrder = {
  orderedOn: string
  source: ReorderOrder['source']
  note?: string | null
  // unitCost (€) remplace le coût d'achat Shopify ; unitPrice garde le prix de la facture dans sa devise
  lines: { variantId: string; qty: number; receivedQty?: number; unitCost?: number; unitPrice?: number }[]
  invoice?: { supplier: string; number: string; currency: string; total: number; deposit: number; balance: number } | null
  supplier?: string | null   // fournisseur d'une commande validée dans Steero (sans facture)
}

export async function createOrder(db: Db, brand: string, o: NewOrder): Promise<string> {
  const settings = await loadSettings(db, brand)
  const ids = o.lines.map((l) => l.variantId)
  const { data: vs } = await db.from('product_variants').select('shopify_variant_id, product_title, variant_title, sku, cost_price').eq('brand', brand).in('shopify_variant_id', ids)
  const byId = new Map(((vs ?? []) as { shopify_variant_id: string; product_title: string; variant_title: string | null; sku: string | null; cost_price: number | null }[]).map((v) => [v.shopify_variant_id, v]))
  const lines = o.lines.filter((l) => l.qty > 0 && byId.has(l.variantId)).map((l) => {
    const v = byId.get(l.variantId)!
    return {
      shopify_variant_id: l.variantId, product_title: v.product_title, variant_title: v.variant_title, sku: v.sku, qty: Math.floor(l.qty),
      unit_cost: Math.round((l.unitCost ?? Number(v.cost_price ?? 0)) * 10000) / 10000, unit_price: l.unitPrice ?? null,
      received_qty: Math.min(Math.floor(l.qty), Math.max(0, Math.floor(l.receivedQty ?? 0))),
    }
  })
  if (!lines.length) throw new Error('Aucune ligne valide')
  const total = lines.reduce((a, l) => a + l.qty * l.unit_cost, 0)
  const fullyReceived = lines.every((l) => l.received_qty >= l.qty)
  const { data: po, error } = await db.from('purchase_orders').insert({
    brand, ordered_on: o.orderedOn, source: o.source, note: o.note ?? null,
    prod_done_on: fabEnd(o.orderedOn, settings),             // fermetures d'usine comprises
    arrival_on: arrivalFor(o.orderedOn, settings),
    ...(o.supplier && !o.invoice ? { supplier: o.supplier } : {}),
    ...(o.invoice ? {
      supplier: o.invoice.supplier, invoice_number: o.invoice.number, currency: o.invoice.currency,
      invoice_total: o.invoice.total, deposit_paid: o.invoice.deposit, balance_due: o.invoice.balance,
    } : {}),
    total_cost: Math.round(total * 100) / 100,
    status: fullyReceived ? 'received' : 'open', received_on: fullyReceived ? parisDay() : null,
  }).select('id').single()
  if (error) throw new Error(error.code === '23505' ? `Facture ${o.invoice?.number} déjà importée` : error.message)
  const { error: lerr } = await db.from('purchase_order_lines').insert(lines.map((l) => ({ ...l, order_id: po.id })))
  if (lerr) { await db.from('purchase_orders').delete().eq('id', po.id); throw new Error(lerr.message) }
  return po.id
}

// Ajoute des unités reçues à une ligne ; la commande se clôt quand tout est reçu.
export async function receive(db: Db, brand: string, orderId: string, items: { variantId: string; qty: number }[], close = false) {
  const { data: po } = await db.from('purchase_orders').select('id').eq('brand', brand).eq('id', orderId).maybeSingle()
  if (!po) throw new Error('Commande introuvable')
  const { data: lines } = await db.from('purchase_order_lines').select('id, shopify_variant_id, qty, received_qty').eq('order_id', orderId)
  const rows = (lines ?? []) as { id: string; shopify_variant_id: string; qty: number; received_qty: number }[]
  for (const it of items) {
    const l = rows.find((r) => r.shopify_variant_id === it.variantId)
    if (!l || it.qty <= 0) continue
    l.received_qty = Math.min(l.qty, l.received_qty + Math.floor(it.qty))
    await db.from('purchase_order_lines').update({ received_qty: l.received_qty }).eq('id', l.id)
  }
  const done = close || rows.every((r) => r.received_qty >= r.qty)
  if (done) await db.from('purchase_orders').update({ status: 'received', received_on: parisDay(), updated_at: new Date().toISOString() }).eq('id', orderId)
  return { closed: done }
}

// Modifie les lignes d'une commande en cours : `lines` = liste voulue (variante → quantité).
// Une ligne absente ou à 0 est retirée ; jamais sous la quantité déjà reçue. Total recalculé.
export async function updateOrderLines(db: Db, brand: string, orderId: string, wanted: { variantId: string; qty: number }[]) {
  const { data: po } = await db.from('purchase_orders').select('id, status, invoice_total').eq('brand', brand).eq('id', orderId).maybeSingle()
  if (!po) throw new Error('Commande introuvable')
  if (po.status !== 'open') throw new Error('Seule une commande en cours se modifie')
  const want = new Map<string, number>()
  for (const w of wanted) if (typeof w?.variantId === 'string') want.set(w.variantId, Math.max(0, Math.floor(Number(w.qty) || 0)))
  const { data: cur } = await db.from('purchase_order_lines').select('id, shopify_variant_id, product_title, variant_title, qty, unit_cost, received_qty').eq('order_id', orderId)
  const rows = (cur ?? []) as { id: string; shopify_variant_id: string; product_title: string; variant_title: string | null; qty: number; unit_cost: number; received_qty: number }[]

  for (const r of rows) {
    const q = want.get(r.shopify_variant_id) ?? 0
    if (q < r.received_qty) throw new Error(`${r.product_title} ${r.variant_title ?? ''} : déjà ${r.received_qty} reçues, impossible de descendre à ${q}`)
  }
  const added = Array.from(want).filter(([id, q]) => q > 0 && !rows.some((r) => r.shopify_variant_id === id))
  if (!rows.some((r) => (want.get(r.shopify_variant_id) ?? 0) > 0) && !added.length) throw new Error('La commande ne peut pas être vide : annule-la plutôt')

  for (const r of rows) {
    const q = want.get(r.shopify_variant_id) ?? 0
    if (q === r.qty) continue
    const { error } = q === 0
      ? await db.from('purchase_order_lines').delete().eq('id', r.id)
      : await db.from('purchase_order_lines').update({ qty: q }).eq('id', r.id)
    if (error) throw new Error(error.message)
  }
  if (added.length) {
    const { data: vs } = await db.from('product_variants').select('shopify_variant_id, product_title, variant_title, sku, cost_price').eq('brand', brand).in('shopify_variant_id', added.map(([id]) => id))
    const byId = new Map(((vs ?? []) as { shopify_variant_id: string; product_title: string; variant_title: string | null; sku: string | null; cost_price: number | null }[]).map((v) => [v.shopify_variant_id, v]))
    const ins = added.filter(([id]) => byId.has(id)).map(([id, q]) => {
      const v = byId.get(id)!
      return { order_id: orderId, shopify_variant_id: id, product_title: v.product_title, variant_title: v.variant_title, sku: v.sku, qty: q, unit_cost: Number(v.cost_price ?? 0), received_qty: 0 }
    })
    if (ins.length) {
      const { error } = await db.from('purchase_order_lines').insert(ins)
      if (error) throw new Error(error.message)
    }
  }
  const { data: after } = await db.from('purchase_order_lines').select('qty, unit_cost').eq('order_id', orderId)
  const total = ((after ?? []) as { qty: number; unit_cost: number }[]).reduce((a, l) => a + l.qty * Number(l.unit_cost), 0)
  await db.from('purchase_orders').update({ total_cost: Math.round(total * 100) / 100, updated_at: new Date().toISOString() }).eq('id', orderId)
}
