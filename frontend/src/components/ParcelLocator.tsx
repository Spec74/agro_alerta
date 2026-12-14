import { useEffect, useMemo, useRef, useState } from 'react'
import { Circle, CircleMarker, LayersControl, MapContainer, Polygon, Polyline, TileLayer, useMap, useMapEvents } from 'react-leaflet'
import type { LatLngBoundsExpression } from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { Crosshair, Eraser, Footprints, Loader2, MapPin, PenLine, Search, Undo2 } from 'lucide-react'
import { accountsApi, apiErrorMessage, type LocationInput, type PlaceResult, type PointInfo } from '../services/accountsApi'
import { centroid, formatArea, perimeterM, polygonAreaHa, selfIntersects, type LonLat } from '../lib/geo'

/** Recuadro de la región Ayacucho (sur-oeste, norte-este) con margen. */
const AYACUCHO_BOUNDS: LatLngBoundsExpression = [[-15.9, -75.6], [-11.9, -72.4]]
const AYACUCHO_CENTER: [number, number] = [-13.6, -74.1]
const inputClass = 'w-full rounded-control border border-border bg-app px-3 py-2 text-sm text-content focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30'

type Mode = 'punto' | 'contorno'

export interface LocatorValue {
  location: LocationInput | null
  info: PointInfo | null
}

function ClickHandler({ onClick }: { onClick: (lat: number, lon: number) => void }) {
  useMapEvents({ click: (event) => onClick(event.latlng.lat, event.latlng.lng) })
  return null
}

function ViewController({ target }: { target: { bounds?: LatLngBoundsExpression; center?: [number, number]; zoom?: number; key: number } | null }) {
  const map = useMap()
  useEffect(() => {
    if (!target) return
    if (target.bounds) map.flyToBounds(target.bounds, { maxZoom: 16, duration: 0.8 })
    else if (target.center) map.flyTo(target.center, target.zoom ?? 16, { duration: 0.8 })
  }, [map, target])
  return null
}

function readGps(onOk: (pos: GeolocationPosition) => void, onError: (message: string) => void) {
  if (!('geolocation' in navigator)) {
    onError('Este dispositivo no permite obtener la ubicación. Usa el buscador o el mapa.')
    return
  }
  navigator.geolocation.getCurrentPosition(onOk, (cause) => onError(
    cause.code === cause.PERMISSION_DENIED
      ? 'No diste permiso para usar tu ubicación. Actívalo en el navegador o usa el mapa.'
      : 'No se pudo obtener la ubicación. Sal a un lugar abierto o usa el mapa.',
  ), { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 })
}

/**
 * Ubicación de una parcela: buscador (distritos, centros poblados de OpenStreetMap o coordenadas),
 * punto (GPS o toque) o contorno dibujado con área automática; confirma distrito y altitud.
 */
