import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Circle,
  Layers3,
  MapPin,
  RefreshCw,
  Search,
  ShieldAlert,
  Thermometer,
  Wheat,
} from 'lucide-react'
import {
  Circle as LeafletCircle,
  GeoJSON,
  LayersControl,
  MapContainer,
  Marker,
  TileLayer,
  Tooltip as LeafletTooltip,
  useMap,
} from 'react-leaflet'
import L, { type Layer, type PathOptions } from 'leaflet'
import type { Feature, FeatureCollection, Geometry } from 'geojson'
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { PageHeader, Panel, StatusBadge } from '../components/ui'
import {
  intelligenceApi,
  type MapDistrict,
  type MapResponse,
  type MapStation,
} from '../services/intelligenceApi'
import 'leaflet/dist/leaflet.css'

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
type Theme = 'frost' | 'temperature' | 'water' | 'exposure'
type RiskLevel = 'TODOS' | 'ALTO' | 'MODERADO' | 'BAJO'

const themeLabels: Record<Theme, string> = {
  frost: 'Alerta de heladas',
  temperature: 'Temperatura observada',
  water: 'Estrés hídrico y sequía',
  exposure: 'Exposición agrícola',
}
const themeUnits: Record<Theme, string> = {
  frost: '% prob. de helada',
  temperature: '°C · Tmin observada',
  water: 'SPI-3 · días secos',
  exposure: 'ha en riesgo',
}
const levelColors: Record<string, string> = {
  ALTO: '#dc2626',
  MODERADO: '#f59e0b',
  BAJO: '#16a34a',
}
const numberFormat = new Intl.NumberFormat('es-PE', { maximumFractionDigits: 1 })

