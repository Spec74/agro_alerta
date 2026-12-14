import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Activity,
  ChevronDown,
  ChevronUp,
  CloudRain,
  Crosshair,
  Droplets,
  Layers3,
  LocateFixed,
  MapPin,
  Minus,
  Pause,
  Play,
  Plus,
  Search,
  ShieldAlert,
  Snowflake,
  Thermometer,
  TimerReset,
  Wheat,
  Wind,
  X,
} from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  GeoJSON,
  MapContainer,
  Marker,
  ScaleControl,
  TileLayer,
  useMap,
  useMapEvents,
} from 'react-leaflet'
import L, { type Layer, type PathOptions } from 'leaflet'
import type { Feature, FeatureCollection, Geometry, Position } from 'geojson'
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import {
  formatObservationSource,
  intelligenceApi,
  type MapDistrict,
  type MapResponse,
  type MapStation,
  type MapTimelineStep,
} from '../services/intelligenceApi'
import 'leaflet/dist/leaflet.css'
import {
  RISK_LEVELS_DESC,
  emptyRiskCounts,
  frostRiskLevel,
  riskMapColor,
  riskShortLabel,
  riskSymbol,
  type RiskLevel as ScaleRiskLevel,
} from '../lib/riskScale'

type DistrictProperties = {
  ubigeo: string | null
  provincia_norm: string
  distrito_norm: string
  nombre_fuente: string
  provincia_fuente: string
  geometria_fallback?: boolean
}
type DistrictFeature = Feature<Geometry, DistrictProperties>
type DistrictCollection = FeatureCollection<Geometry, DistrictProperties>
type WeatherVariable = 'temperature' | 'precipitation' | 'frost' | 'drought'
type Basemap = 'light' | 'dark' | 'topographic' | 'satellite'
type RiskLevel = 'TODOS' | ScaleRiskLevel
type CursorPosition = { lat: number; lon: number }
type RiskCounts = Record<Exclude<RiskLevel, 'TODOS'>, number>
type RasterSample = { lat: number; lon: number; value: number }

const OBSERVED_INDEX = 6
const numberFormat = new Intl.NumberFormat('es-PE', { maximumFractionDigits: 1 })
const mapVariables: Array<{
  id: WeatherVariable
  label: string
  shortLabel: string
  unit: string
  icon: typeof Thermometer
}> = [
  { id: 'temperature', label: 'Temperatura mínima a 2 m', shortLabel: 'Temperatura', unit: '°C', icon: Thermometer },
  { id: 'precipitation', label: 'Precipitación diaria', shortLabel: 'Precipitación', unit: 'mm', icon: CloudRain },
  { id: 'frost', label: 'Probabilidad de helada', shortLabel: 'Prob. helada', unit: '%', icon: Snowflake },
  { id: 'drought', label: 'Estrés hídrico (SPI-3)', shortLabel: 'Estrés hídrico', unit: 'SPI-3', icon: Droplets },
]
const basemaps: Record<Basemap, { label: string; url: string; attribution: string; maxZoom: number; referenceUrl?: string }> = {
  light: {
    label: 'OpenStreetMap · libre',
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap contributors',
    maxZoom: 19,
  },
  // CARTO exige API key desde 2025 (marca "API KEY REQUIRED"); Esri Canvas no requiere clave.
  dark: {
    label: 'Esri Dark Gray Canvas',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    referenceUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri — Esri, HERE, Garmin, &copy; OpenStreetMap contributors',
    maxZoom: 16,
  },
  topographic: {
    label: 'Relieve topográfico',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attribution: 'Map data: &copy; OpenStreetMap contributors, SRTM | &copy; OpenTopoMap',
    maxZoom: 17,
  },
  satellite: {
    label: 'Vista satelital',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri — Source: Esri, Maxar, Earthstar Geographics',
    maxZoom: 18,
  },
}
const colorStops: Record<WeatherVariable, Array<[number, string]>> = {
  temperature: [
    [-8, '#38245f'],
    [0, '#214b9b'],
    [4, '#18a3bd'],
    [9, '#34b879'],
    [14, '#e8a43c'],
    [22, '#e9512b'],
  ],
  precipitation: [
    [0, '#22c55e'],
    [0.25, '#16a34a'],
    [0.55, '#a3e635'],
    [0.82, '#facc15'],
    [1, '#fff06a'],
  ],
  frost: [
    [0, '#22c55e'],
    [0.25, '#84cc16'],
    [0.5, '#f59e0b'],
    [1, '#ef4444'],
  ],
  drought: [
    [-2.5, '#9a3412'],
    [-1, '#f59e0b'],
    [0, '#cbd5e1'],
    [1, '#38bdf8'],
    [2.5, '#1d4ed8'],
  ],
}
const fieldDomains: Record<WeatherVariable, [number, number]> = {
  temperature: [-8, 22],
  precipitation: [0, 30],
  frost: [0, 100],
  drought: [-2.5, 2.5],
}

function districtKey(province: string, district: string) {
  return `${province.trim().toLocaleUpperCase('es-PE')}|${district.trim().toLocaleUpperCase('es-PE')}`
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#039;',
    }
    return entities[character]
  })
}

function getFeatureDistrict(
  feature: DistrictFeature,
  districts: Map<string, MapDistrict>,
) {
  return districts.get(districtKey(feature.properties.provincia_norm, feature.properties.distrito_norm))
}

function getPolygonBounds(collection: DistrictCollection) {
  const bounds = L.latLngBounds([])
  for (const feature of collection.features) {
    if (!feature.geometry) continue
    eachPolygonRing(feature.geometry, (ring) => {
      for (const position of ring) {
        if (Number.isFinite(position[0]) && Number.isFinite(position[1])) {
          bounds.extend([position[1], position[0]])
        }
      }
    })
  }
  return bounds.isValid() ? bounds : L.latLngBounds([[-15.9, -76.9], [-11.9, -72.0]])
}

function eachPolygonRing(geometry: Geometry, callback: (ring: Position[]) => void) {
  if (geometry.type === 'Polygon') {
    geometry.coordinates.forEach(callback)
  } else if (geometry.type === 'MultiPolygon') {
    geometry.coordinates.forEach((polygon) => polygon.forEach(callback))
  }
}

function parseHex(color: string): [number, number, number] {
  const value = color.replace('#', '')
  return [
    Number.parseInt(value.slice(0, 2), 16),
    Number.parseInt(value.slice(2, 4), 16),
    Number.parseInt(value.slice(4, 6), 16),
  ]
}

function interpolateColor(variable: WeatherVariable, value: number): [number, number, number] {
  const stops = colorStops[variable]
  const [minimum, maximum] = fieldDomains[variable]
  const paletteValue = variable === 'temperature' || variable === 'drought'
    ? value
    : (value - minimum) / (maximum - minimum)
  const bounded = variable === 'temperature' || variable === 'drought'
    ? Math.max(minimum, Math.min(maximum, paletteValue))
    : Math.max(0, Math.min(1, paletteValue))
  const rightIndex = stops.findIndex(([stopValue]) => stopValue >= bounded)
  const left = stops[Math.max(0, rightIndex < 0 ? stops.length - 1 : rightIndex - 1)]
  const right = stops[Math.max(0, rightIndex)]
  const ratio = right[0] === left[0] ? 0 : (bounded - left[0]) / (right[0] - left[0])
  const leftRgb = parseHex(left[1])
  const rightRgb = parseHex(right[1])
  return leftRgb.map((channel, index) =>
    Math.round(channel + (rightRgb[index] - channel) * ratio),
  ) as [number, number, number]
}

function fieldRgba(variable: WeatherVariable, value: number): [number, number, number, number] {
  if (variable === 'precipitation' && value <= 0) return [0, 0, 0, 0]
  const [red, green, blue] = interpolateColor(variable, value)
  const alpha = variable === 'precipitation'
    ? Math.round(55 + Math.min(1, value / 20) * 145)
    : variable === 'drought' ? 170 : 190
  return [red, green, blue, alpha]
}

function pointValue(station: MapStation, index: number, variable: WeatherVariable): number | null {
  const point = station.serie_10d[index]
  if (!point) return null
  if (variable === 'temperature') return point.tmin_c
  if (variable === 'precipitation') return point.pp_mm
  if (variable === 'frost') return point.prob_helada_pct
  return station.spi3
}

function getSamples(stations: MapStation[], index: number, variable: WeatherVariable): RasterSample[] {
  return stations.flatMap((station) => {
    const value = pointValue(station, index, variable)
    return value !== null && Number.isFinite(value) && Number.isFinite(station.lat) && Number.isFinite(station.lon)
      ? [{ lat: station.lat, lon: station.lon, value }]
      : []
  })
}