export function ParcelLocator({
  initial,
  onChange,
}: {
  initial?: { lat: number; lon: number; contorno: LonLat[] | null } | null
  onChange: (value: LocatorValue) => void
}) {
  const [mode, setMode] = useState<Mode>(initial?.contorno ? 'contorno' : 'punto')
  const [point, setPoint] = useState<{ lat: number; lon: number; precision: number | null; origen: 'gps' | 'mapa' | 'manual' } | null>(
    initial && !initial.contorno ? { lat: initial.lat, lon: initial.lon, precision: null, origen: 'mapa' } : null,
  )
  const [ring, setRing] = useState<LonLat[]>(initial?.contorno ? initial.contorno.slice(0, -1) : [])
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<PlaceResult[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [locating, setLocating] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [info, setInfo] = useState<PointInfo | null>(null)
  const [checking, setChecking] = useState(false)
  const [declaredArea, setDeclaredArea] = useState('')
  const [altitude, setAltitude] = useState('')
  const [view, setView] = useState<{ bounds?: LatLngBoundsExpression; center?: [number, number]; zoom?: number; key: number } | null>(
    initial ? { center: [initial.lat, initial.lon], zoom: 16, key: 0 } : null,
  )
  const onChangeRef = useRef(onChange)
  useEffect(() => { onChangeRef.current = onChange }, [onChange])

  const areaHa = useMemo(() => (ring.length >= 3 ? polygonAreaHa(ring) : 0), [ring])
  const crosses = ring.length >= 4 && selfIntersects(ring)
  const anchor: { lat: number; lon: number } | null = mode === 'punto'
    ? point
    : ring.length >= 3 && !crosses ? (() => { const [lon, lat] = centroid(ring); return { lat, lon } })() : null

  // Distrito y altitud del punto elegido (o del centro del contorno), antes de guardar.
  useEffect(() => {
    if (!anchor) { setInfo(null); setChecking(false); return }
    let active = true
    setChecking(true)
    const timer = window.setTimeout(() => {
      accountsApi.locatePoint(anchor.lat, anchor.lon)
        .then((result) => { if (active) setInfo(result) })
        .catch(() => { if (active) setInfo(null) })
        .finally(() => { if (active) setChecking(false) })
    }, 400)
    return () => { active = false; window.clearTimeout(timer) }
  }, [anchor?.lat, anchor?.lon]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let location: LocationInput | null = null
    const alt = altitude ? Number(altitude) : null
    if (mode === 'punto' && point) {
      location = { lat: point.lat, lon: point.lon, precision_m: point.precision, origen_ubicacion: point.origen,
        contorno: null, altitud_m: alt, area_ha: declaredArea ? Number(declaredArea) : null }
    } else if (mode === 'contorno' && anchor) {
      location = { lat: anchor.lat, lon: anchor.lon, precision_m: null, origen_ubicacion: 'contorno',
        contorno: ring, altitud_m: alt, area_ha: null }
    }
    onChangeRef.current({ location: info?.dentro_ayacucho === false ? null : location, info })
  }, [mode, point, ring, anchor?.lat, anchor?.lon, info, declaredArea, altitude]) // eslint-disable-line react-hooks/exhaustive-deps

  const search = async () => {
    if (query.trim().length < 2) return
    setSearching(true)
    setMessage(null)
    try {
      const found = await accountsApi.searchPlaces(query.trim())
      setResults(found)
      if (found.length === 0) setMessage('No encontramos ese lugar en Ayacucho. Prueba con el nombre del distrito, del centro poblado o con coordenadas.')
    } catch (cause) {
      setMessage(apiErrorMessage(cause, 'No se pudo buscar ahora.'))
    } finally {
      setSearching(false)
    }
  }

  const goTo = (place: PlaceResult) => {
    setResults(null)
    setQuery(place.nombre)
    if (place.tipo === 'coordenadas') {
      setPoint({ lat: place.lat, lon: place.lon, precision: null, origen: 'manual' })
      setMode('punto')
      setView({ center: [place.lat, place.lon], zoom: 17, key: Date.now() })
    } else if (place.bbox) {
      const [south, west, north, east] = place.bbox
      setView({ bounds: [[south, west], [north, east]], key: Date.now() })
    } else {
      setView({ center: [place.lat, place.lon], zoom: 16, key: Date.now() })
    }
  }

  const takeGps = (asVertex: boolean) => {
    setLocating(true)
    setMessage(null)
    readGps((position) => {
      setLocating(false)
      const { latitude: lat, longitude: lon, accuracy } = position.coords
      if (asVertex) {
        setRing((prev) => [...prev, [lon, lat]])
        if (accuracy > 15) setMessage(`Esquina agregada con precisión ±${Math.round(accuracy)} m. Para más exactitud espera unos segundos quieto antes de marcar.`)
      } else {
        setPoint({ lat, lon, precision: Math.round(accuracy), origen: 'gps' })
      }
      setView({ center: [lat, lon], zoom: 17, key: Date.now() })
    }, (error) => { setLocating(false); setMessage(error) })
  }

  const onMapClick = (lat: number, lon: number) => {
    if (mode === 'punto') setPoint({ lat, lon, precision: null, origen: 'mapa' })
    else setRing((prev) => [...prev, [lon, lat]])
  }

  return (
    <fieldset className="space-y-3">
      <legend className="text-xs font-semibold text-secondary">Ubicación de la parcela</legend>

      <div role="search" className="relative">
        <label htmlFor="buscar-lugar" className="sr-only">Buscar distrito, centro poblado o coordenadas</label>
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted" />
            <input id="buscar-lugar" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void search() } }} placeholder="Distrito, centro poblado, anexo o coordenadas (-13.16, -74.22)" className={`${inputClass} pl-9`} autoComplete="off" />
          </div>
          <button type="button" onClick={() => void search()} disabled={searching} className="inline-flex items-center gap-1 rounded-control border border-border px-3 text-xs font-semibold text-content disabled:opacity-60">
            {searching ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Search aria-hidden="true" className="h-4 w-4" />}Buscar
          </button>
        </div>
        {results && results.length > 0 && (
          <ul className="absolute z-[1000] mt-1 max-h-64 w-full overflow-auto rounded-control border border-border bg-surface shadow-panel" aria-label="Resultados de búsqueda">
            {results.map((place) => (
              <li key={`${place.tipo}-${place.lat}-${place.lon}`}>
                <button type="button" onClick={() => goTo(place)} disabled={!place.dentro_ayacucho} className="w-full px-3 py-2 text-left text-sm hover:bg-app disabled:opacity-50">
                  <span className="font-semibold text-content">{place.nombre}</span>
                  <span className="block text-xs text-secondary">{place.detalle}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div role="radiogroup" aria-label="Cómo marcar la parcela" className="flex flex-wrap gap-1 rounded-control border border-border bg-app p-1">
        {([['punto', 'Marcar un punto', MapPin], ['contorno', 'Dibujar el contorno (calcula el área)', PenLine]] as const).map(([value, label, Icon]) => (
          <button key={value} type="button" role="radio" aria-checked={mode === value} onClick={() => setMode(value)}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold ${mode === value ? 'bg-primary text-on-primary' : 'text-secondary hover:text-content'}`}>
            <Icon aria-hidden="true" className="h-3.5 w-3.5" />{label}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        {mode === 'punto' ? (
          <>
            <button type="button" onClick={() => takeGps(false)} disabled={locating} className="inline-flex items-center gap-1.5 rounded-control bg-primary px-3 py-1.5 font-semibold text-on-primary disabled:opacity-60">
              {locating ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <Crosshair aria-hidden="true" className="h-3.5 w-3.5" />}Usar mi ubicación (GPS)
            </button>
            <span className="text-secondary">o toca el mapa sobre tu chacra.</span>
          </>
        ) : (
          <>
            <span className="text-secondary">Toca cada esquina de la chacra en orden, o camina el borde y marca:</span>
            <button type="button" onClick={() => takeGps(true)} disabled={locating} className="inline-flex items-center gap-1.5 rounded-control border border-border px-3 py-1.5 font-semibold text-content disabled:opacity-60">
              {locating ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <Footprints aria-hidden="true" className="h-3.5 w-3.5" />}Esquina aquí (GPS)
            </button>
            <button type="button" onClick={() => setRing((prev) => prev.slice(0, -1))} disabled={!ring.length} className="inline-flex items-center gap-1 rounded-control border border-border px-2.5 py-1.5 font-semibold text-content disabled:opacity-40">
              <Undo2 aria-hidden="true" className="h-3.5 w-3.5" />Deshacer
            </button>
            <button type="button" onClick={() => setRing([])} disabled={!ring.length} className="inline-flex items-center gap-1 rounded-control border border-border px-2.5 py-1.5 font-semibold text-content disabled:opacity-40">
              <Eraser aria-hidden="true" className="h-3.5 w-3.5" />Borrar
            </button>
          </>
        )}
      </div>

      <div className="relative isolate z-0 h-80 overflow-hidden rounded-control border border-border" style={{ cursor: 'crosshair' }}>
        <MapContainer center={AYACUCHO_CENTER} zoom={8} minZoom={7} maxBounds={AYACUCHO_BOUNDS} maxBoundsViscosity={0.9} className="h-full w-full" scrollWheelZoom>
          <LayersControl position="topright">
            <LayersControl.BaseLayer checked name="Satélite">
              <TileLayer url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}" attribution="Imágenes &copy; Esri, Maxar, Earthstar Geographics" maxZoom={19} />
            </LayersControl.BaseLayer>
            <LayersControl.BaseLayer name="Relieve">
              <TileLayer url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}" attribution="&copy; Esri, HERE, Garmin, OpenStreetMap" maxZoom={19} />
            </LayersControl.BaseLayer>
            <LayersControl.Overlay checked name="Nombres de lugares">
              <TileLayer url="https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}" maxZoom={14} />
            </LayersControl.Overlay>
          </LayersControl>
          <ClickHandler onClick={onMapClick} />
          <ViewController target={view} />
          {mode === 'punto' && point && (
            <>
              {point.precision && point.precision > 5 && <Circle center={[point.lat, point.lon]} radius={point.precision} pathOptions={{ color: '#38bdf8', weight: 1, fillOpacity: 0.12 }} />}
              <CircleMarker center={[point.lat, point.lon]} radius={9} pathOptions={{ color: '#ffffff', weight: 3, fillColor: '#16a34a', fillOpacity: 0.95 }} />
            </>
          )}
          {mode === 'contorno' && ring.length >= 3 && (
            <Polygon positions={ring.map(([lon, lat]) => [lat, lon] as [number, number])} pathOptions={{ color: crosses ? '#dc2626' : '#facc15', weight: 3, fillOpacity: 0.2 }} />
          )}
          {mode === 'contorno' && ring.length === 2 && (
            <Polyline positions={ring.map(([lon, lat]) => [lat, lon] as [number, number])} pathOptions={{ color: '#facc15', weight: 3 }} />
          )}
          {mode === 'contorno' && ring.map(([lon, lat], index) => (
            <CircleMarker key={`${lon}-${lat}-${index}`} center={[lat, lon]} radius={5} pathOptions={{ color: '#ffffff', weight: 2, fillColor: '#facc15', fillOpacity: 1 }} />
          ))}
        </MapContainer>
      </div>

      <div className="space-y-1 text-xs" role="status" aria-live="polite">
        {mode === 'contorno' && (
          ring.length < 3
            ? <p className="text-secondary">{ring.length === 0 ? 'Aún no marcas esquinas.' : `${ring.length} ${ring.length === 1 ? 'esquina' : 'esquinas'}: marca al menos 3.`}</p>
            : crosses
              ? <p className="font-semibold text-danger">Los bordes se cruzan. Deshaz la última esquina y sigue el borde en orden.</p>
              : <p className="text-content"><strong>Área: {formatArea(areaHa)}</strong> · perímetro {Math.round(perimeterM(ring)).toLocaleString('es-PE')} m · {ring.length} esquinas</p>
        )}
        {mode === 'punto' && point && (
          <p className="text-content">{point.lat.toFixed(5)}, {point.lon.toFixed(5)} · {point.origen === 'gps' ? `GPS ±${point.precision} m` : point.origen === 'manual' ? 'coordenadas' : 'marcado en el mapa'}
            {point.origen === 'gps' && (point.precision ?? 0) > 100 && <strong className="text-alert"> · precisión baja: si no estás en la chacra, márcala en el mapa.</strong>}
          </p>
        )}
        {checking && <p className="flex items-center gap-1 text-secondary"><Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />Revisando la ubicación…</p>}
        {!checking && info?.dentro_ayacucho && (
          <p className="text-success">Distrito {info.distrito?.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())}{info.altitud_m ? ` · ${info.altitud_m.toLocaleString('es-PE')} m de altitud` : ''}</p>
        )}
        {!checking && info?.dentro_ayacucho === false && (
          <p className="font-semibold text-danger">Este punto está fuera de la región Ayacucho. Usa el buscador para ir a tu distrito.</p>
        )}
        {message && <p className="text-alert">{message}</p>}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {mode === 'punto' && (
          <label className="flex flex-col gap-1 text-xs font-semibold text-secondary">
            Área aproximada en hectáreas (opcional)
            <input type="number" min="0.01" max="5000" step="0.01" inputMode="decimal" value={declaredArea} onChange={(e) => setDeclaredArea(e.target.value)} className={inputClass} />
            <span className="font-normal text-muted">¿No la sabes? Elige “Dibujar el contorno” y la calculamos.</span>
          </label>
        )}
        <label className="flex flex-col gap-1 text-xs font-semibold text-secondary">
          Altitud en metros (opcional)
          <input type="number" min="500" max="5500" step="1" inputMode="numeric" value={altitude} onChange={(e) => setAltitude(e.target.value)} placeholder={info?.altitud_m ? String(info.altitud_m) : ''} className={inputClass} />
          <span className="font-normal text-muted">Vacía: usamos la del modelo de elevación Copernicus.</span>
        </label>
      </div>
    </fieldset>
  )
}
