import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { CircleMarker, GeoJSON, MapContainer, Pane, Polygon, TileLayer, Tooltip, useMap } from 'react-leaflet'
import type { Feature, FeatureCollection, Geometry } from 'geojson'
import { geoJSON, type Layer, type PathOptions } from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { CloudRain, Loader2, MapPin, Snowflake, X } from 'lucide-react'
import { useAuth } from '../lib/auth'
import { riskMapColor, riskShortLabel, riskSymbol, RISK_SCALE, type RiskLevel } from '../lib/riskScale'
import { accountsApi, type Parcel } from '../services/accountsApi'
import { intelligenceApi, type RegionalForecast, type RegionalLocation } from '../services/intelligenceApi'
import { MapDistrictSearch } from '../components/MapDistrictSearch'
import type { SearchableDistrict } from '../lib/districtSearch'

type Hazard = 'helada' | 'lluvia'

/**
 * Leaflet calcula el encuadre con el tamaño del contenedor al montarse; en un contenedor flexible
 * ese tamaño llega después. Se reajusta y se encuadra Ayacucho cuando el contenedor cambia de tamaño.
 */
/** Mapa base claro u oscuro según el tema de la aplicación (como Google Maps). */
function useAppTheme() {
  const read = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
  const [theme, setTheme] = useState<'dark' | 'light'>(read)
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(read()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])
  return theme
}

