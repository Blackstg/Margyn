'use client'

import { useEffect, useRef, useState } from 'react'
import type mapboxgl from 'mapbox-gl'
import { geocodeParts } from '@/lib/delivery/geocode'

type Zone = 'nord-est' | 'nord-ouest' | 'sud-est' | 'sud-ouest'

const ZONE_FILL: Record<Zone, string> = {
  'nord-est':   '#1d4ed8',
  'nord-ouest': '#15803d',
  'sud-est':    '#c2680a',
  'sud-ouest':  '#7c3aed',
}

export interface MapOrder {
  order_name: string
  customer_name: string
  address1: string
  address2?: string | null
  city: string
  zip: string
  lat?: number | null
  lng?: number | null
  zone: Zone
  panel_count: number
  order_date?: string | null
  laposte?: boolean   // 0 panneau → expédiée par La Poste, PAS en tournée
}

interface Props {
  orders: MapOrder[]
  selectedOrders: Set<string>
  onToggle: (orderName: string) => void
  height?: number
}

// Commandes La Poste : carré jaune « 📦 », bien distinct des ronds de zone, pour ne
// pas les confondre avec une commande à mettre en tournée.
const LAPOSTE_FILL = '#facc15'
function styleMarker(el: HTMLElement, zone: Zone, selected: boolean, laposte: boolean) {
  const size = laposte ? (selected ? 28 : 22) : (selected ? 26 : 18)
  el.style.width  = `${size}px`
  el.style.height = `${size}px`
  el.style.borderRadius = laposte ? '6px' : '50%'
  el.style.background = laposte ? LAPOSTE_FILL : ZONE_FILL[zone]
  el.style.border = laposte
    ? (selected ? '3px solid #1a1a2e' : '2px solid #1a1a2e')
    : (selected ? '3px solid white' : '2px solid rgba(255,255,255,0.7)')
}

function makeOrderMarker(zone: Zone, selected: boolean, laposte = false): HTMLElement {
  const el = document.createElement('div')
  if (laposte) {
    el.textContent = '📦'
    el.title = 'La Poste — ne pas mettre en tournée'
    el.style.cssText = `display:flex;align-items:center;justify-content:center;font-size:12px;line-height:1;box-shadow:0 2px 6px rgba(0,0,0,0.3);cursor:pointer;transition:all 0.15s;`
    styleMarker(el, zone, selected, true)
    return el
  }
  const color = ZONE_FILL[zone]
  el.style.cssText = `
    width:${selected ? 26 : 18}px;
    height:${selected ? 26 : 18}px;
    border-radius:50%;
    background:${color};
    border:${selected ? '3px solid white' : '2px solid rgba(255,255,255,0.7)'};
    box-shadow:0 2px 6px rgba(0,0,0,0.3);
    cursor:pointer;
    transition:all 0.15s;
  `
  return el
}

// France center
const FRANCE_CENTER: [number, number] = [2.3522, 46.8]