function interpolateIdw(samples: RasterSample[], lat: number, lon: number) {
  let weightedValue = 0
  let totalWeight = 0
  for (const sample of samples) {
    const dx = (lon - sample.lon) * Math.cos((lat * Math.PI) / 180)
    const dy = lat - sample.lat
    const distanceSquared = dx * dx + dy * dy
    if (distanceSquared < 1e-10) return sample.value
    const weight = 1 / distanceSquared
    weightedValue += sample.value * weight
    totalWeight += weight
  }
  return totalWeight > 0 ? weightedValue / totalWeight : null
}

function drawDistrictMask(
  context: CanvasRenderingContext2D,
  collection: DistrictCollection,
  bounds: L.LatLngBounds,
  width: number,
  height: number,
) {
  const northwest = L.CRS.EPSG3857.project(bounds.getNorthWest())
  const southeast = L.CRS.EPSG3857.project(bounds.getSouthEast())
  const xScale = width / (southeast.x - northwest.x)
  const yScale = height / (southeast.y - northwest.y)
  context.globalCompositeOperation = 'destination-in'
  context.fillStyle = '#fff'
  context.beginPath()
  for (const feature of collection.features) {
    if (!feature.geometry) continue
    eachPolygonRing(feature.geometry, (ring) => {
      ring.forEach((position, index) => {
        const projected = L.CRS.EPSG3857.project(L.latLng(position[1], position[0]))
        const x = (projected.x - northwest.x) * xScale
        const y = (projected.y - northwest.y) * yScale
        if (index === 0) context.moveTo(x, y)
        else context.lineTo(x, y)
      })
      context.closePath()
    })
  }
  context.fill('evenodd')
  context.globalCompositeOperation = 'source-over'
}

function drawZeroContour(context: CanvasRenderingContext2D, grid: Array<number | null>, width: number, height: number) {
  const edgePairs: Array<[number, number]> = [[0, 1], [1, 2], [2, 3], [3, 0]]
  context.save()
  context.beginPath()
  for (let y = 0; y < height - 1; y += 1) {
    for (let x = 0; x < width - 1; x += 1) {
      const corners: Array<[number, number, number | null]> = [
        [x, y, grid[y * width + x]],
        [x + 1, y, grid[y * width + x + 1]],
        [x + 1, y + 1, grid[(y + 1) * width + x + 1]],
        [x, y + 1, grid[(y + 1) * width + x]],
      ]
      if (corners.some((corner) => corner[2] === null)) continue
      const crossings: Array<[number, number]> = []
      for (const [firstIndex, secondIndex] of edgePairs) {
        const [x1, y1, value1] = corners[firstIndex]
        const [x2, y2, value2] = corners[secondIndex]
        if (value1 === null || value2 === null || (value1 <= 0) === (value2 <= 0)) continue
        const ratio = value1 / (value1 - value2)
        crossings.push([x1 + (x2 - x1) * ratio, y1 + (y2 - y1) * ratio])
      }
      for (let index = 0; index + 1 < crossings.length; index += 2) {
        context.moveTo(crossings[index][0], crossings[index][1])
        context.lineTo(crossings[index + 1][0], crossings[index + 1][1])
      }
    }
  }
  context.strokeStyle = '#e0fbff'
  context.lineWidth = 0.8
  context.setLineDash([2, 3])
  context.shadowColor = '#38bdf8'
  context.shadowBlur = 4
  context.stroke()
  context.restore()
}

function WeatherRasterLayer({
  bounds,
  collection,
  stations,
  variable,
  timelineIndex,
  enabled,
}: {
  bounds: L.LatLngBounds
  collection: DistrictCollection
  stations: MapStation[]
  variable: WeatherVariable
  timelineIndex: number
  enabled: boolean
}) {
  const map = useMap()
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const overlayRef = useRef<L.ImageOverlay | null>(null)
  const samples = useMemo(() => getSamples(stations, timelineIndex, variable), [stations, timelineIndex, variable])

  useEffect(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 120
    canvas.height = 150
    const overlay = L.imageOverlay(canvas.toDataURL(), bounds, {
      opacity: 0.84,
      interactive: false,
      className: 'weather-raster-overlay',
    })
    canvasRef.current = canvas
    overlayRef.current = overlay
    overlay.addTo(map)
    return () => {
      map.removeLayer(overlay)
      canvasRef.current = null
      overlayRef.current = null
    }
  }, [bounds, map])

  useEffect(() => {
    const canvas = canvasRef.current
    const overlay = overlayRef.current
    if (!canvas || !overlay) return
    if (!enabled) {
      if (map.hasLayer(overlay)) map.removeLayer(overlay)
      return
    }
    if (!map.hasLayer(overlay)) overlay.addTo(map)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('No se pudo crear el contexto de dibujo del campo meteorológico.')
    context.clearRect(0, 0, canvas.width, canvas.height)
    context.imageSmoothingEnabled = true
    const image = context.createImageData(canvas.width, canvas.height)
    const grid: Array<number | null> = Array(canvas.width * canvas.height).fill(null)
    const northwest = L.CRS.EPSG3857.project(bounds.getNorthWest())
    const southeast = L.CRS.EPSG3857.project(bounds.getSouthEast())
    for (let y = 0; y < canvas.height; y += 1) {
      for (let x = 0; x < canvas.width; x += 1) {
        const projected = L.point(
          northwest.x + ((x + 0.5) / canvas.width) * (southeast.x - northwest.x),
          northwest.y + ((y + 0.5) / canvas.height) * (southeast.y - northwest.y),
        )
        const geographic = L.CRS.EPSG3857.unproject(projected)
        const value = interpolateIdw(samples, geographic.lat, geographic.lng)
        const offset = (y * canvas.width + x) * 4
        if (value === null || !Number.isFinite(value)) continue
        grid[y * canvas.width + x] = value
        const [red, green, blue, alpha] = fieldRgba(variable, value)
        image.data[offset] = red
        image.data[offset + 1] = green
        image.data[offset + 2] = blue
        image.data[offset + 3] = alpha
      }
    }
    context.putImageData(image, 0, 0)
    drawDistrictMask(context, collection, bounds, canvas.width, canvas.height)
    if (variable === 'temperature' && grid.some((value) => value !== null && value <= 0)
      && grid.some((value) => value !== null && value > 0)) {
      drawZeroContour(context, grid, canvas.width, canvas.height)
      drawDistrictMask(context, collection, bounds, canvas.width, canvas.height)
    }
    overlay.setUrl(canvas.toDataURL())
  }, [bounds, collection, enabled, map, samples, variable])

  return null
}

const SENAMHI_PORTAL_URL = 'https://www.senamhi.gob.pe/mapas/mapa-estaciones-2/'

/** Días transcurridos desde una fecha AAAA-MM-DD (hora de Lima). */
function ageInDays(isoDate: string | null | undefined, now: number): number | null {
  if (!isoDate) return null
  const then = new Date(`${isoDate}T12:00:00-05:00`).getTime()
  return Number.isFinite(then) ? Math.max(0, Math.floor((now - then) / 86_400_000)) : null
}