function FitToRegion({ bounds }: { bounds: [[number, number], [number, number]] }) {
  const map = useMap()
  useEffect(() => {
    const container = map.getContainer()
    let fitted = false
    const fit = () => {
      map.invalidateSize()
      if (!fitted && container.clientHeight > 0) {
        map.fitBounds(bounds, { padding: [8, 8] })
        fitted = true
      }
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(container)
    return () => observer.disconnect()
  }, [map, bounds])
  return null
}

/** Acerca el mapa al distrito pedido desde el buscador (o la URL), con animación salvo movimiento reducido. */
function FocusDistrict({ request, feature, point }: {
  request: number
  feature?: Feature
  point?: [number, number]
}) {
  const map = useMap()
  const handled = useRef(0)
  useEffect(() => {
    // Si se pidió antes de cargar los límites (p. ej. desde la URL), se atiende cuando llegan.
    if (!request || handled.current === request || (!feature && !point)) return
    handled.current = request
    const animate = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    // En pantallas anchas se deja libre la zona del buscador (izquierda) y del panel del distrito (derecha).
    const wide = map.getContainer().clientWidth >= 900
    const pad = wide ? { paddingTopLeft: [450, 60] as [number, number], paddingBottomRight: [360, 40] as [number, number] } : { padding: [40, 40] as [number, number] }
    if (feature) map.flyToBounds(geoJSON(feature).getBounds(), { ...pad, maxZoom: 10, animate, duration: 0.8 })
    else if (point) map.flyTo(point, 10, { animate, duration: 0.8 })
  }, [request, feature, point, map])
  return null
}

const AYACUCHO_BOUNDS: [[number, number], [number, number]] = [[-15.9, -75.4], [-12.0, -72.6]]
const LEVELS_DESC: RiskLevel[] = ['CRITICO', 'ALTO', 'MODERADO', 'BAJO']
/** Probabilidad de lluvia: palabra (OMM/TD-N.º 1422) y escala azul; el rojo/naranja queda solo para riesgo. */
const RAIN_CLASSES = [
  { min: 90, word: 'Muy probable', color: '#1d4ed8' },
  { min: 60, word: 'Probable', color: '#3b82f6' },
  { min: 30, word: 'Posible', color: '#93c5fd' },
  { min: 0, word: 'Poco probable', color: '#e2e8f0' },
]
const NO_DATA = '#475569'
const dayFormat = new Intl.DateTimeFormat('es-PE', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const formatDay = (iso: string) => dayFormat.format(new Date(`${iso}T12:00:00Z`))
const rainClass = (pct: number | null | undefined) => RAIN_CLASSES.find((item) => (pct ?? 0) >= item.min) ?? RAIN_CLASSES[3]
const likelihood = (pct: number | null | undefined) => (pct === null || pct === undefined ? '—' : `${rainClass(pct).word.toLowerCase()} (${Math.round(pct)} %)`)
const titleCase = (text: string | null | undefined) => (text ?? '').toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase())

function districtDay(location: RegionalLocation | undefined, date: string) {
  return location?.dias.find((day) => day.fecha === date)
}

export default function RiskMap() {
  const theme = useAppTheme()
  const { user } = useAuth()
  const [data, setData] = useState<RegionalForecast | null>(null)
  const [progress, setProgress] = useState<string | null>(null)
  const [error, setError] = useState(false)
  const [geo, setGeo] = useState<FeatureCollection | null>(null)
  const [hazard, setHazard] = useState<Hazard>('helada')
  const [dayIndex, setDayIndex] = useState(0)
  const [params] = useSearchParams()
  const [selected, setSelected] = useState<string | null>(params.get('id'))
  const [focusRequest, setFocusRequest] = useState(params.get('id') ? 1 : 0)
  const [parcels, setParcels] = useState<Parcel[]>([])

  useEffect(() => {
    fetch('/geo/ayacucho_distritos.geojson').then((r) => r.json()).then(setGeo).catch(() => setError(true))
  }, [])

  useEffect(() => {
    let active = true
    let timer: number | undefined
    const load = () => {
      intelligenceApi.getRegionalForecast()
        .then((result) => {
          if (!active) return
          if ('ubicaciones' in result) { setData(result); setProgress(null) }
          else {
            setProgress(result.progreso?.total ? `${result.progreso.hechos} de ${result.progreso.total} distritos` : 'iniciando')
            timer = window.setTimeout(load, 8000)
          }
        })
        .catch(() => { if (active) setError(true) })
    }
    load()
    return () => { active = false; window.clearTimeout(timer) }
  }, [])

  useEffect(() => {
    if (!user) { setParcels([]); return }
    accountsApi.parcels().then((result) => setParcels(result.parcelas.filter((p) => p.activa))).catch(() => setParcels([]))
  }, [user])

  const dates = data?.fechas ?? []
  const date = dates[Math.min(dayIndex, Math.max(dates.length - 1, 0))]
  const byId = data?.ubicaciones ?? {}
  const stations = Object.values(byId).filter((loc) => loc.tipo === 'ESTACION')

  const counts = useMemo(() => {
    const result: Record<string, number> = {}
    if (!date) return result
    for (const loc of Object.values(byId)) {
      if (loc.tipo !== 'DISTRITO') continue
      const day = districtDay(loc, date)
      if (!day) continue
      const key = hazard === 'helada' ? day.helada_nivel : rainClass(day.lluvia_prob).word
      result[key] = (result[key] ?? 0) + 1
    }
    return result
  }, [byId, date, hazard])

  type DistrictProps = { ubigeo: string; nombre_fuente?: string; distrito_norm?: string; provincia_fuente?: string; provincia_norm?: string; centroide_lat?: number; centroide_lon?: number }
  const polygons = useMemo(() => (geo?.features ?? []).filter((f) => f.geometry?.type !== 'Point') as Feature<Geometry, DistrictProps>[], [geo])
  const searchable = useMemo<SearchableDistrict[]>(() => {
    const list = new Map<string, SearchableDistrict>()
    for (const f of polygons) {
      const p = f.properties
      list.set(p.ubigeo, { id: p.ubigeo, nombre: p.nombre_fuente ?? p.distrito_norm ?? p.ubigeo, provincia: p.provincia_fuente ?? p.provincia_norm ?? '', lat: p.centroide_lat, lon: p.centroide_lon })
    }
    for (const loc of Object.values(byId)) {
      if (list.has(loc.id)) continue
      // Distritos sin polígono y estaciones SENAMHI: se encuentran y se marcan por su punto.
      if (loc.tipo === 'DISTRITO' || loc.tipo === 'ESTACION') list.set(loc.id, { id: loc.id, nombre: loc.nombre, provincia: loc.provincia ?? '', lat: loc.lat, lon: loc.lon })
    }
    return [...list.values()]
  }, [polygons, byId])
  const selectedFeature = selected ? polygons.find((f) => f.properties.ubigeo === selected) : undefined
  const selectedPoint: [number, number] | undefined = (() => {
    const d = searchable.find((item) => item.id === selected)
    return d?.lat != null && d?.lon != null ? [d.lat, d.lon] : undefined
  })()
  const describeDistrict = (id: string) => {
    const day = districtDay(byId[id], date)
    if (!day) return null
    return hazard === 'helada' ? `Helada ${riskShortLabel(day.helada_nivel).toLowerCase()}` : `Lluvia ${rainClass(day.lluvia_prob).word.toLowerCase()}`
  }
  const focusOn = (id: string) => { setSelected(id); setFocusRequest((n) => n + 1) }
  const highlight = theme === 'dark' ? '#a8c7fa' : '#0b57d0'

  const style = (feature?: Feature<Geometry, { ubigeo: string }>): PathOptions => {
    const day = feature ? districtDay(byId[feature.properties.ubigeo], date) : undefined
    const fill = !day ? NO_DATA : hazard === 'helada' ? riskMapColor(day.helada_nivel) : rainClass(day.lluvia_prob).color
    return { fillColor: fill, fillOpacity: day ? 0.72 : 0.25, color: theme === 'dark' ? '#131314' : '#ffffff', weight: 0.7 }
  }

  const onEachFeature = (feature: Feature<Geometry, { ubigeo: string; nombre_fuente?: string; distrito_norm?: string }>, layer: Layer) => {
    layer.on({ click: () => setSelected(feature.properties.ubigeo) })
    const loc = byId[feature.properties.ubigeo]
    const day = districtDay(loc, date)
    const name = loc?.nombre ?? feature.properties.nombre_fuente ?? feature.properties.distrito_norm ?? feature.properties.ubigeo
    const text = !day
      ? `${titleCase(name)}: sin pronóstico (zona sin registros agrícolas)`
      : hazard === 'helada'
        ? `${titleCase(name)}: helada ${riskShortLabel(day.helada_nivel).toLowerCase()} · mínima ${day.tmin_p50} °C`
        : `${titleCase(name)}: lluvia ${likelihood(day.lluvia_prob)}`
    ;(layer as unknown as { bindTooltip: (t: string, o: object) => void }).bindTooltip(text, { sticky: true })
  }

  const selectedLoc = selected ? byId[selected] : undefined
  const selectedDay = districtDay(selectedLoc, date)
  const week = selectedLoc?.dias.slice(0, 7) ?? []
  const worstWeek = week.reduce<RiskLevel>((worst, day) =>
    (RISK_SCALE[day.helada_nivel as RiskLevel]?.rank ?? 0) > RISK_SCALE[worst].rank ? (day.helada_nivel as RiskLevel) : worst, 'BAJO')
  const worstDay = week.find((day) => day.helada_nivel === worstWeek)
  const firstWeekRain = selectedLoc?.acumulados?.[0]

  return (
    <div className="relative h-full w-full">
      <MapContainer bounds={AYACUCHO_BOUNDS} minZoom={6.5} zoomSnap={0.25} zoomDelta={0.5} maxBounds={[[-16.6, -76.4], [-11.4, -71.6]]} className="h-full w-full" zoomControl={false}>
        <TileLayer key={`${theme}-base`} url={`https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_${theme === 'dark' ? 'Dark' : 'Light'}_Gray_Base/MapServer/tile/{z}/{y}/{x}`} attribution="Mapa base &copy; Esri, HERE, Garmin, OpenStreetMap" maxZoom={16} />
        <FitToRegion bounds={AYACUCHO_BOUNDS} />
        {geo && !data && (
          <GeoJSON key="contorno" data={geo} filter={(feature) => feature.geometry?.type !== 'Point'}
            style={() => ({ color: '#94a3b8', weight: 0.8, fillColor: '#334155', fillOpacity: 0.35 })} interactive={false} />
        )}
        {geo && data && (
          <GeoJSON key={`${hazard}-${date}-${theme}`} data={geo} filter={(feature) => feature.geometry?.type !== "Point"} style={style as never} onEachFeature={onEachFeature as never} />
        )}
        {/* Panel propio por encima de la capa de distritos: el resaltado nunca queda tapado. */}
        <Pane name="seleccion" style={{ zIndex: 450, pointerEvents: 'none' }}>
        {selectedFeature && (
          <>
            <GeoJSON key={`halo-${selected}-${theme}`} data={selectedFeature} interactive={false}
              style={() => ({ color: theme === 'dark' ? '#131314' : '#ffffff', weight: 9, opacity: 0.9, fill: false })} />
            <GeoJSON key={`sel-${selected}-${theme}`} data={selectedFeature} interactive={false}
              style={() => ({ color: highlight, weight: 4, opacity: 1, fillColor: highlight, fillOpacity: 0.12 })} />
          </>
        )}
        {!selectedFeature && selectedPoint && (
          <CircleMarker center={selectedPoint} radius={14} interactive={false} pathOptions={{ color: highlight, weight: 4, fillColor: highlight, fillOpacity: 0.15 }} />
        )}
        </Pane>
        <FocusDistrict request={focusRequest} feature={selectedFeature} point={selectedPoint} />
        <TileLayer key={`${theme}-ref`} url={`https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_${theme === 'dark' ? 'Dark' : 'Light'}_Gray_Reference/MapServer/tile/{z}/{y}/{x}`} maxZoom={16} />
        {stations.map((station) => {
          const ref = byId[station.id]
          return ref ? (
            <CircleMarker key={station.id} center={[ref.lat ?? 0, ref.lon ?? 0]} radius={5} pathOptions={{ color: '#ffffff', weight: 2, fillColor: '#0f172a', fillOpacity: 1 }}>
              <Tooltip>{station.nombre}</Tooltip>
            </CircleMarker>
          ) : null
        })}
        {parcels.map((parcel) => (parcel.contorno
          ? <Polygon key={parcel.id} positions={parcel.contorno.map(([lon, lat]) => [lat, lon] as [number, number])} pathOptions={{ color: '#ffffff', weight: 2, fillOpacity: 0 }}><Tooltip>Mi parcela: {parcel.nombre}</Tooltip></Polygon>
          : <CircleMarker key={parcel.id} center={[parcel.lat, parcel.lon]} radius={7} pathOptions={{ color: '#0f172a', weight: 3, fillColor: '#ffffff', fillOpacity: 1 }}><Tooltip>Mi parcela: {parcel.nombre}</Tooltip></CircleMarker>))}
      </MapContainer>

      {/* Controles: peligro y día */}
      <section aria-label="Buscar y elegir qué mostrar" className="absolute left-3 right-3 top-3 z-[650] rounded-2xl border border-border bg-surface p-3 shadow-elevated sm:right-auto sm:w-[26rem]">
        <h1 className="sr-only">Mapa de riesgo por distrito</h1>
        <MapDistrictSearch districts={searchable} onSelect={(d) => focusOn(d.id)} describe={data ? describeDistrict : undefined} />
        <div role="radiogroup" aria-label="Peligro" className="mt-3 flex gap-1 rounded-full bg-elevated p-1">
          {([['helada', 'Helada', Snowflake], ['lluvia', 'Lluvia', CloudRain]] as const).map(([value, label, Icon]) => (
            <button key={value} type="button" role="radio" aria-checked={hazard === value} onClick={() => setHazard(value)}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium ${hazard === value ? 'bg-surface text-content shadow-elevated' : 'text-secondary hover:text-content'}`}>
              <Icon aria-hidden="true" className="h-4 w-4" />{label}
            </button>
          ))}
        </div>
        {dates.length > 0 && (
          <label className="mt-3 block text-xs font-semibold text-secondary">
            <span className="flex justify-between"><span>Día</span><span className="text-content">{dayIndex === 0 ? 'Hoy' : formatDay(date)}</span></span>
            <input type="range" min={0} max={dates.length - 1} step={1} value={dayIndex} onChange={(e) => setDayIndex(Number(e.target.value))}
              aria-valuetext={dayIndex === 0 ? 'Hoy' : formatDay(date)} className="mt-1 w-full accent-primary" />
            <span className="flex justify-between text-xs font-normal text-muted"><span>Hoy</span><span>+{dates.length - 1} días</span></span>
          </label>
        )}
        {!data && !error && (
          <p className="mt-3 flex items-center gap-2 text-sm text-secondary" role="status">
            <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />Calculando el pronóstico de los distritos{progress ? ` (${progress})` : ''}…
          </p>
        )}
        {error && <p role="alert" className="mt-3 text-sm text-danger">No se pudo cargar el mapa. Inténtalo en unos minutos.</p>}
      </section>

      {/* Leyenda fija: color, símbolo y palabra (no solo color) */}
      {data && (
        <section aria-label="Leyenda" className="absolute bottom-3 left-3 z-[500] rounded-panel border border-border bg-surface p-3 text-xs shadow-panel">
          <p className="mb-1.5 font-bold text-content">{hazard === 'helada' ? `Riesgo de helada · ${dayIndex === 0 ? 'hoy' : formatDay(date)}` : `Lluvia (1 mm o más) · ${dayIndex === 0 ? 'hoy' : formatDay(date)}`}</p>
          <ul className="space-y-1">
            {hazard === 'helada'
              ? LEVELS_DESC.map((level) => (
                <li key={level} className="flex items-center gap-2">
                  <span className="grid h-4 w-4 place-items-center rounded-sm text-xs font-bold text-slate-900" style={{ backgroundColor: riskMapColor(level) }} aria-hidden="true">{riskSymbol(level)}</span>
                  <span className="text-content">{riskShortLabel(level)}</span>
                  <span className="ml-auto tabular-nums text-muted">{counts[level] ?? 0}</span>
                </li>))
              : RAIN_CLASSES.map((item) => (
                <li key={item.word} className="flex items-center gap-2">
                  <span className="h-4 w-4 rounded-sm" style={{ backgroundColor: item.color }} aria-hidden="true" />
                  <span className="text-content">{item.word}</span>
                  <span className="ml-auto tabular-nums text-muted">{counts[item.word] ?? 0}</span>
                </li>))}
            <li className="flex items-center gap-2 text-muted"><span className="h-4 w-4 rounded-sm" style={{ backgroundColor: NO_DATA, opacity: 0.5 }} aria-hidden="true" />Sin pronóstico</li>
            <li className="flex items-center gap-2 border-t border-border/60 pt-1 text-secondary"><span className="mx-0.5 h-3 w-3 rounded-full border-2 border-white bg-[#0f172a]" aria-hidden="true" />Estación SENAMHI</li>
            {parcels.length > 0 && <li className="flex items-center gap-2 text-secondary"><span className="mx-0.5 h-3 w-3 rounded-full border-[3px] border-[#0f172a] bg-white" aria-hidden="true" />Mi parcela</li>}
          </ul>
          <p className="mt-2 max-w-[15rem] text-xs leading-4 text-muted">Pronóstico de 5 modelos calibrado con SENAMHI. El número indica cuántos distritos tienen ese nivel.</p>
        </section>
      )}

      {/* Panel del distrito elegido */}
      {selectedLoc && (
        <aside aria-label={`Pronóstico de ${titleCase(selectedLoc.nombre)}`} className="absolute bottom-3 right-3 z-[600] w-[calc(100%-1.5rem)] rounded-panel border border-border bg-surface p-4 shadow-panel sm:top-3 sm:bottom-auto sm:w-80">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-lg font-bold text-content">{titleCase(selectedLoc.nombre)}</h2>
              <p className="text-xs text-secondary">{selectedLoc.provincia ? `${titleCase(selectedLoc.provincia)} · ` : ''}{selectedLoc.altitud_m ? `${Math.round(selectedLoc.altitud_m).toLocaleString('es-PE')} m` : ''}</p>
            </div>
            <button type="button" onClick={() => setSelected(null)} aria-label="Cerrar" className="rounded-md p-1 text-secondary hover:text-content"><X className="h-4 w-4" /></button>
          </div>
          {selectedDay && (
            <div className="mt-3 space-y-2 text-sm">
              <p className="text-xs font-semibold text-secondary">{dayIndex === 0 ? 'Hoy' : formatDay(date)}</p>
              <p className="flex items-center gap-2 text-content">
                <span className="grid h-5 w-5 place-items-center rounded-sm text-xs font-bold text-slate-900" style={{ backgroundColor: riskMapColor(selectedDay.helada_nivel) }} aria-hidden="true">{riskSymbol(selectedDay.helada_nivel)}</span>
                Helada {riskShortLabel(selectedDay.helada_nivel).toLowerCase()}: mínima esperada {selectedDay.tmin_p50} °C
              </p>
              <p className="flex items-center gap-2 text-content"><CloudRain aria-hidden="true" className="h-4 w-4 text-primary" />Lluvia {likelihood(selectedDay.lluvia_prob)}</p>
            </div>
          )}
          <div className="mt-3 rounded-control border border-border bg-app p-3 text-sm">
            <p className="text-xs font-semibold text-secondary">Próximos 7 días</p>
            <p className="mt-1 text-content">
              {worstWeek === 'BAJO'
                ? 'Sin riesgo de helada.'
                : `Helada ${riskShortLabel(worstWeek).toLowerCase()} el ${worstDay ? formatDay(worstDay.fecha) : ''}.`}
              {firstWeekRain?.mm_p50 !== undefined && firstWeekRain?.mm_p50 !== null ? ` Lluvia esperada en la semana: ${firstWeekRain.mm_p50} mm.` : ''}
            </p>
            {worstWeek !== 'BAJO' && <p className="mt-1 text-xs text-secondary">{RISK_SCALE[worstWeek].action}</p>}
          </div>
          <div className="mt-3 flex flex-wrap gap-3 text-xs font-semibold">
            <Link to={`/pronostico?id=${selectedLoc.id}`} className="text-primary hover:underline">Pronóstico de 15 días</Link>
            <Link to={`/siembra?id=${selectedLoc.id}`} className="text-primary hover:underline">Cuándo sembrar</Link>
            {!user && <Link to="/cuenta" className="inline-flex items-center gap-1 text-secondary hover:underline"><MapPin className="h-3.5 w-3.5" />Registrar mi parcela</Link>}
          </div>
        </aside>
      )}
    </div>
  )
}