function districtKey(province: string, district: string) {
  return `${province.trim().toUpperCase()}|${district.trim().toUpperCase()}`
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

function riskColor(level: string) {
  return levelColors[level] ?? '#64748b'
}

function stationIcon(level: MapStation['nivel_riesgo_actual']) {
  const color = riskColor(level)
  return L.divIcon({
    className: 'station-div-icon',
    html: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="28" viewBox="0 0 24 28" aria-hidden="true"><path d="M12 27S21 17.4 21 10a9 9 0 1 0-18 0c0 7.4 9 17 9 17Z" fill="${color}" stroke="#fff" stroke-width="2"/><circle cx="12" cy="10" r="3" fill="#fff"/></svg>`,
    iconSize: [24, 28],
    iconAnchor: [12, 27],
  })
}

function districtReferenceIcon(color: string, selected: boolean) {
  const stroke = selected ? '#0f172a' : '#ffffff'
  return L.divIcon({
    className: 'district-reference-div-icon',
    html: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="7" fill="${color}" stroke="${stroke}" stroke-width="2"/><circle cx="9" cy="9" r="2" fill="#ffffff"/></svg>`,
    iconSize: [18, 18],
    iconAnchor: [9, 9],
  })
}

function themeColor(theme: Theme, district: MapDistrict | undefined, horizon: number): string {
  if (!district) return '#9ca3af'
  if (theme === 'frost') {
    return riskColor(getHorizonRisk(district, horizon))
  }
  if (theme === 'temperature') {
    const tmin = district.tmin_actual_c
    if (tmin === null) return '#9ca3af'
    if (tmin <= 0) return '#b91c1c'
    if (tmin <= 3) return '#f97316'
    if (tmin <= 6) return '#facc15'
    return '#22c55e'
  }
  if (theme === 'water') {
    if (district.nivel_estres_hidrico === 'SEVERO') return '#7f1d1d'
    if (district.nivel_estres_hidrico === 'MODERADO') return '#dc2626'
    if (district.nivel_estres_hidrico === 'LEVE') return '#f59e0b'
    return '#22c55e'
  }
  const area = district.sup_en_riesgo_ha
  if (!district.datos_dra_disponibles) return '#9ca3af'
  if (area >= 1000) return '#7f1d1d'
  if (area >= 500) return '#dc2626'
  if (area >= 100) return '#f97316'
  if (area > 0) return '#facc15'
  return '#22c55e'
}

function getHorizonValue(district: MapDistrict, horizon: number) {
  if (horizon === 24) return district.probabilidad_helada_24h_pct
  if (horizon === 48) return district.probabilidad_helada_48h_pct
  return district.probabilidad_helada_72h_pct
}

function getHorizonRisk(district: MapDistrict, horizon: number) {
  const probability = getHorizonValue(district, horizon)
  if (probability >= 50) return 'ALTO'
  if (probability >= 25) return 'MODERADO'
  return 'BAJO'
}

function getFeatureDistrict(
  feature: DistrictFeature,
  districts: Map<string, MapDistrict>,
) {
  return districts.get(
    districtKey(feature.properties.provincia_norm, feature.properties.distrito_norm),
  )
}

function districtStyle(
  feature: DistrictFeature | undefined,
  districts: Map<string, MapDistrict>,
  theme: Theme,
  horizon: number,
  filter: RiskLevel,
  selectedKey: string | null,
): PathOptions {
  const district = feature ? getFeatureDistrict(feature, districts) : undefined
  const matchesFilter = filter === 'TODOS' || district?.nivel_riesgo_actual === filter
  return {
    color: selectedKey && district && districtKey(district.provincia_norm, district.distrito_norm) === selectedKey
      ? '#0f172a'
      : '#ffffff',
    weight: selectedKey && district && districtKey(district.provincia_norm, district.distrito_norm) === selectedKey
      ? 2.5
      : 0.8,
    fillColor: themeColor(theme, district, horizon),
    fillOpacity: matchesFilter ? 0.68 : 0.12,
  }
}

function MapViewport({
  district,
  station,
  feature,
}: {
  district: MapDistrict | null
  station: MapStation | null
  feature: DistrictFeature | undefined
}) {
  const map = useMap()

  useEffect(() => {
    if (feature) {
      const bounds = L.geoJSON(feature).getBounds()
      if (bounds.isValid()) map.fitBounds(bounds, { padding: [24, 24], maxZoom: 10 })
    } else if (station) {
      map.setView([station.lat, station.lon], 10)
    } else if (district && district.centroide_lat !== null && district.centroide_lon !== null) {
      map.setView([district.centroide_lat, district.centroide_lon], 9)
    }
  }, [district, feature, map, station])

  return null
}

function FrostChart({ district }: { district: MapDistrict }) {
  const chartData = [
    { day: '+24 h', tmin: district.tmin_pronosticada_24h_c, probability: district.probabilidad_helada_24h_pct },
    { day: '+48 h', tmin: district.tmin_pronosticada_48h_c, probability: district.probabilidad_helada_48h_pct },
    { day: '+72 h', tmin: district.tmin_pronosticada_72h_c, probability: district.probabilidad_helada_72h_pct },
  ]

  return (
    <div className="h-52" aria-label="Pronóstico de temperatura mínima y probabilidad de helada">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={chartData} margin={{ top: 8, right: 12, bottom: 0, left: -18 }}>
          <CartesianGrid stroke="#e5e7eb" strokeDasharray="3 3" />
          <XAxis dataKey="day" tick={{ fontSize: 11 }} />
          <YAxis yAxisId="temperature" tick={{ fontSize: 10 }} />
          <YAxis yAxisId="probability" orientation="right" domain={[0, 100]} tick={{ fontSize: 10 }} />
          <Tooltip />
          <Line yAxisId="temperature" dataKey="tmin" name="Tmin (°C)" stroke="#2563eb" strokeWidth={2} connectNulls />
          <Line yAxisId="probability" dataKey="probability" name="Prob. helada (%)" stroke="#dc2626" strokeWidth={2} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}

function SeverityBadge({ value }: { value: MapDistrict['cap_severidad'] }) {
  const status = value === 'Extreme' || value === 'Severe' ? 'danger' : value === 'Moderate' ? 'watch' : 'success'
  return <StatusBadge status={status}>{value}</StatusBadge>
}

function DistrictDetails({ district }: { district: MapDistrict }) {
  const prediccionParams = new URLSearchParams({ distrito: district.distrito_norm })
  const forecastHorizons = [
    {
      horizon: 24,
      label: '+24h',
      temperature: district.tmin_pronosticada_24h_c,
      probability: district.probabilidad_helada_24h_pct,
    },
    {
      horizon: 48,
      label: '+48h',
      temperature: district.tmin_pronosticada_48h_c,
      probability: district.probabilidad_helada_48h_pct,
    },
    {
      horizon: 72,
      label: '+72h',
      temperature: district.tmin_pronosticada_72h_c,
      probability: district.probabilidad_helada_72h_pct,
    },
  ]
  return (
    <div className="space-y-4">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">
          {district.provincia_norm}
        </p>
        <h2 className="mt-1 text-xl font-bold text-primary">{district.distrito_norm}</h2>
        <p className="mt-1 text-sm text-secondary">
          {district.estacion_nombre ?? 'Sin estación de referencia'}
          {district.distancia_estacion_km !== null && ` · ${district.distancia_estacion_km} km`}
          {district.altitud_referencia_msnm !== null && ` · ${district.altitud_referencia_msnm} m s. n. m.`}
        </p>
        <p className="mt-1 text-xs font-medium text-secondary">
          Etapa fenológica: {district.etapa_fenologica_actual}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <SeverityBadge value={district.cap_severidad} />
        <StatusBadge status={district.cap_urgencia === 'Immediate' ? 'danger' : 'watch'}>
          {district.cap_urgencia}
        </StatusBadge>
        <StatusBadge status={district.cap_certeza === 'Observed' ? 'success' : 'watch'}>
          {district.cap_certeza}
        </StatusBadge>
        {district.alerta_fogasa_sac && (
          <StatusBadge status="danger">
            Elegible reporte Agencia Agraria / SAC
          </StatusBadge>
        )}
      </div>
      <p className="rounded-control bg-primary-soft px-3 py-2 text-sm font-medium text-primary">
        {district.cap_evento}
      </p>
      <section>
        <h3 className="mb-2 text-sm font-semibold text-primary">Condición real y pronóstico</h3>
        <div className="grid grid-cols-2 gap-2 text-sm">
          <Metric label="Tmin observada" value={district.tmin_actual_c} unit="°C" />
          <Metric label="Tmax observada" value={district.tmax_actual_c} unit="°C" />
          <Metric label="Amplitud térmica" value={district.amplitud_termica_c} unit="°C" />
          <Metric label="Precipitación 24 h" value={district.pp_24h_mm} unit="mm" />
          <Metric label="Humedad relativa" value={district.hr_actual_pct} unit="%" />
          <Metric label="VPD" value={district.vpd_actual_kpa} unit="kPa" />
          <Metric label="SPI-3" value={district.spi3} unit="" />
          <Metric label="Días secos" value={district.dias_secos_consecutivos} unit="d" />
        </div>
        <p className="mt-2 text-sm text-secondary">
          Enfriamiento radiativo: <strong>{district.riesgo_radiativo}</strong> — {district.riesgo_radiativo_explicacion}
        </p>
        <div className="mt-3 grid grid-cols-3 gap-2">
          {forecastHorizons.map(({ horizon, label, temperature, probability }) => (
            <div key={horizon} className="rounded-control border border-border bg-app p-2">
              <p className="text-xs font-semibold text-secondary">{label}</p>
              <p className="mt-1 text-sm font-bold text-primary">
                {temperature === null ? '—' : `${numberFormat.format(temperature)} °C`}
              </p>
              <p className="text-xs text-muted">{numberFormat.format(probability)} % helada</p>
            </div>
          ))}
        </div>
        <div className="mt-3">
          <FrostChart district={district} />
        </div>
      </section>
      <section>
        <h3 className="mb-2 text-sm font-semibold text-primary">Exposición agrícola</h3>
        {district.datos_dra_disponibles ? (
          <>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <Metric label="Superficie sembrada" value={district.sup_sembrada_prom_ha} unit="ha" />
              <Metric label="Superficie en riesgo" value={district.sup_en_riesgo_ha} unit="ha" />
            </div>
            <p className="mt-2 text-xs text-secondary">
              Pérdida histórica promedio: {numberFormat.format(district.pct_perdida_prom)} %
            </p>
          </>
        ) : (
          <p className="rounded-control border border-border bg-app px-3 py-2 text-sm text-secondary">
            Sin registros DRA asociados. No se estiman ni imputan métricas de exposición para este distrito.
          </p>
        )}
      </section>
      <section>
        <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-primary">
          <Wheat aria-hidden="true" className="h-4 w-4" />
          Cultivos vulnerables
        </h3>
        <p className="text-sm text-secondary">{district.cultivos_vulnerables.join(', ') || 'No especificados'}</p>
        <p className="mt-1 text-xs text-secondary">
          {district.cultivos_vulnerables_detalle
            .map(({ cultivo, umbral_critico_c }) => `${cultivo}: ${umbral_critico_c} °C`)
            .join(' · ')}
        </p>
      </section>
      <section className="rounded-control bg-app p-3">
        <h3 className="text-sm font-semibold text-primary">Acción recomendada</h3>
        <p className="mt-1 text-sm leading-5 text-secondary">{district.accion_recomendada}</p>
        <ol className="mt-3 space-y-2 text-sm text-secondary">
          {district.protocolo_finca.map(({ ventana, accion }) => (
            <li key={ventana}>
              <strong className="text-primary">{ventana}:</strong> {accion}
            </li>
          ))}
        </ol>
      </section>
      <Link
        to={`/prediccion?${prediccionParams.toString()}`}
        className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-control bg-primary px-4 py-2 text-sm font-semibold text-white transition hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
      >
        <Thermometer aria-hidden="true" className="h-4 w-4" />
        Simular escenario en este distrito
      </Link>
    </div>
  )
}

function Metric({ label, value, unit }: { label: string; value: number | null; unit: string }) {
  return (
    <div className="rounded-control border border-border bg-surface px-3 py-2">
      <p className="text-xs text-muted">{label}</p>
      <p className="mt-1 font-semibold text-primary">
        {value === null ? '—' : numberFormat.format(value)} {unit}
      </p>
    </div>
  )
}

function StationDetails({ station }: { station: MapStation }) {
  return (
    <div className="space-y-4">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">
          Estación meteorológica
        </p>
        <h2 className="mt-1 text-xl font-bold text-primary">{station.nombre}</h2>
        <p className="mt-1 text-sm text-secondary">
          {station.distrito}, {station.provincia} · {station.altitud_msnm} m s. n. m.
        </p>
      </div>
      <div className="grid grid-cols-2 gap-2 text-sm">
        <Metric label="Tmin actual" value={station.tmin_actual_c} unit="°C" />
        <Metric label="Tmax actual" value={station.tmax_actual_c} unit="°C" />
        <Metric label="Precipitación 24 h" value={station.pp_24h_mm} unit="mm" />
        <Metric label="Humedad relativa" value={station.hr_actual_pct} unit="%" />
        <Metric label="VPD" value={station.vpd_actual_kpa} unit="kPa" />
        <Metric label="SPI-3" value={station.spi3} unit="" />
      </div>
      <div className="rounded-control bg-app p-3 text-sm text-secondary">
        Última observación válida: {station.fecha_obs ?? 'Sin observaciones'}
      </div>
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-primary">Pronóstico de heladas</h3>
        {(['+1d', '+2d', '+3d'] as const).map((horizon) => (
          <div key={horizon} className="flex items-center justify-between rounded-control border border-border px-3 py-2 text-sm">
            <span className="font-medium text-primary">{horizon}</span>
            <span className="text-secondary">
              {station.pronostico[horizon].tmin_estimada_c} °C · {station.pronostico[horizon].probabilidad_helada_pct} %
            </span>
            <StatusBadge status={station.pronostico[horizon].nivel_riesgo === 'ALTO' ? 'danger' : station.pronostico[horizon].nivel_riesgo === 'MODERADO' ? 'watch' : 'success'}>
              {station.pronostico[horizon].nivel_riesgo}
            </StatusBadge>
          </div>
        ))}
      </div>
    </div>
  )
}

export default function Mapa() {
  const [data, setData] = useState<MapResponse | null>(null)
  const [geoData, setGeoData] = useState<DistrictCollection | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [theme, setTheme] = useState<Theme>('frost')
  const [horizon, setHorizon] = useState(24)
  const [riskFilter, setRiskFilter] = useState<RiskLevel>('TODOS')
  const [search, setSearch] = useState('')
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [selectedStationId, setSelectedStationId] = useState<string | null>(null)
  const [stationsVisible, setStationsVisible] = useState(true)
  const [influenceVisible, setInfluenceVisible] = useState(false)

  const loadMapData = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [mapResponse, geometryResponse] = await Promise.all([
        intelligenceApi.getMapa(),
        fetch('/geo/ayacucho_distritos.geojson'),
      ])
      if (!geometryResponse.ok) {
        throw new Error(`No se pudo cargar el GeoJSON (HTTP ${geometryResponse.status}).`)
      }
      const geometry = (await geometryResponse.json()) as DistrictCollection
      if (!Array.isArray(geometry.features) || geometry.features.length === 0) {
        throw new Error('El GeoJSON de Ayacucho no contiene geometrías distritales.')
      }
      setData(mapResponse)
      setGeoData(geometry)
    } catch (cause) {
      console.error('No se pudo cargar el visor geoespacial.', cause)
      setError(cause instanceof Error ? cause.message : 'Error desconocido al cargar el mapa.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadMapData()
  }, [loadMapData])

  const districts = useMemo(() => {
    const index = new Map<string, MapDistrict>()
    for (const district of data?.distritos_riesgo ?? []) {
      index.set(districtKey(district.provincia_norm, district.distrito_norm), district)
    }
    return index
  }, [data])

  const selectedDistrict = selectedKey ? districts.get(selectedKey) ?? null : null
  const selectedStation = selectedStationId
    ? data?.estaciones.find((station) => station.estacion_id === selectedStationId) ?? null
    : null
  const selectedFeature = selectedKey
    ? geoData?.features.find(
        (feature) =>
          districtKey(feature.properties.provincia_norm, feature.properties.distrito_norm) === selectedKey,
      )
    : undefined

  const searchResults = useMemo(() => {
    const query = search.trim().toLocaleUpperCase('es-PE')
    if (!query) return []
    return (geoData?.features ?? []).filter((feature) =>
      `${feature.properties.distrito_norm} ${feature.properties.provincia_norm}`.includes(query),
    ).slice(0, 8)
  }, [geoData, search])

  const riskCounts = useMemo(
    () => ({
      ALTO: districts.size ? [...districts.values()].filter((item) => item.nivel_riesgo_actual === 'ALTO').length : 0,
      MODERADO: districts.size ? [...districts.values()].filter((item) => item.nivel_riesgo_actual === 'MODERADO').length : 0,
      BAJO: districts.size ? [...districts.values()].filter((item) => item.nivel_riesgo_actual === 'BAJO').length : 0,
    }),
    [districts],
  )

  const featureStyle = useCallback(
    (feature: DistrictFeature | undefined) =>
      districtStyle(feature, districts, theme, horizon, riskFilter, selectedKey),
    [districts, horizon, riskFilter, selectedKey, theme],
  )

  const onEachFeature = useCallback(
    (feature: DistrictFeature, layer: Layer) => {
      const district = getFeatureDistrict(feature, districts)
      const tooltip = [
        `<strong>${escapeHtml(feature.properties.distrito_norm)}</strong> · ${escapeHtml(feature.properties.provincia_norm)}`,
        feature.properties.geometria_fallback
          ? 'Punto poblado referencial, no límite distrital · © OpenStreetMap contributors (ODbL).'
          : '',
        district ? `Tmin hoy: ${district.tmin_actual_c ?? '—'} °C` : 'Sin métricas DRA',
        district
          ? `Pronóstico +24h: ${district.tmin_pronosticada_24h_c ?? '—'} °C · Helada ${district.probabilidad_helada_24h_pct} %`
          : '',
        district ? `Etapa fenológica: ${escapeHtml(district.etapa_fenologica_actual)}` : '',
        district?.datos_dra_disponibles
          ? `Superficie sembrada: ${numberFormat.format(district.sup_sembrada_prom_ha)} ha`
          : 'Sin datos DRA de exposición',
      ].filter(Boolean).join('<br>')
      layer.bindTooltip(tooltip, { sticky: true, className: 'agro-map-tooltip' })
      layer.on({
        click: () => {
          setSelectedKey(districtKey(feature.properties.provincia_norm, feature.properties.distrito_norm))
          setSelectedStationId(null)
        },
      })
    },
    [districts],
  )
  const pointToLayer = useCallback(
    (feature: Feature<Geometry, DistrictProperties>, latlng: L.LatLng) => {
      const district = districts.get(
        districtKey(feature.properties.provincia_norm, feature.properties.distrito_norm),
      )
      const matchesFilter = riskFilter === 'TODOS' || district?.nivel_riesgo_actual === riskFilter
      const selected = selectedKey === districtKey(
        feature.properties.provincia_norm,
        feature.properties.distrito_norm,
      )
      return L.marker(latlng, {
        icon: districtReferenceIcon(themeColor(theme, district, horizon), selected),
        opacity: matchesFilter ? 1 : 0.25,
      })
    },
    [districts, horizon, riskFilter, selectedKey, theme],
  )

  const chooseFeature = (feature: DistrictFeature) => {
    const key = districtKey(feature.properties.provincia_norm, feature.properties.distrito_norm)
    setSelectedKey(key)
    setSelectedStationId(null)
    setSearch(`${feature.properties.distrito_norm} — ${feature.properties.provincia_norm}`)
  }

  const pageHeader = (
    <PageHeader
      eyebrow="Visor SIG · Ayacucho"
      title="Mapa agrometeorológico"
      description="Alertas distritales, condiciones observadas y exposición agrícola con trazabilidad de los datos disponibles."
      updatedAt={
        data
          ? new Intl.DateTimeFormat('es-PE', {
              dateStyle: 'medium',
              timeStyle: 'short',
              timeZone: 'America/Lima',
            }).format(new Date(data.resumen_regional.emitido_en))
          : undefined
      }
      action={
        <button
          type="button"
          onClick={() => void loadMapData()}
          className="inline-flex min-h-10 items-center gap-2 rounded-control border border-border bg-surface px-3 py-2 text-sm font-semibold text-primary transition hover:bg-app"
        >
          <RefreshCw aria-hidden="true" className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          Actualizar
        </button>
      }
    />
  )

  if (loading && !data) {
    return (
      <div className="space-y-6" aria-busy="true">
        {pageHeader}
        <div className="h-[70vh] animate-pulse rounded-panel border border-border bg-surface" />
      </div>
    )
  }

  if (error || !data || !geoData) {
    return (
      <div className="space-y-6">
        {pageHeader}
        <Panel title="No se pudo cargar el visor">
          <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center">
            <p className="flex-1 text-sm text-secondary">{error ?? 'No se recibió la información del mapa.'}</p>
            <button type="button" onClick={() => void loadMapData()} className="rounded-control bg-primary px-4 py-2 text-sm font-semibold text-white">
              Reintentar
            </button>
          </div>
        </Panel>
      </div>
    )
  }

  return (
    <div className="space-y-5">
      {pageHeader}
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5" aria-label="Resumen regional">
        <SummaryCard icon={ShieldAlert} label="Riesgo alto" value={data.resumen_regional.distritos_alto} detail="distritos" tone="danger" />
        <SummaryCard icon={Thermometer} label="Riesgo moderado" value={data.resumen_regional.distritos_moderado} detail="distritos" tone="warning" />
        <SummaryCard icon={MapPin} label="Cobertura territorial" value={data.resumen_regional.total_distritos} detail={`${data.resumen_regional.distritos_con_datos_dra} con datos DRA`} tone="primary" />
        <SummaryCard icon={Wheat} label="Total sembrado" value={numberFormat.format(data.resumen_regional.sup_sembrada_total_ha)} detail="ha promedio DRA" tone="primary" />
        <SummaryCard icon={Wheat} label="Superficie expuesta" value={numberFormat.format(data.resumen_regional.sup_sembrada_expuesta_ha)} detail="ha en riesgo estimadas" tone="primary" />
      </section>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-3">
          <Panel title="Capas y filtros">
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
              <label className="text-xs font-semibold text-secondary">
                Variable del mapa
                <select
                  value={theme}
                  onChange={(event) => setTheme(event.target.value as Theme)}
                  className="mt-1 block min-h-10 w-full rounded-control border border-border bg-surface px-3 text-sm text-primary"
                >
                  {Object.entries(themeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              {theme === 'frost' && (
                <label className="text-xs font-semibold text-secondary">
                  Horizonte
                  <select
                    value={horizon}
                    onChange={(event) => setHorizon(Number(event.target.value))}
                    className="mt-1 block min-h-10 w-full rounded-control border border-border bg-surface px-3 text-sm text-primary"
                  >
                    <option value={24}>+24 horas</option>
                    <option value={48}>+48 horas</option>
                    <option value={72}>+72 horas</option>
                  </select>
                </label>
              )}
              <label className="text-xs font-semibold text-secondary">
                Buscar distrito o provincia
                <span className="relative mt-1 block">
                  <Search aria-hidden="true" className="absolute left-3 top-3 h-4 w-4 text-muted" />
                  <input
                    value={search}
                    onChange={(event) => {
                      const value = event.target.value
                      setSearch(value)
                      const exactMatch = geoData.features.find(
                        (feature) =>
                          `${feature.properties.distrito_norm} — ${feature.properties.provincia_norm}`.toLocaleUpperCase('es-PE') ===
                          value.toLocaleUpperCase('es-PE'),
                      )
                      if (exactMatch) chooseFeature(exactMatch)
                    }}
                    placeholder="Ej. Huamanga, Quinua"
                    className="min-h-10 w-full rounded-control border border-border bg-surface pl-9 pr-3 text-sm text-primary"
                    list="district-options"
                  />
                  <datalist id="district-options">
                    {(searchResults as DistrictFeature[]).map((feature) => (
                      <option key={districtKey(feature.properties.provincia_norm, feature.properties.distrito_norm)} value={`${feature.properties.distrito_norm} — ${feature.properties.provincia_norm}`} />
                    ))}
                  </datalist>
                </span>
              </label>
              <label className="text-xs font-semibold text-secondary">
                Filtro por riesgo
                <select
                  value={riskFilter}
                  onChange={(event) => setRiskFilter(event.target.value as RiskLevel)}
                  className="mt-1 block min-h-10 w-full rounded-control border border-border bg-surface px-3 text-sm text-primary"
                >
                  {(['TODOS', 'ALTO', 'MODERADO', 'BAJO'] as const).map((level) => (
                    <option key={level} value={level}>
                      {level === 'TODOS'
                        ? `TODOS (${data.resumen_regional.total_distritos})`
                        : `${level} (${riskCounts[level]})`}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {searchResults.length > 0 && search.trim() && (
              <div className="mt-2 flex flex-wrap gap-2">
                {searchResults.map((feature) => (
                  <button
                    key={districtKey(feature.properties.provincia_norm, feature.properties.distrito_norm)}
                    type="button"
                    onClick={() => chooseFeature(feature)}
                    className="rounded-full border border-border bg-surface px-3 py-1 text-xs text-secondary hover:border-primary hover:text-primary"
                  >
                    {feature.properties.distrito_norm} · {feature.properties.provincia_norm}
                  </button>
                ))}
              </div>
            )}
          </Panel>

          <div className="relative h-[58vh] min-h-[430px] overflow-hidden rounded-panel border border-border bg-surface">
            <MapContainer
              center={[-13.7, -74.1]}
              zoom={7}
              minZoom={6}
              maxZoom={15}
              scrollWheelZoom
              className="h-full w-full"
            >
              <LayersControl position="topright">
                <LayersControl.BaseLayer checked name="Relieve topográfico">
                  <TileLayer
                    attribution='Map data: &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, SRTM | Map style: &copy; <a href="https://opentopomap.org">OpenTopoMap</a>'
                    url="https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png"
                    maxZoom={17}
                  />
                </LayersControl.BaseLayer>
                <LayersControl.BaseLayer name="Vista satelital">
                  <TileLayer
                    attribution='Tiles &copy; Esri — Source: Esri, Maxar, Earthstar Geographics'
                    url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
                    maxZoom={18}
                  />
                </LayersControl.BaseLayer>
                <LayersControl.BaseLayer name="Mapa claro">
                  <TileLayer
                    attribution='&copy; <a href="https://carto.com/attributions">CARTO</a>, &copy; OpenStreetMap contributors'
                    url="https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png"
                    maxZoom={19}
                  />
                </LayersControl.BaseLayer>
              </LayersControl>
              <GeoJSON
                key={`${theme}-${horizon}-${riskFilter}-${selectedKey ?? ''}`}
                data={geoData}
                style={featureStyle}
                onEachFeature={onEachFeature}
                pointToLayer={pointToLayer}
              />
              {stationsVisible && data.estaciones.map((station) => (
                <Marker
                  key={station.estacion_id}
                  position={[station.lat, station.lon]}
                  icon={stationIcon(station.nivel_riesgo_actual)}
                  eventHandlers={{
                    click: () => {
                      setSelectedStationId(station.estacion_id)
                      setSelectedKey(null)
                    },
                  }}
                >
                  <LeafletTooltip>
                    <strong>{station.nombre}</strong><br />
                    {station.distrito} · {station.altitud_msnm} m s. n. m.
                  </LeafletTooltip>
                </Marker>
              ))}
              {influenceVisible && stationsVisible && data.estaciones.map((station) => (
                <LeafletCircle
                  key={`radius-${station.estacion_id}`}
                  center={[station.lat, station.lon]}
                  radius={25000}
                  pathOptions={{ color: '#2563eb', fillColor: '#3b82f6', fillOpacity: 0.06, weight: 1 }}
                />
              ))}
              <MapViewport
                district={selectedDistrict}
                station={selectedStation}
                feature={selectedFeature}
              />
            </MapContainer>
            <div className="absolute bottom-3 left-3 z-[1000] max-w-[220px] rounded-control border border-border bg-surface/95 p-3 shadow-lg">
              <p className="text-xs font-bold text-primary">{themeLabels[theme]}</p>
              <p className="mb-2 text-[11px] text-muted">
                {theme === 'frost' ? `Horizonte +${horizon} h · ${themeUnits[theme]}` : themeUnits[theme]}
              </p>
              {theme === 'frost' || theme === 'water' ? (
                <div className="space-y-1 text-xs">
                  {(theme === 'frost'
                    ? [['#dc2626', 'Rojo · ≥50 %'], ['#f59e0b', 'Ámbar · 25–49 %'], ['#16a34a', 'Verde · <25 %']]
                    : [
                        ['#7f1d1d', 'Severo · SPI ≤−2 o CDD ≥25 d'],
                        ['#dc2626', 'Moderado · SPI ≤−1.5 o CDD ≥20 d'],
                        ['#f59e0b', 'Leve · SPI ≤−1 o CDD ≥15 d'],
                        ['#22c55e', 'Normal'],
                      ]
                  ).map(([color, label]) => <LegendRow key={label} color={color} label={label} />)}
                </div>
              ) : theme === 'temperature' ? (
                <div className="space-y-1 text-xs">
                  <LegendRow color="#b91c1c" label="≤ 0 °C" />
                  <LegendRow color="#f97316" label="0 – 3 °C" />
                  <LegendRow color="#facc15" label="3 – 6 °C" />
                  <LegendRow color="#22c55e" label="> 6 °C" />
                </div>
              ) : (
                <div className="space-y-1 text-xs">
                  <LegendRow color="#7f1d1d" label="≥ 1 000 ha" />
                  <LegendRow color="#dc2626" label="500 – 999 ha" />
                  <LegendRow color="#f97316" label="100 – 499 ha" />
                  <LegendRow color="#facc15" label="1 – 99 ha" />
                  <LegendRow color="#9ca3af" label="Sin datos DRA" />
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-3 rounded-control border border-border bg-surface px-3 py-2 text-sm">
            <ToggleControl checked={stationsVisible} onChange={setStationsVisible} icon={MapPin} label="Estaciones" />
            <ToggleControl checked={influenceVisible} onChange={setInfluenceVisible} icon={Circle} label="Radios de 25 km" />
            <span className="ml-auto inline-flex items-center gap-1 text-xs text-muted">
              <Layers3 aria-hidden="true" className="h-4 w-4" />
              {data.resumen_regional.total_distritos} distritos agrícolas
            </span>
          </div>
        </div>

        <aside className="min-w-0">
          <Panel
            title={selectedDistrict ? 'Diagnóstico distrital' : selectedStation ? 'Estación meteorológica' : 'Ficha de diagnóstico'}
            subtitle={selectedDistrict || selectedStation ? undefined : 'Selecciona un distrito o una estación en el mapa.'}
            className="h-full"
          >
            {selectedDistrict ? (
              <DistrictDetails district={selectedDistrict} />
            ) : selectedStation ? (
              <StationDetails station={selectedStation} />
            ) : (
              <div className="flex min-h-56 flex-col items-center justify-center gap-3 text-center text-sm text-secondary">
                <MapPin aria-hidden="true" className="h-8 w-8 text-primary" />
                <p>Haz clic en un polígono distrital o marcador SENAMHI para consultar sus condiciones y pronóstico.</p>
                <p className="text-xs">
                  {data.resumen_regional.distritos_sin_datos_dra} distritos oficiales aparecen sin datos de exposición DRA.
                </p>
              </div>
            )}
          </Panel>
        </aside>
      </div>
      <p className="text-xs leading-5 text-muted">
        Límites administrativos: IGN / OCHA ROLAC (2020), licencia CC BY-IGO. Ninabamba y Patibamba aparecen como puntos poblados referenciales, no como límites distritales (© OpenStreetMap contributors, ODbL). Las áreas sin registro DRA no representan una estimación de superficie.
      </p>
    </div>
  )
}

function SummaryCard({
  icon: Icon,
  label,
  value,
  detail,
  tone,
}: {
  icon: typeof ShieldAlert
  label: string
  value: string | number
  detail: string
  tone: 'danger' | 'warning' | 'primary'
}) {
  const toneClass = tone === 'danger'
    ? 'bg-danger-soft text-danger'
    : tone === 'warning'
      ? 'bg-alert-soft text-content'
      : 'bg-primary-soft text-primary'
  return (
    <div className="metric-card rounded-panel border border-border bg-surface p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-secondary">{label}</p>
          <p className="mt-2 text-2xl font-bold text-primary">{value}</p>
          <p className="mt-1 text-xs text-muted">{detail}</p>
        </div>
        <span className={`rounded-control p-2 ${toneClass}`}>
          <Icon aria-hidden="true" className="h-5 w-5" />
        </span>
      </div>
    </div>
  )
}

function LegendRow({ color, label }: { color: string; label: string }) {
  return (
    <div className="flex items-center gap-2 text-secondary">
      <span className="h-3 w-3 rounded-sm border border-black/10" style={{ backgroundColor: color }} />
      <span>{label}</span>
    </div>
  )
}

function ToggleControl({
  checked,
  onChange,
  icon: Icon,
  label,
}: {
  checked: boolean
  onChange: (value: boolean) => void
  icon: typeof MapPin
  label: string
}) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-secondary">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} className="accent-primary" />
      <Icon aria-hidden="true" className="h-4 w-4 text-primary" />
      {label}
    </label>
  )
}