/** Procedencia del dato y vigencia de la fuente oficial, con enlace al portal de SENAMHI. */
function OfficialSourceNote({ station }: { station: MapStation }) {
  const [now] = useState(() => Date.now())
  const officialAge = ageInDays(station.fecha_ultimo_dato_senamhi, now)
  const officialStale = officialAge === null || officialAge > 3
  return (
    <div className="map-drawer-note space-y-1">
      <p>
        Última observación: <strong>{station.fecha_obs ?? 'sin datos'}</strong>
        {station.fuente_obs ? ` · ${formatObservationSource(station.fuente_obs)}` : ''}
      </p>
      <p className={officialStale ? 'text-amber-300' : undefined}>
        Último dato oficial SENAMHI: <strong>{station.fecha_ultimo_dato_senamhi ?? 'sin registros'}</strong>
        {officialAge !== null ? ` (hace ${officialAge} ${officialAge === 1 ? 'día' : 'días'})` : ''}
      </p>
      {officialStale && (
        <p>
          Para actualizarlo, importa el CSV de esta estación en{' '}
          <Link to="/datasets" className="font-semibold text-cyan-300 hover:underline">Datasets</Link>.
        </p>
      )}
      <a
        href={SENAMHI_PORTAL_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 font-semibold text-cyan-300 hover:underline"
      >
        Ver estación {station.estacion_id} en el portal de SENAMHI
        <span aria-hidden="true">↗</span>
        <span className="sr-only">(se abre en una pestaña nueva)</span>
      </a>
    </div>
  )
}

function stationIcon(level: MapStation['nivel_riesgo_actual'], name: string) {
  const color = riskMapColor(level)
  const alert = level !== 'BAJO'
  const marker = document.createElement('span')
  marker.className = `station-marker ${alert ? 'station-marker-alert' : ''}`
  marker.style.setProperty('--station-color', color)
  marker.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="21" height="21" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 3v10" stroke="white" stroke-width="2.5" stroke-linecap="round"/><circle cx="12" cy="17" r="4" fill="var(--station-color)" stroke="white" stroke-width="2"/><circle cx="12" cy="5" r="2" fill="var(--station-color)" stroke="white" stroke-width="1.5"/></svg>'
  const levelText = `riesgo ${riskShortLabel(level).toLowerCase()}`
  marker.setAttribute('role', 'img')
  marker.setAttribute('aria-label', `Estación ${name}: ${levelText} de helada`)
  marker.title = `${name} · ${levelText}`
  const label = document.createElement('span')
  label.className = 'station-marker-label'
  label.textContent = level === 'BAJO' ? name : `${name} · ${riskSymbol(level)} ${riskShortLabel(level).toUpperCase()}`
  marker.append(label)
  return L.divIcon({
    className: 'weather-station-icon',
    html: marker,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
  })
}

export type ThermalScenario = 'centroide' | 'fondo_valle' | 'ladera_media'

const HORIZON_KEYS = ['+1d', '+2d', '+3d'] as const

/**
 * Diferencial térmico (°C) del escenario topográfico respecto al centroide del distrito.
 * Usa el horizonte del paso activo (+24/+48/+72 h); en días observados aplica el de +24 h,
 * porque el contraste valle-ladera es un rasgo nocturno persistente del relieve.
 */
function scenarioOffset(district: MapDistrict, index: number, scenario: ThermalScenario) {
  if (scenario === 'centroide') return 0
  const horizon = HORIZON_KEYS[Math.min(Math.max(index - OBSERVED_INDEX - 1, 0), 2)]
  const profileTmin = district[scenario]?.pronostico?.[horizon]?.tmin_estimada_c
  const centroidTmin = district.pronostico_topografico?.[horizon]?.tmin_estimada_c
  if (profileTmin === null || profileTmin === undefined || centroidTmin === null || centroidTmin === undefined) return 0
  return profileTmin - centroidTmin
}

function valueForDistrict(
  district: MapDistrict | undefined,
  stations: MapStation[],
  index: number,
  variable: WeatherVariable,
  scenario: ThermalScenario = 'centroide',
) {
  if (!district) return null
  const station = stations.find((item) => item.estacion_id === district.estacion_id)
  if (!station) return null
  const value = pointValue(station, index, variable)
  return variable === 'temperature' && value !== null
    ? value + district.delta_termico_c + scenarioOffset(district, index, scenario)
    : value
}

function riskAt(
  district: MapDistrict,
  stations: MapStation[],
  index: number,
  scenario: ThermalScenario = 'centroide',
): Exclude<RiskLevel, 'TODOS'> {
  const station = stations.find((item) => item.estacion_id === district.estacion_id)
  const point = station?.serie_10d[index]
  const temperature = point?.tmin_c === null || point?.tmin_c === undefined
    ? null
    : point.tmin_c + district.delta_termico_c + scenarioOffset(district, index, scenario)
  const probability = point?.prob_helada_pct
  if ((probability === null || probability === undefined) && temperature === null) return district.nivel_riesgo_actual
  return frostRiskLevel(probability, temperature)
}

function colorForDistrict(variable: WeatherVariable, value: number | null) {
  if (value === null || !Number.isFinite(value)) return '#64748b'
  const [red, green, blue] = interpolateColor(variable, value)
  return `rgb(${red}, ${green}, ${blue})`
}

function DistrictLayer({
  collection,
  districts,
  stations,
  variable,
  timelineIndex,
  riskFilter,
  selectedKey,
  showFogasa,
  enabled,
  scenario,
  onSelect,
  onHover,
}: {
  collection: DistrictCollection
  districts: Map<string, MapDistrict>
  stations: MapStation[]
  variable: WeatherVariable
  scenario: ThermalScenario
  timelineIndex: number
  riskFilter: RiskLevel
  selectedKey: string | null
  showFogasa: boolean
  enabled: boolean
  onSelect: (key: string) => void
  onHover: (district: MapDistrict | null) => void
}) {
  const style = useCallback((feature?: Feature<Geometry, DistrictProperties>): PathOptions => {
    if (!feature) return {}
    const district = getFeatureDistrict(feature as DistrictFeature, districts)
    const key = district ? districtKey(district.provincia_norm, district.distrito_norm) : ''
    const selected = key !== '' && key === selectedKey
    const isEligible = showFogasa && district?.alerta_fogasa_sac === true
    const matchesRisk = riskFilter === 'TODOS' || (district && riskAt(district, stations, timelineIndex, scenario) === riskFilter)
    const value = valueForDistrict(district, stations, timelineIndex, variable, scenario)
    return {
      color: isEligible ? '#fbbf24' : selected ? '#f8fafc' : 'rgba(255,255,255,0.28)',
      weight: isEligible || selected ? 1.8 : 0.8,
      opacity: matchesRisk ? 1 : 0.28,
      fillColor: colorForDistrict(variable, value),
      fillOpacity: matchesRisk ? (enabled ? 0.025 : 0.26) : 0.01,
    }
  }, [districts, enabled, riskFilter, scenario, selectedKey, showFogasa, stations, timelineIndex, variable])

  const onEachFeature = useCallback((feature: DistrictFeature, layer: Layer) => {
    const district = getFeatureDistrict(feature, districts)
    const title = escapeHtml(`${feature.properties.distrito_norm} · ${feature.properties.provincia_norm}`)
    const currentTmin = valueForDistrict(district, stations, timelineIndex, 'temperature', scenario)
    layer.bindTooltip(
      `<strong>${title}</strong>${feature.properties.geometria_fallback ? '<br>Punto poblado referencial; no representa el límite distrital.' : ''}<br>Tmin ajustada${scenario === 'centroide' ? '' : ` (${scenario === 'fondo_valle' ? 'fondo de valle' : 'ladera media'})`}: ${currentTmin === null ? '—' : `${numberFormat.format(currentTmin)} °C`}`,
      { sticky: true, className: 'weather-map-tooltip' },
    )
    layer.on({
      click: () => onSelect(districtKey(feature.properties.provincia_norm, feature.properties.distrito_norm)),
      mouseover: () => {
        if (layer instanceof L.Path) layer.setStyle({ color: '#f8fafc', weight: 1.6 })
        onHover(district ?? null)
      },
      mouseout: () => {
        if (layer instanceof L.Path) layer.setStyle(style(feature))
        onHover(null)
      },
    })
  }, [districts, onHover, onSelect, scenario, stations, style, timelineIndex])

  const pointToLayer = useCallback((feature: DistrictFeature, latlng: L.LatLng) => {
    const district = getFeatureDistrict(feature, districts)
    const isEligible = showFogasa && district?.alerta_fogasa_sac === true
    const matchesRisk = riskFilter === 'TODOS' || (district && riskAt(district, stations, timelineIndex, scenario) === riskFilter)
    return L.circleMarker(latlng, {
      radius: 4,
      color: isEligible ? '#fbbf24' : 'rgba(255,255,255,0.65)',
      weight: 1,
      fillColor: '#64748b',
      fillOpacity: matchesRisk ? 0.9 : 0.2,
    })
  }, [districts, riskFilter, scenario, showFogasa, stations, timelineIndex])

  if (!enabled) return null
  return <GeoJSON data={collection} style={style} onEachFeature={onEachFeature} pointToLayer={pointToLayer} />
}

function MapCursor({ onChange }: { onChange: (position: CursorPosition | null) => void }) {
  useMapEvents({
    mousemove: (event) => onChange({ lat: event.latlng.lat, lon: event.latlng.lng }),
    mouseout: () => onChange(null),
  })
  return null
}

function MapControls({ bounds }: { bounds: L.LatLngBounds }) {
  const map = useMap()
  return (
    <div className="map-control-toolbar absolute bottom-[15rem] left-3 z-[1000] flex overflow-hidden rounded-xl border border-border bg-surface text-secondary">
      <button type="button" className="map-control-button" aria-label="Acercar" onClick={() => map.zoomIn()}>
        <Plus className="h-4 w-4" />
      </button>
      <button type="button" className="map-control-button" aria-label="Alejar" onClick={() => map.zoomOut()}>
        <Minus className="h-4 w-4" />
      </button>
      <button type="button" className="map-control-button" aria-label="Centrar Ayacucho" onClick={() => map.fitBounds(bounds, { padding: [24, 24] })}>
        <LocateFixed className="h-4 w-4" />
      </button>
    </div>
  )
}

function MapViewport({
  feature,
  province,
  collection,
  station,
}: {
  feature: DistrictFeature | undefined
  province: string | null
  collection: DistrictCollection
  station: MapStation | null
}) {
  const map = useMap()
  useEffect(() => {
    if (province) {
      const provinceFeatures = collection.features.filter((item) => item.properties.provincia_norm === province)
      const bounds = L.geoJSON(provinceFeatures).getBounds()
      if (bounds.isValid()) map.flyToBounds(bounds, { padding: [36, 36], maxZoom: 9, duration: 0.7 })
    } else if (feature) {
      const bounds = L.geoJSON(feature).getBounds()
      if (bounds.isValid()) map.flyToBounds(bounds, { padding: [36, 36], maxZoom: 10, duration: 0.7 })
    } else if (station) {
      map.flyTo([station.lat, station.lon], 10, { duration: 0.7 })
    }
  }, [collection, feature, map, province, station])
  return null
}

function GlassPanel({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div className={`map-glass rounded-xl border text-content ${className}`}>
      {children}
    </div>
  )
}

function CheckControl({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: (value: boolean) => void
  label: string
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-xs text-[color:var(--map-text)]">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="h-4 w-4 accent-cyan-400"
      />
      {label}
    </label>
  )
}

function formatNumber(value: number | null | undefined, unit = '') {
  return value === null || value === undefined || !Number.isFinite(value)
    ? 'Sin dato'
    : `${numberFormat.format(value)}${unit ? ` ${unit}` : ''}`
}

function DistrictChart({
  district,
  station,
  timeline,
}: {
  district: MapDistrict
  station: MapStation | undefined
  timeline: MapTimelineStep[]
}) {
  const chartData = timeline.map((step) => {
    const point = station?.serie_10d[step.index]
    return {
      label: step.etiqueta,
      tmin: point?.tmin_c === null || point?.tmin_c === undefined ? null : point.tmin_c + district.delta_termico_c,
      frost: point?.prob_helada_pct ?? null,
    }
  })
  return (
    <div className="h-44" aria-label="Serie temporal de temperatura mínima y probabilidad de helada">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={chartData} margin={{ top: 8, right: 8, bottom: 0, left: -22 }}>
          <CartesianGrid stroke="rgba(148,163,184,0.18)" strokeDasharray="3 3" />
          <XAxis dataKey="label" tick={{ fontSize: 9, fill: '#94a3b8' }} interval="preserveStartEnd" />
          <YAxis yAxisId="tmin" tick={{ fontSize: 9, fill: '#94a3b8' }} />
          <YAxis yAxisId="frost" orientation="right" domain={[0, 100]} tick={{ fontSize: 9, fill: '#94a3b8' }} />
          <Tooltip contentStyle={{ background: '#0f172a', border: '1px solid #334155', borderRadius: 10, color: '#e2e8f0' }} />
          <Line yAxisId="tmin" dataKey="tmin" name="Tmin (°C)" stroke="#38bdf8" strokeWidth={2} dot={false} connectNulls />
          <Line yAxisId="frost" dataKey="frost" name="Helada (%)" stroke="#fb7185" strokeWidth={2} dot={false} connectNulls />
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}

function DistrictDrawer({
  district,
  station,
  timeline,
  onClose,
}: {
  district: MapDistrict
  station: MapStation | undefined
  timeline: MapTimelineStep[]
  onClose: () => void
}) {
  const predictionLink = `/predictivo?distrito=${encodeURIComponent(district.distrito_norm)}`
  return (
    <aside className="map-drawer absolute inset-y-0 right-0 z-[1002] w-full overflow-y-auto border-l border-white/10 bg-slate-950/95 p-4 text-slate-100 sm:w-[390px]">
      <div className="mb-5 flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-cyan-700">Diagnóstico distrital</p>
          <h2 className="mt-1 text-xl font-bold">{district.distrito_norm}</h2>
          <p className="mt-1 text-xs text-slate-400">{district.provincia_norm} · {district.estacion_nombre ?? 'Sin estación de referencia'}</p>
        </div>
        <button type="button" className="rounded-lg p-2 text-slate-400 hover:bg-white/10 hover:text-white" onClick={onClose} aria-label="Cerrar diagnóstico">
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="mb-4 flex flex-wrap gap-2">
        <span className="rounded-full border border-amber-400/20 bg-amber-400/10 px-2.5 py-1 text-[11px] font-semibold text-amber-300">CAP 1.2 · OASIS</span>
        <span className="rounded-full border border-cyan-400/20 bg-cyan-400/10 px-2.5 py-1 text-[11px] font-semibold text-cyan-300">Serie observada · 7 días</span>
        {district.alerta_fogasa_sac && <span className="rounded-full border border-yellow-400/20 bg-yellow-400/10 px-2.5 py-1 text-[11px] font-semibold text-yellow-300" title="Indicativo: el Seguro Agrícola Catastrófico exige evaluación de daños en campo">Posible elegibilidad FOGASA / SAC</span>}
      </div>
      <p className="mb-4 rounded-xl border border-white/10 bg-white/[0.04] p-3 text-sm text-slate-300">{district.cap_evento}</p>
      <section className="mb-5">
        <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold"><Activity className="h-4 w-4 text-cyan-700" /> Tiempo y riesgo</h3>
        <div className="grid grid-cols-2 gap-2">
          <Metric label="Tmin actual ajustada" value={district.tmin_actual_c} unit="°C" />
          <Metric label="Prob. helada +24h" value={district.probabilidad_helada_24h_pct} unit="%" />
          <Metric label="Tmin +24h ajustada" value={district.tmin_pronosticada_24h_c} unit="°C" />
          <Metric label="Gradiente altitudinal" value={district.delta_termico_c} unit="°C" />
        </div>
        <p className="mt-2 text-[11px] leading-4 text-slate-400">Ajuste térmico estimado respecto a la estación de referencia; gradiente andino −0.65 °C/100 m + downscaling DEM 30 m.</p>
        <div className="mt-3"><DistrictChart district={district} station={station} timeline={timeline} /></div>
      </section>
      {(district.fondo_valle || district.ladera_media || district.pronostico_topografico) && (
        <section className="mb-5">
          <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
            <Layers3 className="h-4 w-4 text-cyan-400" /> Downscaling Topográfico 30 m (DEM)
          </h3>
          <div className="grid grid-cols-2 gap-2">
            {district.fondo_valle && (
              <div className="rounded-xl border border-cyan-500/25 bg-cyan-500/[0.06] p-2.5">
                <p className="text-[11px] font-bold uppercase tracking-wider text-cyan-300">Fondo de valle (P10)</p>
                <p className="mt-1 text-lg font-bold tabular-nums text-white">
                  {formatNumber(district.fondo_valle.pronostico?.['+1d']?.tmin_estimada_c ?? null, '°C')}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Alt: {formatNumber(district.fondo_valle.altitud_valle_p10_m ?? null, 'm')} · ΔCAD:{' '}
                  {formatNumber(district.fondo_valle.pronostico?.['+1d']?.anomalia_topografica_cad_c ?? null, '°C')}
                </p>
                {district.fondo_valle.pronostico?.['+1d']?.tipo_helada && (
                  <p className="mt-1 text-[11px] font-semibold text-amber-300">
                    {district.fondo_valle.pronostico['+1d'].tipo_helada.replace('_', ' ')} · Tw{' '}
                    {formatNumber(district.fondo_valle.pronostico['+1d'].temp_bulbo_humedo_c, '°C')}
                  </p>
                )}
              </div>
            )}
            {district.ladera_media && (
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] p-2.5">
                <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">Ladera media (P85)</p>
                <p className="mt-1 text-lg font-bold tabular-nums text-white">
                  {formatNumber(district.ladera_media.pronostico?.['+1d']?.tmin_estimada_c ?? null, '°C')}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Alt: {formatNumber(district.ladera_media.altitud_ladera_p85_m ?? null, 'm')} · ΔTPI:{' '}
                  {formatNumber(district.ladera_media.pronostico?.['+1d']?.anomalia_topografica_cad_c ?? null, '°C')}
                </p>
                {district.ladera_media.pronostico?.['+1d']?.tipo_helada && (
                  <p className="mt-1 text-[11px] font-semibold text-emerald-300">
                    {district.ladera_media.pronostico['+1d'].tipo_helada.replace('_', ' ')} · Tw{' '}
                    {formatNumber(district.ladera_media.pronostico['+1d'].temp_bulbo_humedo_c, '°C')}
                  </p>
                )}
              </div>
            )}
          </div>
          <p className="mt-2 text-[11px] leading-4 text-slate-400">
            TPI 2500 m: <strong className="text-slate-200">{formatNumber(district.tpi_2500_m ?? null, 'm')}</strong> · Índice CAD:{' '}
            <strong className="text-slate-200">{formatNumber(district.cad_index ?? null, '')}</strong>
          </p>
        </section>
      )}
      <section className="mb-5">
        <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold"><Wheat className="h-4 w-4 text-emerald-300" /> Exposición agrícola (historial DRA)</h3>
        {district.datos_dra_disponibles ? (
          <>
            <div className="grid grid-cols-2 gap-2">
              <Metric label="Sembrado promedio por campaña" value={district.sup_sembrada_prom_ha} unit="ha" />
              <Metric label="Exposición estimada" value={district.sup_en_riesgo_ha} unit="ha" />
            </div>
            <p className="mt-2 text-xs leading-5 text-slate-400">
              Datos DRA hasta la campaña {district.ultima_campana_dra ?? '—'} (superficie total, sin desglose por cultivo).
              Pérdida promedio: {formatNumber(district.pct_perdida_prom, '%')}. La exposición es el área promedio × la probabilidad de pérdida de campaña.
            </p>
          </>
        ) : (
          <p className="text-xs text-slate-400">La DRA no registra campañas para este distrito.</p>
        )}
      </section>
      <section className="mb-5">
        <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold"><ShieldAlert className="h-4 w-4 text-amber-300" /> Acción recomendada</h3>
        <div className="rounded-xl border border-white/10 bg-white/[0.04] p-3">
          <p className="text-sm leading-5 text-slate-300">{district.accion_recomendada}</p>
          <ol className="mt-3 space-y-2 text-xs leading-5 text-slate-400">
            {district.protocolo_finca.map(({ ventana, accion }) => <li key={ventana}><strong className="text-slate-200">{ventana}:</strong> {accion}</li>)}
          </ol>
        </div>
      </section>
      <Link to={predictionLink} className="flex min-h-10 items-center justify-center gap-2 rounded-xl bg-cyan-600 px-4 py-2 text-sm font-bold text-slate-950 transition hover:bg-cyan-500">
        <Thermometer className="h-4 w-4" /> Ver predicción de 72 horas del distrito
      </Link>
    </aside>
  )
}

function StationDrawer({ station, onClose }: { station: MapStation; onClose: () => void }) {
  return (
    <aside className="map-drawer absolute inset-y-0 right-0 z-[1002] w-full overflow-y-auto border-l p-4 sm:w-[390px]">
      <div className="mb-5 flex items-start justify-between gap-3">
        <div>
          <p className="map-drawer-eyebrow">Estación SENAMHI</p>
          <h2 className="map-drawer-title">{station.nombre}</h2>
          <p className="map-drawer-location">{station.distrito}, {station.provincia} · {station.altitud_msnm} m s. n. m.</p>
        </div>
        <button type="button" className="map-drawer-close" onClick={onClose} aria-label="Cerrar estación"><X className="h-5 w-5" /></button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Metric label="Tmin observada" value={station.tmin_actual_c} unit="°C" tone="temperature" />
        <Metric label="Tmax observada" value={station.tmax_actual_c} unit="°C" tone="temperature" />
        <Metric label="Precipitación 24h" value={station.pp_24h_mm} unit="mm" tone="precipitation" />
        <Metric label="Humedad relativa" value={station.hr_actual_pct} unit="%" tone="humidity" />
        <Metric label="SPI-3" value={station.spi3} unit="" tone="drought" />
        <Metric label="Días secos" value={station.dias_secos_consecutivos} unit="d" tone="risk" />
      </div>
      <OfficialSourceNote station={station} />
      <h3 className="map-drawer-section-title"><Snowflake aria-hidden="true" /> Pronóstico de heladas (Conformal P10–P90)</h3>
      <div className="space-y-2">
        {(['+1d', '+2d', '+3d'] as const).map((horizon) => {
          const item = station.pronostico[horizon]
          const hasBand = item.tmin_p10_c !== null && item.tmin_p10_c !== undefined && item.tmin_p90_c !== null && item.tmin_p90_c !== undefined
          return (
            <div key={horizon} className="map-forecast-row flex-wrap gap-y-1">
              <span className="map-forecast-day">{horizon}</span>
              <span className="map-forecast-values">
                {formatNumber(item.tmin_estimada_c, '°C')}
                {hasBand ? ` [${formatNumber(item.tmin_p10_c ?? null, '')}..${formatNumber(item.tmin_p90_c ?? null, '°C')}]` : ''}
                {' · '}
                {formatNumber(item.probabilidad_helada_pct, '%')}
              </span>
              <span className={`map-risk-chip map-risk-chip-${item.nivel_riesgo.toLowerCase()}`}>{item.nivel_riesgo}</span>
              {item.temp_bulbo_humedo_c !== null && item.temp_bulbo_humedo_c !== undefined && (
                <span className="w-full text-[11px] text-slate-400">
                  Bulbo húmedo Tw: {formatNumber(item.temp_bulbo_humedo_c, '°C')}
                  {item.tipo_helada ? ` · ${item.tipo_helada.replace('_', ' ')}` : ''}
                </span>
              )}
            </div>
          )
        })}
      </div>
    </aside>
  )
}

function Metric({
  label,
  value,
  unit,
  tone = 'temperature',
}: {
  label: string
  value: number | null
  unit: string
  tone?: 'temperature' | 'precipitation' | 'humidity' | 'drought' | 'risk'
}) {
  return (
    <div className={`map-drawer-metric map-drawer-metric-${tone}`}>
      <p className="map-drawer-metric-label">{label}</p>
      <p className="map-drawer-metric-value">{formatNumber(value, unit)}</p>
    </div>
  )
}

function colorGradient(variable: WeatherVariable) {
  const stops = colorStops[variable]
  return `linear-gradient(90deg, ${stops.map(([, color], index) => `${color} ${(index / (stops.length - 1)) * 100}%`).join(', ')})`
}

function activeRange(samples: RasterSample[], variable: WeatherVariable): [number, number] {
  if (samples.length === 0) return fieldDomains[variable]
  const values = samples.map((sample) => sample.value)
  return [Math.min(...values), Math.max(...values)]
}

export default function Mapa() {
  const [searchParams] = useSearchParams()
  const [data, setData] = useState<MapResponse | null>(null)
  const [geoData, setGeoData] = useState<DistrictCollection | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [variable, setVariable] = useState<WeatherVariable>('temperature')
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  )
  const [basemap, setBasemap] = useState<Basemap>(theme)
  const [timelineIndex, setTimelineIndex] = useState(OBSERVED_INDEX)
  const [playing, setPlaying] = useState(false)
  const [controlsOpen, setControlsOpen] = useState(() => !window.matchMedia('(max-width: 1100px)').matches)
  const [fieldEnabled, setFieldEnabled] = useState(true)
  const [districtsVisible, setDistrictsVisible] = useState(true)
  const [stationsVisible, setStationsVisible] = useState(true)
  const [fogasaVisible, setFogasaVisible] = useState(false)
  const [scenario, setScenario] = useState<ThermalScenario>('centroide')
  const [loadedAt] = useState(() => Date.now())
  const [riskFilter, setRiskFilter] = useState<RiskLevel>('TODOS')
  const [search, setSearch] = useState('')
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [selectedStationId, setSelectedStationId] = useState<string | null>(null)
  const [selectedProvince, setSelectedProvince] = useState<string | null>(null)
  const [cursor, setCursor] = useState<CursorPosition | null>(null)
  const [hoveredDistrict, setHoveredDistrict] = useState<MapDistrict | null>(null)

  useEffect(() => {
    const observer = new MutationObserver(() => {
      const nextTheme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
      setTheme(nextTheme)
      setBasemap(nextTheme)
    })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  const fetchMapData = useCallback(async () => {
    const [mapResponse, geometryResponse] = await Promise.all([
      intelligenceApi.getMapa(),
      fetch('/geo/ayacucho_distritos.geojson'),
    ])
    if (!geometryResponse.ok) throw new Error(`No se pudo cargar el GeoJSON (HTTP ${geometryResponse.status}).`)
    const geometry = (await geometryResponse.json()) as DistrictCollection
    if (!Array.isArray(geometry.features) || geometry.features.length === 0) {
      throw new Error('El GeoJSON de Ayacucho no contiene distritos.')
    }
    if (mapResponse.timeline_steps.length !== 10 || mapResponse.estaciones.some((station) => station.serie_10d.length !== 10)) {
      throw new Error('La API no entregó la serie temporal compacta de 10 pasos requerida para el visor.')
    }
    if (!Array.isArray(mapResponse.distritos_riesgo) || mapResponse.distritos_riesgo.length === 0) {
      throw new Error('La API no entregó distritos para el visor.')
    }
    const uniqueDistrictKeys = new Set(
      mapResponse.distritos_riesgo.map((district) =>
        districtKey(district.provincia_norm, district.distrito_norm),
      ),
    )
    if (uniqueDistrictKeys.size !== mapResponse.distritos_riesgo.length) {
      throw new Error('La API entregó distritos duplicados; no es posible construir el visor de manera segura.')
    }
    return { mapResponse, geometry }
  }, [])

  useEffect(() => {
    let active = true
    void fetchMapData()
      .then(({ mapResponse, geometry }) => {
        if (!active) return
        setData(mapResponse)
        setGeoData(geometry)
        setTimelineIndex(OBSERVED_INDEX)
        setError(null)
      })
      .catch((cause: unknown) => {
        if (!active) return
        // El detalle técnico va a la consola; el usuario recibe un mensaje accionable.
        console.error('No se pudo cargar el visor geoespacial.', cause)
        setError('No se pudieron cargar los datos del mapa. Revise su conexión e intente de nuevo.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [fetchMapData, reloadToken])

  const districts = useMemo(() => {
    const index = new Map<string, MapDistrict>()
    for (const district of data?.distritos_riesgo ?? []) {
      index.set(districtKey(district.provincia_norm, district.distrito_norm), district)
    }
    return index
  }, [data])
  const bounds = useMemo(() => geoData ? getPolygonBounds(geoData) : null, [geoData])
  const timeline = data?.timeline_steps ?? []
  const selectedDistrict = selectedKey ? districts.get(selectedKey) ?? null : null
  const selectedStation = selectedStationId ? data?.estaciones.find((station) => station.estacion_id === selectedStationId) ?? null : null
  const selectedFeature = selectedKey
    ? geoData?.features.find((feature) => districtKey(feature.properties.provincia_norm, feature.properties.distrito_norm) === selectedKey)
    : undefined
  const activeStep = timeline[timelineIndex]
  // ISO/IEC 25010:2023 (seguridad: advertencia de peligro / fallo seguro): no presentar como
  // vigentes observaciones con más de 48 h de antigüedad.
  const staleInfo = useMemo(() => {
    const dates = (data?.estaciones ?? [])
      .map((station) => station.fecha_obs)
      .filter((value): value is string => Boolean(value))
      .sort()
    const latest = dates.at(-1)
    if (!latest) return { stale: true, latest: null as string | null, ageDays: null as number | null }
    const ageDays = Math.floor((loadedAt - new Date(`${latest}T12:00:00-05:00`).getTime()) / 86_400_000)
    return { stale: ageDays > 2, latest, ageDays }
  }, [data, loadedAt])
  const activeSamples = useMemo(
    () => data ? getSamples(data.estaciones, timelineIndex, variable) : [],
    [data, timelineIndex, variable],
  )
  const displayedRange = activeRange(activeSamples, variable)

  const results = useMemo(() => {
    const query = search.trim().toLocaleUpperCase('es-PE')
    if (!query || !geoData) return { features: [] as DistrictFeature[], provinces: [] as string[] }
    const features = geoData.features.filter((feature) =>
      `${feature.properties.distrito_norm} ${feature.properties.provincia_norm}`.toLocaleUpperCase('es-PE').includes(query),
    ).slice(0, 5)
    const provinces = [...new Set(geoData.features
      .map((feature) => feature.properties.provincia_norm)
      .filter((province) => province.toLocaleUpperCase('es-PE').includes(query)))].slice(0, 3)
    return { features, provinces }
  }, [geoData, search])

  const riskCounts = useMemo<RiskCounts>(() => {
    const counts: RiskCounts = emptyRiskCounts()
    for (const district of data?.distritos_riesgo ?? []) counts[riskAt(district, data?.estaciones ?? [], timelineIndex, scenario)] += 1
    return counts
  }, [data, scenario, timelineIndex])

  const chooseFeature = (feature: DistrictFeature) => {
    const key = districtKey(feature.properties.provincia_norm, feature.properties.distrito_norm)
    setSelectedKey(key)
    setSelectedStationId(null)
    setSelectedProvince(null)
    setSearch(`${feature.properties.distrito_norm} — ${feature.properties.provincia_norm}`)
  }
  const chooseProvince = (province: string) => {
    setSelectedKey(null)
    setSelectedStationId(null)
    setSelectedProvince(province)
    setSearch(province)
  }
  useEffect(() => {
    if (!data || !geoData) return
    const stationId = searchParams.get('estacion')
    if (stationId) {
      const station = data.estaciones.find((item) => item.estacion_id === stationId)
      if (station) {
        setSelectedStationId(station.estacion_id)
        setSelectedKey(null)
        setSelectedProvince(null)
        setSearch(station.nombre)
      }
      return
    }
    const districtName = searchParams.get('distrito')
    if (!districtName) return
    const provinceName = searchParams.get('provincia')
    const feature = geoData.features.find((item) =>
      item.properties.distrito_norm.localeCompare(districtName, 'es-PE', { sensitivity: 'base' }) === 0
      && (!provinceName || item.properties.provincia_norm.localeCompare(provinceName, 'es-PE', { sensitivity: 'base' }) === 0),
    )
    if (feature) chooseFeature(feature)
  }, [data, geoData, searchParams])
  const closeDrawer = () => {
    setSelectedKey(null)
    setSelectedStationId(null)
    setSelectedProvince(null)
  }

  useEffect(() => {
    if (!playing) return
    const timer = window.setInterval(() => setTimelineIndex((index) => (index + 1) % 10), 1200)
    return () => window.clearInterval(timer)
  }, [playing])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target
      const isTyping = target instanceof HTMLElement
        && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
      if (isTyping || event.altKey || event.ctrlKey || event.metaKey) return
      if (event.code === 'Space') {
        event.preventDefault()
        setPlaying((value) => !value)
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        setTimelineIndex((index) => Math.max(0, index - 1))
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        setTimelineIndex((index) => Math.min(9, index + 1))
      } else if (event.key === 'Escape') {
        closeDrawer()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  if (loading && !data) {
    return <div className="flex h-full items-center justify-center bg-app text-sm text-secondary" aria-busy="true"><Activity className="mr-3 h-5 w-5 animate-pulse text-primary" />Cargando capas y datos de Ayacucho…</div>
  }
  if (error || !data || !geoData || !bounds) {
    return (
      <div className="flex h-full items-center justify-center bg-app p-4 text-content">
        <GlassPanel className="max-w-lg p-6">
          <h1 className="text-lg font-bold">No se pudo cargar el visor</h1>
          <p className="mt-2 text-sm text-slate-400">{error ?? 'No se recibió la información del mapa.'}</p>
          <button type="button" className="mt-4 rounded-xl bg-cyan-600 px-4 py-2 text-sm font-bold text-slate-950" onClick={() => { setError(null); setLoading(true); setReloadToken((token) => token + 1) }}>Reintentar</button>
        </GlassPanel>
      </div>
    )
  }

  const variableInfo = mapVariables.find((item) => item.id === variable) ?? mapVariables[0]
  const VariableIcon = variableInfo.icon
  const currentDate = activeStep?.fecha ?? ''
  const formattedDate = currentDate
    ? new Intl.DateTimeFormat('es-PE', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'America/Lima' }).format(new Date(`${currentDate}T12:00:00`))
    : 'Fecha sin dato'
  // Atribución exigida por cada proveedor (texto plano del campo `attribution`).
  const mapAttribution = basemaps[basemap].attribution.replace(/&copy;/g, '©')
  const quickSteps = [
    { index: 0, label: '-6d' },
    { index: 3, label: '-3d' },
    { index: OBSERVED_INDEX, label: 'Hoy' },
    { index: 7, label: '+24h' },
    { index: 8, label: '+48h' },
    { index: 9, label: '+72h' },
  ]

  return (
    <section className="weather-map-root relative h-full w-full select-none overflow-hidden bg-app text-content" aria-label="Mapa vivo de Ayacucho">
      <style>{`
        .weather-station-icon { background: transparent; border: 0; overflow: visible; }
        .station-marker { position: relative; display: grid; width: 30px; height: 30px; place-items: center; border-radius: 9999px; background: color-mix(in srgb, var(--station-color) 28%, transparent); border: 1px solid color-mix(in srgb, var(--station-color) 70%, transparent); }
        .station-marker-alert::before { content: ''; position: absolute; inset: -5px; border: 1px solid var(--station-color); border-radius: 9999px; animation: station-pulse 1.8s ease-out infinite; }
        @keyframes station-pulse { 0% { transform: scale(.65); opacity: .8; } 100% { transform: scale(1.45); opacity: 0; } }
        .station-marker-label { position: absolute; top: 50%; left: 36px; transform: translateY(-50%); padding: 2px 7px; border: 1px solid var(--map-border); border-radius: 9999px; background: var(--map-panel); color: var(--map-text); font-size: 10px; font-weight: 600; line-height: 1.2; white-space: nowrap; pointer-events: none; }
        .weather-map-tooltip { background: var(--map-panel); border: 1px solid var(--map-border); border-radius: 10px; color: var(--map-text); }
        .weather-map-tooltip::before { border-top-color: var(--map-panel); }
        @media (max-height: 700px) { .weather-controls-panel { max-height: calc(100vh - 13rem); } }
        .map-control-button { display: grid; height: 34px; width: 36px; place-items: center; color: var(--text-secondary); transition: background .15s ease; }
        .map-control-button + .map-control-button { border-left: 1px solid var(--map-border); }
        .map-control-button:hover { background: var(--bg-elevated); }
        .weather-map-root .leaflet-control-attribution { bottom: 7rem; }
        .weather-map-root .leaflet-control-scale { margin-bottom: 15rem; margin-right: .75rem; }
        .weather-map-root .leaflet-control-scale-line { background: var(--map-panel); color: var(--map-text); border-color: var(--map-text); font-size: 11px; }
        @media (max-width: 640px) {
          .weather-controls-panel { max-height: 38vh; }
          .map-search-toolbar { top: 3.5rem; left: .75rem; right: .75rem; width: auto; }
          .map-control-toolbar { bottom: 13rem; }
        }
      `}</style>
      <MapContainer
        center={[-13.85, -74.25]}
        zoom={8}
        minZoom={6}
        maxZoom={18}
        zoomControl={false}
        attributionControl={false}
        scrollWheelZoom
        className="h-full w-full bg-app"
      >
        <TileLayer
          url={basemaps[basemap].url}
          attribution={basemaps[basemap].attribution}
          maxZoom={basemaps[basemap].maxZoom}
          eventHandlers={{ tileerror: () => { if (basemap !== theme) setBasemap(theme) } }}
        />
        {basemaps[basemap].referenceUrl && (
          <TileLayer
            url={basemaps[basemap].referenceUrl}
            attribution=""
            maxZoom={basemaps[basemap].maxZoom}
            zIndex={1}
          />
        )}
        <WeatherRasterLayer
          bounds={bounds}
          collection={geoData}
          stations={data.estaciones}
          variable={variable}
          timelineIndex={timelineIndex}
          enabled={fieldEnabled}
        />
        <DistrictLayer
          collection={geoData}
          districts={districts}
          stations={data.estaciones}
          variable={variable}
          scenario={scenario}
          timelineIndex={timelineIndex}
          riskFilter={riskFilter}
          selectedKey={selectedKey}
          showFogasa={fogasaVisible}
          enabled={districtsVisible}
          onSelect={(key) => {
            setSelectedKey(key)
            setSelectedStationId(null)
            setSelectedProvince(null)
          }}
          onHover={setHoveredDistrict}
        />
        {stationsVisible && data.estaciones.map((station) => (
          <Marker
            key={station.estacion_id}
            position={[station.lat, station.lon]}
            icon={stationIcon(station.nivel_riesgo_actual, station.nombre)}
            eventHandlers={{
              click: () => {
                setSelectedStationId(station.estacion_id)
                setSelectedKey(null)
                setSelectedProvince(null)
              },
            }}
          />
        ))}
        <MapCursor onChange={setCursor} />
        <MapViewport feature={selectedFeature} province={selectedProvince} collection={geoData} station={selectedStation} />
        <MapControls bounds={bounds} />
        {/* Barra de escala métrica (buena práctica cartográfica, ISO 19117). */}
        <ScaleControl position="bottomright" imperial={false} />
      </MapContainer>

      <div className={`absolute left-3 top-3 w-80 max-w-[calc(100vw-1.5rem)] ${controlsOpen ? 'z-[1003]' : 'z-[1000]'}`}>
        {controlsOpen ? (
          <GlassPanel className="weather-controls-panel max-h-[calc(100vh-15rem)] overflow-y-auto p-4">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-cyan-300">Visor agrometeorológico · Ayacucho</p>
                <h1 className="mt-1 text-sm font-bold">Mapa vivo de Ayacucho</h1>
                <p className="mt-1 text-[11px] leading-4 text-muted">
                  {data.modelo_version ?? 'Hybrid-MOS-Regional-v2'} · {data.topografia_disponible ? 'DEM 30 m (TPI/CAD)' : 'IDW altitudinal'}
                </p>
              </div>
              <button type="button" onClick={() => setControlsOpen(false)} className="rounded-lg p-2 text-slate-400 hover:bg-white/10 hover:text-white" aria-label="Contraer controles"><ChevronUp className="h-4 w-4" /></button>
            </div>
            <label className="mb-3 block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Cartografía base
              <select value={basemap} onChange={(event) => setBasemap(event.target.value as Basemap)} className="map-select mt-1 block h-9 w-full rounded-lg border border-border bg-surface px-2 text-xs font-medium normal-case tracking-normal text-content">
                {Object.entries(basemaps).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}
              </select>
            </label>
            <div className="mb-2 flex items-center justify-between">
              <h2 className="weather-field-title text-xs font-extrabold">Campo meteorológico</h2>
              <CheckControl checked={fieldEnabled} onChange={setFieldEnabled} label="Activar" />
            </div>
            <div className="space-y-1">
              {mapVariables.map(({ id, label, icon: Icon }) => (
                <label
                  key={id}
                  data-variable={id}
                  data-active={variable === id}
                  className="weather-variable-option flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs"
                >
                  <input type="radio" name="weather-variable" value={id} checked={variable === id} onChange={() => setVariable(id)} />
                  <Icon className="h-4 w-4" />
                  {label}
                  {id === 'drought' && <span className="ml-auto text-[11px] text-slate-400">último SPI-3</span>}
                </label>
              ))}
            </div>
            <div className="my-3 border-t border-white/10" />
            <h2 className="mb-2 flex items-center gap-2 text-xs font-bold"><Layers3 className="h-3.5 w-3.5 text-cyan-300" /> Capas geoespaciales</h2>
            <div className="space-y-2">
              <CheckControl checked={districtsVisible} onChange={setDistrictsVisible} label={`Límites distritales (${geoData.features.length})`} />
              <CheckControl checked={stationsVisible} onChange={setStationsVisible} label={`Estaciones SENAMHI (${data.estaciones.length})`} />
              <CheckControl checked={fogasaVisible} onChange={setFogasaVisible} label="Posible elegibilidad FOGASA / SAC" />
            </div>
            <div className="my-3 border-t border-white/10" />
            <h2 className="mb-2 text-xs font-bold">Escenario térmico (DEM 30 m)</h2>
            <div role="radiogroup" aria-label="Escenario térmico" className="grid grid-cols-3 gap-1 rounded-lg bg-white/5 p-1">
              {([
                ['centroide', 'Centroide'],
                ['fondo_valle', 'Fondo valle'],
                ['ladera_media', 'Ladera'],
              ] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={scenario === id}
                  onClick={() => setScenario(id)}
                  className={`rounded-md px-1.5 py-1 text-[11px] font-semibold transition ${scenario === id ? 'bg-cyan-400/15 text-cyan-200' : 'text-slate-400 hover:text-slate-200'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-[11px] leading-4 text-slate-400">
              {scenario === 'fondo_valle'
                ? 'Cota baja (P10), TPI cóncavo y drenaje de aire frío (CAD P90): inversión nocturna.'
                : scenario === 'ladera_media'
                  ? 'Cota de ladera cultivable (P85) con exposición convexa: cinturón térmico.'
                  : 'Altitud mediana del distrito con gradiente de −0.65 °C/100 m.'}
            </p>
            <div className="mt-4 border-t border-white/10 pt-3">
              <div className="mb-2 flex items-center justify-between text-[11px] text-slate-400">
                <span className="flex items-center gap-1.5 text-slate-300"><VariableIcon className="h-3.5 w-3.5 text-cyan-300" />{variableInfo.shortLabel} · {variableInfo.unit}</span>
                <span>{formatNumber(displayedRange[0])} — {formatNumber(displayedRange[1])}</span>
              </div>
              <div className="h-2 rounded-full" style={{ background: colorGradient(variable) }} />
              <p className="mt-2 text-[11px] leading-4 text-slate-400">
                {variable === 'drought' ? 'SPI-3 estático: última lectura disponible.' : `Interpolado desde ${data.estaciones.length} estaciones SENAMHI; menor precisión lejos de ellas.`}
              </p>
            </div>
          </GlassPanel>
        ) : (
          <button type="button" className="flex items-center gap-2 rounded-xl border border-white/10 bg-slate-950/90 px-3 py-2 text-xs font-semibold text-slate-200 shadow-xl backdrop-blur-md" onClick={() => setControlsOpen(true)}>
            <ChevronDown className="h-4 w-4 text-cyan-300" /> Controles
          </button>
        )}
      </div>

      <div className="map-search-toolbar absolute right-3 top-[4.5rem] z-[1000] flex w-[min(31rem,calc(100vw-1.5rem))] flex-col items-end gap-2 sm:top-3">
        <GlassPanel className="flex w-full items-center gap-2 rounded-full px-3 py-2">
          <Search className="h-4 w-4 shrink-0 text-cyan-300" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Buscar distrito o provincia…"
            className="min-w-0 flex-1 bg-transparent text-xs text-slate-100 outline-none placeholder:text-slate-400"
            aria-label="Buscar distrito o provincia"
          />
          {search && <button type="button" onClick={() => { setSearch(''); setSelectedProvince(null) }} aria-label="Limpiar búsqueda" className="text-slate-400 hover:text-white"><X className="h-4 w-4" /></button>}
        </GlassPanel>
        {(results.features.length > 0 || results.provinces.length > 0) && search.trim() && (
          <GlassPanel className="max-h-44 w-full overflow-auto p-2">
            {results.provinces.map((province) => <button key={`p-${province}`} type="button" className="block w-full rounded-lg px-2 py-1.5 text-left text-xs text-cyan-300 hover:bg-white/[0.06]" onClick={() => chooseProvince(province)}>Provincia · {province}</button>)}
            {results.features.map((feature) => <button key={districtKey(feature.properties.provincia_norm, feature.properties.distrito_norm)} type="button" className="block w-full rounded-lg px-2 py-1.5 text-left text-xs text-slate-300 hover:bg-white/[0.06]" onClick={() => chooseFeature(feature)}>{feature.properties.distrito_norm} · {feature.properties.provincia_norm}</button>)}
          </GlassPanel>
        )}
        <div className="flex max-w-full gap-1 overflow-x-auto rounded-full border border-white/10 bg-slate-950/90 p-1 text-[11px] shadow-xl backdrop-blur-md">
          {([
            ['TODOS', `Todos ${data.resumen_regional.total_distritos}`],
            ...RISK_LEVELS_DESC.map((level) => [level, `${riskSymbol(level)} ${riskShortLabel(level)} ${riskCounts[level]}`]),
          ] as Array<[RiskLevel, string]>).map(([level, label]) => (
            <button
              key={level}
              type="button"
              aria-pressed={riskFilter === level}
              onClick={() => setRiskFilter(level)}
              style={level !== 'TODOS' && riskFilter !== level ? { color: riskMapColor(level) } : undefined}
              className={`whitespace-nowrap rounded-full px-3 py-1.5 font-semibold transition ${riskFilter === level ? 'bg-cyan-500 text-slate-950' : 'text-slate-400 hover:bg-white/[0.08]'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* El HUD solo se muestra con el panel de control contraído: abierto, lo tapaba. */}
      <div className={`absolute bottom-[9.5rem] left-3 z-[1000] flex-col gap-2 ${controlsOpen ? 'hidden' : 'flex'}`}>
        <GlassPanel className="min-w-48 px-3 py-2">
          <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.18em] text-cyan-300"><Crosshair className="h-3 w-3" /> Telemetría HUD</p>
          <p className="mt-1 font-mono text-[11px] tabular-nums text-slate-200">{cursor ? `Lat ${cursor.lat.toFixed(4)} · Lon ${cursor.lon.toFixed(4)}` : 'Mueva el cursor sobre el mapa'}</p>
          <p className="mt-1 max-w-56 truncate text-[11px] text-slate-400">{hoveredDistrict ? `${hoveredDistrict.distrito_norm} · ${hoveredDistrict.provincia_norm}` : 'Distrito: —'}</p>
        </GlassPanel>
      </div>

      <GlassPanel className="absolute bottom-3 left-1/2 z-[1000] w-[min(60rem,calc(100%-1.5rem))] -translate-x-1/2 px-3 py-2.5 sm:px-4">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-mono text-xs font-bold tabular-nums text-slate-100">{formattedDate}</span>
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold tracking-wide ${activeStep?.es_pronostico ? 'bg-amber-400/10 text-amber-300' : 'bg-emerald-400/10 text-emerald-300'}`}>
                {activeStep?.es_pronostico ? 'PRONÓSTICO' : 'OBSERVADO'}
              </span>
              {activeStep?.mae_c !== null && activeStep?.mae_c !== undefined && <span className="text-[11px] text-slate-400">±{numberFormat.format(activeStep.mae_c)} °C</span>}
            </div>
            <p className="mt-0.5 text-[11px] text-slate-400">{activeStep?.etiqueta} · {activeStep?.es_pronostico ? 'Modelo meteorológico' : 'Observación de estación · procedencia en Datasets'}</p>
            <p className="mt-0.5 text-[11px] text-slate-400">Cartografía: {mapAttribution} · WGS 84 / Web Mercator (EPSG:3857)</p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button type="button" onClick={() => setTimelineIndex(OBSERVED_INDEX)} className="hidden rounded-lg px-2 py-1.5 text-[11px] font-semibold text-slate-400 hover:bg-white/10 sm:inline-flex" title="Volver a Hoy"><TimerReset className="mr-1 h-3.5 w-3.5" />Hoy</button>
            <button type="button" onClick={() => setPlaying((value) => !value)} className="grid h-9 w-9 place-items-center rounded-full bg-cyan-500 text-slate-950 transition hover:bg-cyan-400" aria-label={playing ? 'Pausar reproducción' : 'Iniciar reproducción'}>
              {playing ? <Pause className="h-4 w-4" /> : <Play className="ml-0.5 h-4 w-4" />}
            </button>
          </div>
        </div>
        <input
          type="range"
          min={0}
          max={9}
          step={1}
          value={timelineIndex}
          onChange={(event) => setTimelineIndex(Number(event.target.value))}
          className="mt-2 h-1.5 w-full cursor-pointer accent-cyan-400"
          aria-label="Paso temporal"
        />
        <div className="mt-1 flex justify-between gap-1">
          {quickSteps.map(({ index, label }) => (
            <button key={label} type="button" onClick={() => setTimelineIndex(index)} className={`rounded px-1 text-[11px] ${timelineIndex === index ? 'font-bold text-cyan-300' : 'text-slate-400 hover:text-slate-200'}`}>{label}</button>
          ))}
        </div>
      </GlassPanel>

      {selectedDistrict && <DistrictDrawer district={selectedDistrict} station={data.estaciones.find((station) => station.estacion_id === selectedDistrict.estacion_id)} timeline={timeline} onClose={closeDrawer} />}
      {selectedStation && <StationDrawer station={selectedStation} onClose={closeDrawer} />}

      <div className="map-dark-surface pointer-events-none absolute bottom-[9.5rem] right-3 z-[999] hidden items-center gap-1 rounded-full border border-white/10 bg-slate-950/85 px-3 py-1.5 text-[11px] text-slate-400 sm:flex">
        <Wind className="h-3 w-3" /> SPI-3 · ASIS / FAO-56
      </div>
      <div className="map-dark-surface pointer-events-none absolute bottom-[12rem] right-3 z-[999] hidden rounded-full border border-white/10 bg-slate-950/85 px-3 py-1.5 text-[11px] text-slate-400 sm:block">
        <MapPin className="mr-1 inline h-3 w-3" />IGN / OCHA ROLAC · 114 polígonos + 2 puntos referenciales
      </div>
      {data && staleInfo.stale && (
        <div role="status" aria-live="polite" className="absolute left-1/2 top-16 z-[1001] max-w-[92vw] -translate-x-1/2 rounded-lg border border-amber-300/40 bg-amber-950/95 px-3 py-2 text-xs font-semibold text-amber-100 shadow-xl">
          <span aria-hidden="true">⚠ </span>
          {staleInfo.latest
            ? `Datos observados desactualizados: última observación ${staleInfo.latest} (hace ${staleInfo.ageDays} días). Verifique la sincronización antes de decidir.`
            : 'Sin observaciones recientes de estaciones: el pronóstico no está respaldado por datos actuales.'}
        </div>
      )}
      {loading && data && <div className="absolute right-4 top-28 z-[1001] rounded-full border border-white/10 bg-slate-950/90 px-3 py-2 text-[11px] text-slate-300 shadow-md"><Activity className="mr-2 inline h-3 w-3 animate-pulse text-cyan-300" />Actualizando datos</div>}
    </section>
  )
}