export default function OrdersMap({ orders, selectedOrders, onToggle, height = 420 }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef       = useRef<mapboxgl.Map | null>(null)
  const markersRef   = useRef<Map<string, { marker: mapboxgl.Marker; el: HTMLElement; zone: Zone; laposte: boolean }>>(new Map())
  const coordsCache  = useRef<Map<string, [number, number]>>(new Map())
  const [geocoding, setGeocoding] = useState(true)

  const token = process.env.NEXT_PUBLIC_MAPBOX_TOKEN ?? ''

  // Init map once
  useEffect(() => {
    if (!containerRef.current || !token) return
    let cancelled = false

    async function init() {
      const mgl = (await import('mapbox-gl')).default

      mgl.accessToken = token
      const map = new mgl.Map({
        container: containerRef.current!,
        style: 'mapbox://styles/mapbox/streets-v12',
        center: FRANCE_CENTER,
        zoom: 5,
        attributionControl: false,
      })
      mapRef.current = map

      map.on('load', async () => {
        if (cancelled) return

        // Resolve coordinates. Prefer Shopify's geocoded lat/lng (accurate) and only
        // fall back to Mapbox geocoding of the free-text address when they're missing
        // — re-geocoding plain text mismatches rural/generic street names (e.g. #10159
        // "ancienne route nationale" resolved to dept 21 instead of 62).
        await Promise.all(
          orders.map(async (o) => {
            if (coordsCache.current.has(o.order_name)) return
            if (typeof o.lng === 'number' && typeof o.lat === 'number') {
              coordsCache.current.set(o.order_name, [o.lng, o.lat])
              return
            }
            const coord = await geocodeParts(o, token)
            if (coord) coordsCache.current.set(o.order_name, coord)
          })
        )
        if (cancelled) return
        setGeocoding(false)

        // Add markers
        const bounds = new mgl.LngLatBounds()
        let hasCoords = false

        for (const order of orders) {
          const coord = coordsCache.current.get(order.order_name)
          if (!coord) continue
          hasCoords = true
          bounds.extend(coord)

          const isSelected = selectedOrders.has(order.order_name)
          const el = makeOrderMarker(order.zone, isSelected, !!order.laposte)

          // Date de commande + ancienneté : plus une commande est ancienne, plus
          // elle est urgente à livrer (client qui attend). Orange > 7 j, rouge > 14 j.
          const dateHtml = (() => {
            if (!order.order_date) return ''
            const d = new Date(order.order_date)
            if (isNaN(d.getTime())) return ''
            const days = Math.floor((Date.now() - d.getTime()) / 86400000)
            const dateStr = d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' })
            const ageStr = days <= 0 ? "aujourd'hui" : days === 1 ? 'hier' : `il y a ${days} jours`
            const color = days > 14 ? '#c0392b' : days > 7 ? '#c2680a' : '#888'
            const urgent = days > 14 ? ' ⚠️ urgent' : ''
            return `<br><span style="color:${color};font-size:11px">📅 Commandé le ${dateStr} · ${ageStr}${urgent}</span>`
          })()

          const marker = new mgl.Marker({ element: el })
            .setLngLat(coord)
            .setPopup(
              new mgl.Popup({ offset: 12, closeButton: false }).setHTML(
                `<div style="font-size:13px;line-height:1.5">
                  <strong>${order.customer_name}</strong><br>
                  <span style="font-family:ui-monospace,monospace;color:#888;font-size:11px">${order.order_name}</span><br>
                  <span style="color:#555">${order.zip ? order.zip + ' ' : ''}${order.city}</span><br>
                  ${order.laposte ? '<span style="display:inline-block;margin:2px 0;padding:1px 6px;border-radius:6px;background:#fef3c7;color:#92400e;font-weight:700;font-size:12px">📦 La Poste · pas en tournée</span><br>' : ''}<span style="color:#1a7f4b;font-weight:600">${order.panel_count} panneau${order.panel_count !== 1 ? 'x' : ''}</span>${dateHtml}
                </div>`
              )
            )
            .addTo(map)

          el.addEventListener('click', (e) => {
            e.stopPropagation()
            onToggle(order.order_name)
          })
          el.addEventListener('mouseenter', () => marker.getPopup()?.addTo(map))
          el.addEventListener('mouseleave', () => marker.getPopup()?.remove())

          markersRef.current.set(order.order_name, { marker, el, zone: order.zone, laposte: !!order.laposte })
        }

        if (hasCoords) {
          map.fitBounds(bounds, { padding: 50, maxZoom: 10, duration: 800 })
        }
      })
    }

    init().catch(console.error)
    return () => {
      cancelled = true
      markersRef.current.forEach(({ marker }) => marker.remove())
      markersRef.current.clear()
      mapRef.current?.remove()
      mapRef.current = null
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orders.map(o => o.order_name).join(',')])  // re-init if order list changes

  // Update marker styles when selection changes (no map re-init)
  useEffect(() => {
    markersRef.current.forEach(({ el, zone, laposte }, orderName) => {
      styleMarker(el, zone, selectedOrders.has(orderName), laposte)
    })
  }, [selectedOrders])

  return (
    <div className="relative rounded-[14px] overflow-hidden" style={{ height }}>
      <div ref={containerRef} className="absolute inset-0" />
      {orders.some(o => o.laposte) && (
        <div className="absolute left-2 bottom-2 z-10 flex items-center gap-3 rounded-[10px] bg-white/95 px-2.5 py-1.5 text-[11px] text-[#1a1a2e] shadow">
          <span className="flex items-center gap-1.5"><span className="inline-block h-3 w-3 rounded-full bg-[#1d4ed8]" /><span className="-ml-2.5 inline-block h-3 w-3 rounded-full bg-[#15803d]" />Tournée (couleur = zone)</span>
          <span className="flex items-center gap-1.5"><span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-[3px] border border-[#1a1a2e] bg-[#facc15] text-[8px]">📦</span>La Poste · pas en tournée</span>
        </div>
      )}
      {geocoding && (
        <div className="absolute inset-0 flex items-center justify-center bg-white/60 pointer-events-none">
          <span className="text-sm text-[#6b6b63]">Localisation des commandes…</span>
        </div>
      )}
    </div>
  )
}
