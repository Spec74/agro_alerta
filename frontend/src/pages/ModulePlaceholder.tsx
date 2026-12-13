import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  Activity,
  AlertTriangle,
  BarChart3,
  ChevronDown,
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  Database,
  Download,
  Eye,
  FileText,
  Layers,
  Loader2,
  MapPin,
  MapPinned,
  Printer,
  RefreshCw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sprout,
  ThermometerSnowflake,
  Wheat,
} from 'lucide-react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { EmptyState, PageHeader, Panel, StatusBadge } from '../components/ui'
import {
  formatObservationSource,
  intelligenceApi,
  type DatasetSummary,
  type ModelMetricsResponse,
  type PrediccionIntegralResponse,
} from '../services/intelligenceApi'
import {
  RISK_LEVELS_DESC,
  campaignRiskLevel,
  compareRiskDesc,
  emptyRiskCounts,
  isRiskLevel,
  riskLabel,
  riskMapColor,
  riskSymbol,
  riskTone,
  type RiskLevel,
  type RiskTone,
} from '../lib/riskScale'

const moduleInfo = {
  'Mapa agrícola': {
    section: 'Monitoreo',
    description: 'Ubicación de estaciones y vulnerabilidad territorial de Ayacucho.',
    icon: MapPinned,
    tone: 'map',
  },
  'Alertas agroclimáticas': {
    section: 'Monitoreo',
    description: 'Riesgo de heladas por estación para las próximas 24 horas.',
    icon: AlertTriangle,
    tone: 'alerts',
  },
  'Modelo predictivo': {
    section: 'Análisis',
    description: 'Pronóstico a 24, 48 y 72 horas y evaluación del riesgo de campaña.',
    icon: BarChart3,
    tone: 'predictive',
  },
  'Modelo prescriptivo': {
    section: 'Análisis',
    description: 'Acciones recomendadas según distrito, cultivo y etapa sensible.',
    icon: Sprout,
    tone: 'prescriptive',
  },
  'Gestión de datasets': {
    section: 'Gestión',
    description: 'Procedencia, cobertura, calidad y descarga de las series disponibles.',
    icon: Database,
    tone: 'datasets',
  },
  'Gestión agrícola': {
    section: 'Gestión',
    description: 'Cultivos, pérdidas agrícolas y calendario de campaña en Ayacucho.',
    icon: Wheat,
    tone: 'agriculture',
  },
  Reportes: {
    section: 'Gestión',
    description: 'Boletín agroclimático para impresión y descarga de series en CSV.',
    icon: FileText,
    tone: 'reports',
  },
} as const

function riskToBadgeStatus(nivel: string): RiskTone | 'neutral' {
  return isRiskLevel(nivel) ? riskTone(nivel) : 'neutral'
}

const RISK_ICON = {
  CRITICO: ShieldAlert,
  ALTO: ShieldAlert,
  MODERADO: Eye,
  BAJO: CheckCircle2,
} as const

const RISK_RANGE: Record<RiskLevel, string> = {
  BAJO: 'Prob. < 25 %',
  MODERADO: '25 – 49 % o Tmin ≤ 0 °C',
  ALTO: '50 – 74 % o Tmin ≤ −2 °C',
  CRITICO: '≥ 75 % o Tmin ≤ −4 °C',
}

const cropCatalog: Record<string, { name: string; family: string }> = {
  PAPA: { name: 'Papa', family: 'Tubérculo andino' },
  'MAIZ AMILACEO': { name: 'Maíz amiláceo', family: 'Cereal de grano' },
  QUINUA: { name: 'Quinua', family: 'Grano andino' },
  CEBADA: { name: 'Cebada', family: 'Cereal de altura' },
  TRIGO: { name: 'Trigo', family: 'Cereal de altura' },
  HABA: { name: 'Haba', family: 'Leguminosa' },
}

function normalizeSelection(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase()
}

function CropIllustration({ crop }: { crop: string }) {
  return (
    <svg viewBox="0 0 96 96" aria-hidden="true" className="h-20 w-20">
      <circle cx="48" cy="48" r="44" fill="var(--crop-soft)" />
      <path d="M22 75c14-7 38-7 52 0" fill="none" stroke="var(--crop-accent)" strokeOpacity=".22" strokeWidth="2" strokeLinecap="round" />
      {crop === 'PAPA' && (
        <>
          <path d="M48 64c1-11-3-18-10-25m11 26c2-13 8-20 17-26" fill="none" stroke="#438b49" strokeWidth="3" strokeLinecap="round" />
          <path d="M39 42c-10-1-14-7-13-14 9 0 15 4 16 12m13 1c2-10 9-15 17-14-1 9-6 15-16 17" fill="#68ad59" />
          <ellipse cx="39" cy="70" rx="11" ry="7" fill="#bd8a50" transform="rotate(-16 39 70)" />
          <ellipse cx="57" cy="70" rx="12" ry="7.5" fill="#d0a367" transform="rotate(12 57 70)" />
          <circle cx="36" cy="69" r="1" fill="#8f623b" />
          <circle cx="58" cy="68" r="1" fill="#8f623b" />
        </>
      )}
      {crop === 'MAIZ AMILACEO' && (
        <>
          <path d="M49 73c2-16 2-31 1-49" fill="none" stroke="#468b4c" strokeWidth="3" strokeLinecap="round" />
          <path d="M49 54c-12-12-19-13-26-12 5 8 13 14 26 17m2-18c9-12 17-14 24-13-4 9-11 15-24 19" fill="#64aa5a" />
          <ellipse cx="59" cy="49" rx="8" ry="17" fill="#e7bd3d" transform="rotate(-8 59 49)" />
          <path d="M55 34v29m5-30v30m5-28v25" stroke="#f7dc78" strokeWidth="1.5" />
          <path d="M52 65c2-7 5-11 9-14m-8 15c5-4 9-6 13-7" fill="none" stroke="#4f9950" strokeWidth="2.5" strokeLinecap="round" />
        </>
      )}
      {crop === 'QUINUA' && (
        <>
          <path d="M48 74c2-18 2-34 2-53m0 22-12-12m12 22-14-10m14 1 12-14m-12 29 14-13" fill="none" stroke="#668e4d" strokeWidth="2.5" strokeLinecap="round" />
          {[[37,29],[43,34],[49,27],[56,30],[63,25],[37,42],[44,46],[57,41],[64,37],[42,53],[60,51],[51,21]].map(([cx, cy], index) => (
            <circle key={index} cx={cx} cy={cy} r="3.3" fill={index % 2 ? '#c97950' : '#d8a34d'} />
          ))}
        </>
      )}
      {(crop === 'CEBADA' || crop === 'TRIGO') && (
        <>
          <path d="M47 75c2-18 2-36 2-57m0 32-13-12m13 21-14-12m14 2 13-13m-13 31 14-14" fill="none" stroke="#8b8b3f" strokeWidth="2.5" strokeLinecap="round" />
          {[[35,35],[41,41],[35,49],[42,56],[61,34],[56,42],[63,49],[56,57],[49,23],[49,32]].map(([cx, cy], index) => (
            <ellipse key={index} cx={cx} cy={cy} rx="3.4" ry="5.3" fill={crop === 'TRIGO' ? '#e5b343' : '#cbb457'} transform={`rotate(${index % 2 ? 35 : -35} ${cx} ${cy})`} />
          ))}
          <path d="M49 22 42 13m8 13 7-14m-9 24-8-10m10 11 9-11" stroke="#a99a4b" strokeWidth="1.5" strokeLinecap="round" />
        </>
      )}
      {crop === 'HABA' && (
        <>
          <path d="M29 57c5-16 16-23 32-19 10 2 14 9 10 17-6 13-19 18-33 14-9-2-12-6-9-12Z" fill="#64a95a" />
          <path d="M33 59c13-9 25-11 36-8" fill="none" stroke="#367d45" strokeWidth="2" strokeLinecap="round" />
          <ellipse cx="42" cy="58" rx="4" ry="5" fill="#c6df8a" transform="rotate(25 42 58)" />
          <ellipse cx="52" cy="54" rx="4" ry="5" fill="#c6df8a" transform="rotate(25 52 54)" />
          <ellipse cx="61" cy="52" rx="4" ry="5" fill="#c6df8a" transform="rotate(25 61 52)" />
          <path d="M32 54c-2-9 2-15 9-17" fill="none" stroke="#4b9651" strokeWidth="2.5" strokeLinecap="round" />
        </>
      )}
    </svg>
  )
}

function CropIconBadge({ crop }: { crop: string }) {
  const cropKey = normalizeSelection(crop)
  const classCrop = cropKey.toLocaleLowerCase('es-PE').replace(/\s+/g, '-')

  return (
    <span className={`crop-icon-badge crop-icon-badge-${classCrop}`} aria-hidden="true">
      <CropIllustration crop={cropKey} />
    </span>
  )
}

function thresholdCaption(criterio?: string, etapa?: string | null) {
  if (criterio === 'etapa_actual' && etapa) return `Etapa actual: ${etapa}`
  if (criterio === 'etapa_mas_sensible' && etapa) return `Etapa más sensible: ${etapa}`
  if (criterio === 'referencial') return 'Referencial (sin fenología GDD)'
  return null
}

function CropSelectionPreview({
  crop,
  threshold,
  damageThreshold,
  thresholdCriterion,
  referenceStage,
  stages,
  loading,
  error,
}: {
  crop: string
  threshold?: number
  damageThreshold?: number | null
  thresholdCriterion?: string
  referenceStage?: string | null
  stages?: string[]
  loading: boolean
  error: boolean
}) {
  const info = cropCatalog[crop] ?? { name: crop, family: 'Cultivo priorizado' }
  const classCrop = crop.toLocaleLowerCase('es-PE').replace(/\s+/g, '-')
  const unavailableMessage = error ? 'Sin dato para esta consulta' : loading ? 'Calculando fases...' : 'Sin dato por ahora'

  return (
    <section className={`crop-selection-preview crop-selection-preview-${classCrop}`} aria-label={`Ficha del cultivo ${info.name}`}>
      <div className="crop-preview-identity">
        <span className="crop-preview-art">
          <CropIllustration crop={crop} />
        </span>
        <div className="min-w-0">
          <p className="crop-preview-eyebrow">Cultivo en análisis</p>
          <h3>{info.name}</h3>
          <p className="crop-preview-family">{info.family} · Ayacucho</p>
        </div>
      </div>
      <div className="crop-preview-details">
        <div className="crop-preview-threshold">
          <span>Umbral de alerta por helada</span>
          <strong>{threshold !== undefined ? `${threshold} °C` : error ? 'No disponible' : loading ? 'Consultando…' : 'Pendiente'}</strong>
          {threshold !== undefined && (
            <small className="block text-[11px] text-secondary">
              {[thresholdCaption(thresholdCriterion, referenceStage), damageThreshold !== null && damageThreshold !== undefined ? `daño severo ${damageThreshold} °C` : null]
                .filter(Boolean)
                .join(' · ')}
            </small>
          )}
        </div>
        <div className="crop-preview-stages">
          <span>Etapas sensibles</span>
          <div className="crop-preview-stage-list">
            {stages?.length ? stages.slice(0, 2).map((stage) => <span key={stage}>{stage}</span>) : <span className="crop-preview-stage-pending">{unavailableMessage}</span>}
            {stages && stages.length > 2 && <span>+{stages.length - 2}</span>}
          </div>
        </div>
      </div>
    </section>
  )
}

function findLongestDryPeriod(rows: Array<{ fecha: string; pp_mm: number }>) {
  let longest: { count: number; start: string; end: string } | null = null
  let count = 0
  let start = ''
  let previousDate = 0
  for (const row of rows) {
    const currentDate = new Date(`${row.fecha}T00:00:00Z`).getTime()
    if (row.pp_mm < 1) {
      if (count === 0 || currentDate - previousDate !== 24 * 60 * 60 * 1000) {
        count = 1
        start = row.fecha
      } else {
        count += 1
      }
      if (!longest || count > longest.count) longest = { count, start, end: row.fecha }
      previousDate = currentDate
    } else {
      count = 0
      previousDate = 0
    }
  }
  return longest
}

/* ============================================================================
 * 1. MAPA AGRÍCOLA (Plano Geográfico Interactivo + Buscador de 115 Distritos)
 * ========================================================================== */
function MapWorkspace() {
  const [data, setData] = useState<{
    estaciones: Array<{
      estacion_id: string
      nombre: string
      provincia: string
      distrito: string
      lat: number
      lon: number
      altitud: number
      nivel_riesgo_actual: RiskLevel
      probabilidad_helada_24h_pct: number
      tmin_pronosticada_24h_c: number | null
    }>
    distritos_riesgo: Array<{
      provincia_norm: string
      distrito_norm: string
      estacion_id: string | null
      sup_sembrada_prom_ha: number
      pct_perdida_prom: number
      prob_riesgo_campana: number
    }>
  } | null>(null)
  const [provFiltro, setProvFiltro] = useState<string>('TODAS')
  const [estacionSel, setEstacionSel] = useState<string>('TODAS')
  const [busqueda, setBusqueda] = useState<string>('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    intelligenceApi
      .getMapa()
      .then((res) => setData(res))
      .finally(() => setLoading(false))
  }, [])

  if (loading) {
    return (
      <Panel title="Cargando cartografía agroclimática..." subtitle="Consultando estaciones y distritos de Ayacucho">
        <div className="flex items-center justify-center py-12 text-secondary">
          <Loader2 className="mr-2 h-5 w-5 animate-spin text-primary" />
          Cargando coordenadas y vulnerabilidad territorial...
        </div>
      </Panel>
    )
  }

  if (!data) {
    return <EmptyState icon={MapPinned} title="Sin datos geográficos" description="No se pudo obtener la información territorial desde la API." />
  }

  const provincias = ['TODAS', ...Array.from(new Set(data.distritos_riesgo.map((d) => d.provincia_norm))).sort()]
  const distritosFiltrados = data.distritos_riesgo.filter((d) => {
    const okProv = provFiltro === 'TODAS' || d.provincia_norm === provFiltro
    const okEst = estacionSel === 'TODAS' || d.estacion_id === estacionSel
    const okBusq =
      busqueda.trim() === '' ||
      d.distrito_norm.toLowerCase().includes(busqueda.toLowerCase()) ||
      d.provincia_norm.toLowerCase().includes(busqueda.toLowerCase())
    return okProv && okEst && okBusq
  })

  // Proyección geográfica normalizada de Ayacucho (Lat: -12.6 a -15.6, Lon: -75.2 a -73.0)
  const minLat = -15.6
  const maxLat = -12.6
  const minLon = -75.2
  const maxLon = -73.0

  return (
    <div className="grid gap-5 xl:grid-cols-12">
      <Panel
        title="Red geográfica SENAMHI y vulnerabilidad distrital"
        subtitle="Haz clic en una estación del mapa o filtra por provincia/distrito para inspeccionar el riesgo"
        className="xl:col-span-9"
        action={
          <div className="no-print flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted" />
              <input
                type="text"
                placeholder="Buscar distrito..."
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
                className="h-9 rounded-control border border-border bg-surface pl-8 pr-3 text-xs text-content"
              />
            </div>
            <select
              aria-label="Filtrar por provincia"
              value={provFiltro}
              onChange={(e) => setProvFiltro(e.target.value)}
              className="h-9 rounded-control border border-border bg-surface px-3 text-xs font-semibold text-content"
            >
              {provincias.map((p) => (
                <option key={p} value={p}>
                  {p === 'TODAS' ? 'Todas las provincias' : p}
                </option>
              ))}
            </select>
          </div>
        }
      >
        {/* Plano Geográfico Coordenado de Ayacucho */}
        <div className="mb-6 grid gap-4 lg:grid-cols-12">
          <div className="relative min-h-[260px] overflow-hidden rounded-panel border border-border bg-gradient-to-br from-emerald-400/[0.06] via-surface to-primary/[0.06] p-4 lg:col-span-6">
            <div className="flex items-center justify-between text-[11px] font-semibold text-secondary">
              <span>DEPARTAMENTO DE AYACUCHO · RED ALTITUDINAL</span>
              {estacionSel !== 'TODAS' && (
                <button
                  type="button"
                  onClick={() => setEstacionSel('TODAS')}
                  className="text-primary underline"
                >
                  Ver todas ({data.estaciones.length})
                </button>
              )}
            </div>

            <svg viewBox="0 0 400 260" className="mt-2 h-52 w-full" role="img" aria-label="Mapa de coordenadas de estaciones SENAMHI en Ayacucho">
              {/* Retícula de coordenadas */}
              {[50, 100, 150, 200].map((y) => (
                <line key={`h-${y}`} x1="20" y1={y} x2="380" y2={y} stroke="#334155" strokeDasharray="3 3" strokeWidth="0.8" />
              ))}
              {[80, 160, 240, 320].map((x) => (
                <line key={`v-${x}`} x1={x} y1="15" x2={x} y2="240" stroke="#334155" strokeDasharray="3 3" strokeWidth="0.8" />
              ))}
              {/* Silueta referencial de la región Ayacucho */}
              <polygon
                points="145,22 215,35 235,85 265,125 320,165 305,225 220,235 165,195 120,150 110,80"
                fill="#15803D"
                fillOpacity="0.08"
                stroke="#15803D"
                strokeOpacity="0.35"
                strokeWidth="1.5"
              />
              {data.estaciones.map((est) => {
                const cx = 40 + ((est.lon - minLon) / (maxLon - minLon)) * 320
                const cy = 25 + ((maxLat - est.lat) / (maxLat - minLat)) * 205
                const selected = estacionSel === est.estacion_id
                const fill = riskMapColor(est.nivel_riesgo_actual)
                return (
                  <g
                    key={est.estacion_id}
                    className="cursor-pointer"
                    onClick={() => setEstacionSel(selected ? 'TODAS' : est.estacion_id)}
                  >
                    <circle
                      cx={cx}
                      cy={cy}
                      r={selected ? 11 : 7}
                      fill={fill}
                      fillOpacity={0.22}
                    />
                    <circle
                      cx={cx}
                      cy={cy}
                      r={selected ? 6 : 4.5}
                      fill={fill}
                      stroke="#FFFFFF"
                      strokeWidth="1.5"
                    />
                    <text
                      x={cx + 8}
                      y={cy + 3}
                      fontSize="10"
                      fontWeight={selected ? '700' : '600'}
                      fill="#111827"
                    >
                      {est.nombre} ({est.altitud}m)
                    </text>
                  </g>
                )
              })}
            </svg>
            <p className="text-[11px] text-muted">
              Latitud: 12.6°S – 15.6°S · Longitud: 75.2°O – 73.0°O (clic en un nodo para filtrar sus distritos asociados)
            </p>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2 lg:col-span-6">
            {data.estaciones.map((est) => {
              const isSelected = estacionSel === est.estacion_id
              return (
                <button
                  key={est.estacion_id}
                  type="button"
                  onClick={() => setEstacionSel(isSelected ? 'TODAS' : est.estacion_id)}
                  className={`rounded-control border p-3 text-left transition shadow-panel ${
                    isSelected
                      ? 'border-primary bg-primary-soft/50'
                      : 'border-border bg-app hover:border-primary/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-primary">EST. {est.estacion_id}</span>
                    <StatusBadge status={riskToBadgeStatus(est.nivel_riesgo_actual)}>
                      {est.nivel_riesgo_actual}
                    </StatusBadge>
                  </div>
                  <p className="mt-1 text-sm font-bold text-content">{est.nombre}</p>
                  <p className="text-xs text-secondary">
                    {est.distrito}, {est.provincia} · {est.altitud} m
                  </p>
                  <p className="mt-1.5 flex items-center justify-between border-t border-border pt-1.5 text-[11px] text-muted">
                    <span className="flex items-center gap-1">
                      <MapPin className="h-3 w-3 text-primary" />
                      {est.lat.toFixed(2)}, {est.lon.toFixed(2)}
                    </span>
                    <span className="font-semibold text-content">Helada: {est.probabilidad_helada_24h_pct}%</span>
                  </p>
                </button>
              )
            })}
          </div>
        </div>

        {/* Tabla de Distritos */}
        <div className="max-h-96 overflow-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="sticky top-0 border-b border-border bg-app text-xs uppercase tracking-wide text-secondary">
              <tr>
                <th className="px-3 py-2.5 font-semibold">Provincia</th>
                <th className="px-3 py-2.5 font-semibold">Distrito</th>
                <th className="px-3 py-2.5 font-semibold">Estación Ref.</th>
                <th className="px-3 py-2.5 text-right font-semibold">Sup. Sembrada Prom.</th>
                <th className="px-3 py-2.5 text-right font-semibold">Pérdida Histórica</th>
                <th className="px-3 py-2.5 text-right font-semibold">Riesgo Campaña</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {distritosFiltrados.map((d) => (
                <tr key={`${d.provincia_norm}-${d.distrito_norm}`} className="hover:bg-app/60">
                  <td className="px-3 py-2.5 text-xs font-medium text-secondary">{d.provincia_norm}</td>
                  <td className="px-3 py-2.5 font-semibold text-content">{d.distrito_norm}</td>
                  <td className="px-3 py-2.5 text-xs text-muted">{d.estacion_id}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-secondary">
                    {d.sup_sembrada_prom_ha.toLocaleString('es-PE')} ha
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-secondary">{d.pct_perdida_prom}%</td>
                  <td className="px-3 py-2.5 text-right">
                    <StatusBadge status={riskTone(campaignRiskLevel(d.prob_riesgo_campana * 100))}>
                      {(d.prob_riesgo_campana * 100).toFixed(1)}%
                    </StatusBadge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel title="Capas territoriales" subtitle="Fuentes integradas en producción" className="xl:col-span-3">
        <div className="space-y-3">
          {[
            { label: 'Estaciones SENAMHI (5)', active: true },
            { label: `Distritos agrícolas DRA (${data.distritos_riesgo.length})`, active: true },
            { label: 'Riesgo de helada +24h', active: true },
            { label: 'Vulnerabilidad histórica campaña', active: true },
          ].map((layer) => (
            <label
              key={layer.label}
              className="flex items-center gap-3 rounded-control border border-border bg-surface px-3 py-3 text-sm text-content shadow-panel"
            >
              <input type="checkbox" checked={layer.active} readOnly className="h-4 w-4 rounded border-border accent-primary" />
              <Layers aria-hidden="true" className="h-4 w-4 text-primary" />
              {layer.label}
            </label>
          ))}
        </div>
        <p className="mt-4 text-xs leading-5 text-muted">
          Mostrando <strong>{distritosFiltrados.length}</strong> de {data.distritos_riesgo.length} distritos con historial agrícola validado en Ayacucho.
        </p>
      </Panel>
    </div>
  )
}

/* ============================================================================
 * 2. ALERTAS AGROCLIMÁTICAS
 * ========================================================================== */
function AlertsWorkspace() {
  const [alertas, setAlertas] = useState<
    Array<{
      estacion_id: string
      estacion_nombre: string
      provincia: string
      distrito: string
      altitud_msnm: number
      fecha_emision: string
      fenomeno: string
      probabilidad_24h_pct: number
      tmin_pronosticada_24h_c: number
      tmin_p10_c?: number | null
      tmin_p90_c?: number | null
      temp_bulbo_humedo_c?: number | null
      tipo_helada?: 'SIN_HELADA' | 'HELADA_BLANCA' | 'HELADA_NEGRA' | null
      nivel_riesgo: RiskLevel
      cap_severidad?: string
      cap_urgencia?: string
      cap_certeza?: string
    }>
  >([])
  const [filtroNivel, setFiltroNivel] = useState<string>('TODOS')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(false)
    intelligenceApi
      .getAlertas()
      .then((res) => {
        if (active) setAlertas(res)
      })
      .catch((cause) => {
        console.error('No se pudieron cargar las alertas.', cause)
        if (active) setError(true)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [reload])

  const filtradas = [...(filtroNivel === 'TODOS' ? alertas : alertas.filter((a) => a.nivel_riesgo === filtroNivel))]
    .sort((a, b) => {
      return compareRiskDesc(a.nivel_riesgo, b.nivel_riesgo)
        || b.probabilidad_24h_pct - a.probabilidad_24h_pct
    })
  const conteo = emptyRiskCounts()
  for (const alerta of alertas) if (isRiskLevel(alerta.nivel_riesgo)) conteo[alerta.nivel_riesgo] += 1

  return (
    <div className="space-y-5">
      <Panel title="Filtros de avisos operativos" subtitle="Filtra las estaciones según el nivel de probabilidad de helada a 24 horas">
        <div className="flex flex-wrap gap-2">
          {[
            { id: 'TODOS', label: `Todos (${alertas.length})` },
            ...RISK_LEVELS_DESC.map((level) => ({ id: level, label: `${riskLabel(level)} (${conteo[level]})` })),
          ].map((btn) => {
            const RiskIcon = isRiskLevel(btn.id) ? RISK_ICON[btn.id] : Activity
            const tone = isRiskLevel(btn.id) ? riskTone(btn.id) : 'all'
            return (
              <button
                key={btn.id}
                type="button"
                aria-pressed={filtroNivel === btn.id}
                onClick={() => setFiltroNivel(btn.id)}
                className={`risk-filter-option risk-filter-${tone}`}
              >
                <RiskIcon aria-hidden="true" className="h-4 w-4" />
                {btn.label}
              </button>
            )
          })}
        </div>
      </Panel>

      <div className="grid gap-5 xl:grid-cols-12">
        <Panel title="Resumen por nivel" subtitle="Distribución actual de estaciones SENAMHI" className="xl:col-span-4">
          <div className="space-y-3">
            {RISK_LEVELS_DESC.map((level) => ({
              label: `${riskSymbol(level)} ${riskLabel(level)} (${RISK_RANGE[level]})`,
              count: conteo[level],
              icon: RISK_ICON[level],
              tone: riskTone(level),
            })).map(({ label, count, icon: Icon, tone }) => (
              <div
                key={label}
                className={`alert-level-summary alert-level-summary-${tone} flex items-center justify-between rounded-control border border-border px-3.5 py-3 shadow-panel`}
              >
                <span className="flex items-center gap-2.5 text-sm font-semibold text-content">
                  <Icon aria-hidden="true" className="h-5 w-5 shrink-0" />
                  {label}
                </span>
                <span className="text-sm font-extrabold tabular-nums text-content">{count} est.</span>
              </div>
            ))}
          </div>
          <div className="mt-4 rounded-control border border-border bg-app p-3 text-xs text-secondary">
            Para evaluar medidas de protección por cultivo y distrito, visita el módulo de{' '}
            <Link to="/prescriptivo" className="font-semibold text-primary underline">
              Modelo prescriptivo
            </Link>
            .
          </div>
        </Panel>

        <Panel
          title="Boletín de vigilancia térmica (+24h · OASIS CAP v1.2)"
          subtitle="Ordenado por probabilidad calibrada de helada meteorológica"
          className="xl:col-span-8"
          action={
            <a
              href={intelligenceApi.getUrlExportarCapXml()}
              download
              className="inline-flex items-center gap-1.5 rounded-control border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-primary transition hover:bg-app"
            >
              <Download className="h-3.5 w-3.5" />
              Exportar CAP v1.2 (XML)
            </a>
          }
        >
          {loading ? (
            <div className="flex items-center justify-center py-10 text-secondary">
              <Loader2 className="mr-2 h-5 w-5 animate-spin text-primary" />
              Evaluando condiciones atmosféricas...
            </div>
          ) : error ? (
            <div className="flex flex-col items-start gap-3 rounded-control border border-danger/30 bg-danger-soft p-4 text-sm text-content" role="alert">
              <p>No se pudieron consultar las alertas.</p>
              <button type="button" onClick={() => setReload((value) => value + 1)} className="min-h-9 rounded-control bg-primary px-3 text-xs font-semibold text-white">Reintentar</button>
            </div>
          ) : filtradas.length === 0 ? (
            <EmptyState
              icon={AlertTriangle}
              title="Sin estaciones en este nivel"
              description="No hay estaciones meteorológicas que coincidan con el filtro seleccionado."
            />
          ) : (
            <div className="space-y-3">
              {filtradas.map((al) => (
                <article
                  key={al.estacion_id}
                  className={`risk-alert-card risk-alert-${al.nivel_riesgo.toLowerCase()} flex flex-wrap items-center justify-between gap-4 rounded-control border border-border bg-app p-4 shadow-panel`}
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="risk-alert-icon" aria-hidden="true">
                        {(() => {
                          const LevelIcon = isRiskLevel(al.nivel_riesgo) ? RISK_ICON[al.nivel_riesgo] : CheckCircle2
                          return <LevelIcon className="h-4 w-4" />
                        })()}
                      </span>
                      <StatusBadge status={riskToBadgeStatus(al.nivel_riesgo)}>
                        {riskLabel(al.nivel_riesgo)}
                      </StatusBadge>
                      {al.cap_severidad && (
                        <span className="rounded-full border border-border bg-surface px-2 py-0.5 text-[10px] font-semibold text-secondary">
                          CAP · {al.cap_severidad} / {al.cap_urgencia ?? 'Expected'}
                        </span>
                      )}
                      {al.tipo_helada && al.tipo_helada !== 'SIN_HELADA' && (
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${al.tipo_helada === 'HELADA_NEGRA' ? 'bg-danger-soft text-danger' : 'bg-primary-soft text-primary'}`}>
                          {al.tipo_helada.replace('_', ' ')}
                        </span>
                      )}
                      <span className="text-xs font-semibold text-primary">{al.fenomeno}</span>
                    </div>
                    <h3 className="text-base font-bold text-content">
                      Estación {al.estacion_nombre} ({al.estacion_id})
                    </h3>
                    <p className="text-xs text-secondary">
                      {al.distrito}, {al.provincia} · {al.altitud_msnm} m s. n. m. · Fecha base: {al.fecha_emision}
                      {al.temp_bulbo_humedo_c !== null && al.temp_bulbo_humedo_c !== undefined
                        ? ` · Tw: ${al.temp_bulbo_humedo_c} °C`
                        : ''}
                    </p>
                  </div>

                  <div className="flex items-center gap-5 rounded-control border border-border bg-surface px-4 py-2.5">
                    <div>
                      <p className="text-xs text-muted">Prob. Helada</p>
                      <p className="text-lg font-bold tabular-nums text-content">{al.probabilidad_24h_pct}%</p>
                    </div>
                    <div className="h-8 w-px bg-border" />
                    <div>
                      <p className="text-xs text-muted">Tmin Estimada</p>
                      <p className="text-lg font-bold tabular-nums text-primary">{al.tmin_pronosticada_24h_c} °C</p>
                      {al.tmin_p10_c !== null && al.tmin_p10_c !== undefined && al.tmin_p90_c !== null && al.tmin_p90_c !== undefined && (
                        <p className="text-[10px] tabular-nums text-muted">
                          P10–P90: {al.tmin_p10_c} a {al.tmin_p90_c} °C
                        </p>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </Panel>
      </div>
    </div>
  )
}

/* ============================================================================
 * 3. MODELO PREDICTIVO (Multi-horizonte + Gráfico + Simulador + Riesgo Campaña)
 * ========================================================================== */
function PredictiveWorkspace() {
  const [searchParams] = useSearchParams()
  const districtQuery = searchParams.get('distrito')?.trim().toUpperCase() ?? ''
  const [distritos, setDistritos] = useState<Array<{ provincia_norm: string; distrito_norm: string }>>([])
  const [distrito, setDistrito] = useState(() => districtQuery || 'LOS MOROCHUCOS')
  const [cultivo, setCultivo] = useState('PAPA')
  const [usarSimulacion, setUsarSimulacion] = useState(false)
  const [tminSim, setTminSim] = useState<number>(0.5)
  const [hrSim, setHrSim] = useState<number>(42)

  const [pred, setPred] = useState<PrediccionIntegralResponse | null>(null)
  const [metricas, setMetricas] = useState<ModelMetricsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    if (districtQuery) setDistrito(districtQuery)
  }, [districtQuery])

  useEffect(() => {
    Promise.all([intelligenceApi.getGestionAgricola(), intelligenceApi.getMetricasModelos()]).then(([gestion, met]) => {
      if (gestion?.catalogo_distritos) {
        setDistritos(gestion.catalogo_distritos)
      }
      setMetricas(met)
    }).catch((cause) => console.error('No se pudieron cargar el catálogo o las métricas del modelo.', cause))
  }, [])

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(false)
    intelligenceApi
      .getPrediccionIntegral({
        distrito,
        cultivo,
        tmin_simulada: usarSimulacion ? tminSim : undefined,
        hr_simulada: usarSimulacion ? hrSim : undefined,
      })
      .then((res) => {
        if (active) setPred(res)
      })
      .catch((cause) => {
        console.error('No se pudo consultar el pronóstico.', cause)
        if (active) setError(true)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [distrito, cultivo, usarSimulacion, tminSim, hrSim, reload])

  const chartHorizontes = pred
    ? (['+1d', '+2d', '+3d'] as const).map((h, i) => ({
        horizonte: ['+24h (Mañana)', '+48h (Día 2)', '+72h (Día 3)'][i],
        probabilidad: pred.pronostico_heladas[h].probabilidad_helada_pct,
        tmin: pred.pronostico_heladas[h].tmin_estimada_c,
      }))
    : []
  const identicalHorizons = pred
    ? new Set((['+1d', '+2d', '+3d'] as const).map((h) => {
        const forecast = pred.pronostico_heladas[h]
        return `${forecast.probabilidad_helada_pct}|${forecast.tmin_estimada_c}`
      })).size === 1
    : false
  const selectedPrediction =
    pred &&
    normalizeSelection(pred.ubicacion.distrito) === normalizeSelection(distrito) &&
    normalizeSelection(pred.recomendaciones.cultivo) === normalizeSelection(cultivo)
      ? pred
      : null

  return (
    <div className="space-y-5">
      <Panel
        title="Configuración de inferencia y simulador de escenarios"
        subtitle="Selecciona distrito y cultivo para ejecutar los modelos calibrados en tiempo real"
      >
        <div className="predictive-settings-grid">
          <div className="predictive-field">
            <label htmlFor="predictive-district" className="predictive-field-label">
              <MapPin aria-hidden="true" />
              Distrito de análisis
            </label>
            <select
              id="predictive-district"
              value={distrito}
              onChange={(e) => setDistrito(e.target.value)}
              className="predictive-select"
            >
              {distritos.length > 0 ? (
                distritos.map((d) => (
                  <option key={`${d.provincia_norm}-${d.distrito_norm}`} value={d.distrito_norm}>
                    {d.distrito_norm} ({d.provincia_norm})
                  </option>
                ))
              ) : (
                <option value="LOS MOROCHUCOS">LOS MOROCHUCOS (CANGALLO)</option>
              )}
            </select>
            <p className="predictive-field-hint">Zona usada para consultar estaciones y condiciones locales.</p>
          </div>

          <div className="predictive-field">
            <label htmlFor="predictive-crop" className="predictive-field-label">
              <Sprout aria-hidden="true" />
              Cultivo evaluado
            </label>
            <select
              id="predictive-crop"
              value={cultivo}
              onChange={(e) => setCultivo(e.target.value)}
              className="predictive-select"
            >
              {Object.entries(cropCatalog).map(([value, crop]) => (
                <option key={value} value={value}>{crop.name}</option>
              ))}
            </select>
            <p className="predictive-field-hint">El umbral y las fases críticas corresponden al cultivo elegido.</p>
          </div>

          <label className={`simulation-toggle ${usarSimulacion ? 'is-active' : ''}`}>
            <span className="simulation-toggle-checkbox">
              <input
                type="checkbox"
                checked={usarSimulacion}
                onChange={(e) => setUsarSimulacion(e.target.checked)}
                aria-label="Activar simulador térmico manual"
              />
              <SlidersHorizontal aria-hidden="true" />
            </span>
            <span className="simulation-toggle-copy">
              <strong>Simulador térmico manual</strong>
              <span>Prueba escenarios ajustando Tmin y humedad.</span>
            </span>
            <span className="simulation-toggle-state">{usarSimulacion ? 'Activo' : 'Opcional'}</span>
          </label>

          <CropSelectionPreview
            crop={cultivo}
            threshold={selectedPrediction?.recomendaciones.umbral_helada_c}
            damageThreshold={selectedPrediction?.recomendaciones.umbral_dano_c}
            thresholdCriterion={selectedPrediction?.recomendaciones.criterio_umbral}
            referenceStage={selectedPrediction?.recomendaciones.etapa_referencia}
            stages={selectedPrediction?.recomendaciones.etapas_criticas}
            loading={loading}
            error={error}
          />
        </div>

        {usarSimulacion && (
          <div className="scenario-simulation-controls mt-4 grid gap-4 rounded-control border border-primary/30 bg-primary-soft p-4 sm:grid-cols-2" role="note">
            <p className="sm:col-span-2 text-xs font-semibold text-primary">Simulación: los resultados siguientes usan valores manuales y no son un pronóstico observado.</p>
            <div>
              <div className="flex justify-between text-xs font-semibold text-content">
                <span>Temperatura mínima actual simulada (Tmin)</span>
                <span className="text-primary">{tminSim.toFixed(1)} °C</span>
              </div>
              <input
                type="range"
                min={-6}
                max={12}
                step={0.5}
                value={tminSim}
                onChange={(e) => setTminSim(parseFloat(e.target.value))}
                className="mt-2 w-full accent-primary"
              />
            </div>
            <div>
              <div className="flex justify-between text-xs font-semibold text-content">
                <span>Humedad relativa simulada (HR)</span>
                <span className="text-primary">{hrSim}%</span>
              </div>
              <input
                type="range"
                min={15}
                max={100}
                step={1}
                value={hrSim}
                onChange={(e) => setHrSim(parseInt(e.target.value, 10))}
                className="mt-2 w-full accent-primary"
              />
            </div>
          </div>
        )}
      </Panel>

      {loading || !pred ? (
        <Panel title={error ? 'No se pudo obtener el pronóstico' : 'Ejecutando modelos...'} subtitle={error ? 'No se recibieron resultados de la API.' : 'Calculando probabilidades'}>
          <div className="flex items-center justify-center py-10 text-secondary">
            {error ? (
              <button type="button" onClick={() => setReload((value) => value + 1)} className="min-h-10 rounded-control bg-primary px-4 py-2 text-sm font-semibold text-white">Reintentar</button>
            ) : (
              <>
                <Loader2 className="mr-2 h-5 w-5 animate-spin text-primary" />
                Procesando variables meteorológicas...
              </>
            )}
          </div>
        </Panel>
      ) : (
        <>
          {identicalHorizons && (
            <p className="rounded-control border border-watch/30 bg-watch-soft px-4 py-3 text-xs leading-5 text-content" role="status">
              La API devolvió los mismos valores para 24, 48 y 72 horas. Se muestran sin modificarlos; no hay valores diferenciados por horizonte para confirmar.
            </p>
          )}
          <Panel
            title={`Pronóstico de heladas a corto plazo — ${pred.ubicacion.distrito}`}
            subtitle={`Estación de referencia: ${pred.ubicacion.estacion_referencia} (${pred.ubicacion.altitud_msnm} m s. n. m.) · Base: ${pred.ubicacion.fecha_base}`}
          >
            <div className="grid gap-4 lg:grid-cols-12">
              <div className="grid gap-3 md:grid-cols-3 lg:col-span-8">
                {(['+1d', '+2d', '+3d'] as const).map((horizonte, idx) => {
                  const hData = pred.pronostico_heladas[horizonte]
                  const titulos = ['Mañana (+24h)', 'Pasado mañana (+48h)', 'Día 3 (+72h)']
                  return (
                    <div key={horizonte} className={`model-horizon-card model-horizon-card-${idx} rounded-control border border-border bg-app p-4 shadow-panel`}>
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold uppercase tracking-wide text-secondary">{titulos[idx]}</span>
                        <StatusBadge status={riskToBadgeStatus(hData.nivel_riesgo)}>{hData.nivel_riesgo}</StatusBadge>
                      </div>
                      <div className="mt-3 flex items-baseline justify-between">
                        <div>
                          <p className="text-xs text-muted">Prob. Helada</p>
                          <p className="text-2xl font-bold tabular-nums text-content">{hData.probabilidad_helada_pct}%</p>
                        </div>
                        <div className="text-right">
                          <p className="text-xs text-muted">Tmin Est.</p>
                          <p className="flex items-center justify-end gap-1 text-xl font-bold tabular-nums text-primary">
                            <ThermometerSnowflake className="h-4 w-4" />
                            {hData.tmin_estimada_c} °C
                          </p>
                          {hData.tmin_p10_c !== null && hData.tmin_p10_c !== undefined && hData.tmin_p90_c !== null && hData.tmin_p90_c !== undefined && (
                            <p className="mt-0.5 text-[11px] font-medium tabular-nums text-secondary">
                              P10–P90: {hData.tmin_p10_c} a {hData.tmin_p90_c} °C
                            </p>
                          )}
                        </div>
                      </div>
                      <p className="mt-3 border-t border-border pt-2 text-[11px] text-muted">{hData.modelo}</p>
                    </div>
                  )
                })}
              </div>

              <div className="model-evolution-chart h-48 rounded-control border border-border bg-surface p-3 lg:col-span-4">
                <p className="mb-1 text-xs font-semibold text-secondary">Evolución de probabilidad (%)</p>
                <ResponsiveContainer width="100%" height="88%">
                  <BarChart data={chartHorizontes} margin={{ top: 6, right: 8, left: -24, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="2 4" vertical={false} />
                    <XAxis dataKey="horizonte" tick={{ fontSize: 11 }} axisLine={false} tickLine={false} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} axisLine={false} tickLine={false} />
                    <Tooltip
                      formatter={(value, name) => [
                        name === 'Prob. Helada (%)' ? `${value ?? ''}%` : `${value ?? ''} °C`,
                        String(name ?? ''),
                      ]}
                    />
                    <Bar dataKey="probabilidad" name="Prob. Helada (%)" fill="#0284C7" radius={[4, 4, 0, 0]} maxBarSize={28} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </Panel>

          {pred.fisica_andina && (
            <Panel
              title="Física Agrometeorológica Andina (FAO-56) y Fenología Dinámica (GDD)"
              subtitle={`Motor ${pred.modelo_version ?? 'Hybrid-MOS-Regional-v2'} · Temperatura de bulbo húmedo ajustada por presión barométrica de altura`}
            >
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-control border border-border bg-app p-3.5">
                  <p className="text-xs text-muted">Bulbo húmedo Tw (+24h)</p>
                  <p className="mt-1 text-xl font-bold tabular-nums text-primary">
                    {pred.fisica_andina.temp_bulbo_humedo_24h_c ?? '—'} °C
                  </p>
                  <p className="mt-1 text-[11px] text-muted">
                    HR ref: {pred.fisica_andina.hr_referencia_pct ?? '—'}%
                  </p>
                </div>
                <div className="rounded-control border border-border bg-app p-3.5">
                  <p className="text-xs text-muted">Clasificación psicrométrica</p>
                  <p className="mt-1 text-lg font-bold text-content">
                    {(pred.fisica_andina.tipo_helada_24h ?? 'SIN_HELADA').replace('_', ' ')}
                  </p>
                  <p className="mt-1 text-[11px] text-muted">
                    {pred.fisica_andina.tipo_helada_24h === 'HELADA_NEGRA'
                      ? 'Aire seco: alta letalidad celular'
                      : pred.fisica_andina.tipo_helada_24h === 'HELADA_BLANCA'
                        ? 'Escarcha con calor latente'
                        : 'Sin congelación foliar prevista'}
                  </p>
                </div>
                {pred.fisica_andina.fenologia_gdd && (
                  <>
                    <div className="rounded-control border border-border bg-app p-3.5">
                      <p className="text-xs text-muted">GDD acumulado · Etapa</p>
                      <p className="mt-1 text-xl font-bold tabular-nums text-content">
                        {pred.fisica_andina.fenologia_gdd.gdd_acumulado} °C·d
                      </p>
                      <p className="mt-1 text-[11px] font-medium text-secondary">
                        {pred.fisica_andina.fenologia_gdd.etapa_fenologica}
                      </p>
                    </div>
                    <div className="rounded-control border border-border bg-app p-3.5">
                      <p className="text-xs text-muted">Riesgo fenológico · Umbral</p>
                      <div className="mt-1 flex items-center gap-2">
                        <StatusBadge
                          status={riskTone(pred.fisica_andina.fenologia_gdd.nivel_riesgo_fenologico)}
                        >
                          {riskLabel(pred.fisica_andina.fenologia_gdd.nivel_riesgo_fenologico)}
                        </StatusBadge>
                      </div>
                      <p className="mt-1 text-[11px] text-muted">
                        Alerta {pred.fisica_andina.fenologia_gdd.umbral_alerta_lt10_c} °C · Severo {pred.fisica_andina.fenologia_gdd.umbral_severo_lt50_c} °C
                      </p>
                    </div>
                  </>
                )}
              </div>
            </Panel>
          )}

          <Panel
            title={`Riesgo de pérdida significativa en campaña (${pred.riesgo_campana.campana_evaluada})`}
            subtitle="Modelo Random Forest validado bajo esquema Leave-One-Campaign-Out (ventana fenológica Sep-Abr)"
          >
            <div className="grid gap-4 lg:grid-cols-12">
              <div className="campaign-risk-summary flex flex-col justify-between rounded-control border border-border bg-app p-4 lg:col-span-4">
                <div>
                  <p className="text-xs font-semibold uppercase text-secondary">Probabilidad de siniestro agrícola</p>
                  <p className="mt-2 text-3xl font-bold tabular-nums text-content">
                    {pred.riesgo_campana.probabilidad_perdida_pct === null
                      ? 'Sin dato'
                      : `${pred.riesgo_campana.probabilidad_perdida_pct}%`}
                  </p>
                </div>
                <div className="mt-3">
                  {pred.riesgo_campana.nivel_riesgo ? (
                    <StatusBadge status={riskToBadgeStatus(pred.riesgo_campana.nivel_riesgo)}>
                      Riesgo de campaña {riskLabel(pred.riesgo_campana.nivel_riesgo)}
                    </StatusBadge>
                  ) : (
                    <p className="text-xs text-secondary">
                      La DRA Ayacucho no registra campañas para este distrito; no se estima la pérdida.
                    </p>
                  )}
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2 lg:col-span-8 lg:grid-cols-4">
                <div className="campaign-indicator campaign-indicator-0 rounded-control border border-border p-3.5">
                  <p className="text-xs text-muted">Días helada (Sep-Abr)</p>
                  <p className="mt-1.5 text-xl font-bold tabular-nums text-content">
                    {pred.riesgo_campana.indicadores_fenologicos.dias_helada_sep_abr} d
                  </p>
                </div>
                <div className="campaign-indicator campaign-indicator-1 rounded-control border border-border p-3.5">
                  <p className="text-xs text-muted">Tmin absoluta campaña</p>
                  <p className="mt-1.5 text-xl font-bold tabular-nums text-content">
                    {pred.riesgo_campana.indicadores_fenologicos.tmin_absoluta_c} °C
                  </p>
                </div>
                <div className="campaign-indicator campaign-indicator-2 rounded-control border border-border p-3.5">
                  <p className="text-xs text-muted">Días secos consec. (CDD)</p>
                  <p className="mt-1.5 text-xl font-bold tabular-nums text-content">
                    {pred.riesgo_campana.indicadores_fenologicos.dias_secos_consecutivos} d
                  </p>
                </div>
                <div className="campaign-indicator campaign-indicator-3 rounded-control border border-border p-3.5">
                  <p className="text-xs text-muted">SPI-3 mínimo crítico</p>
                  <p className="mt-1.5 text-xl font-bold tabular-nums text-content">
                    {pred.riesgo_campana.indicadores_fenologicos.spi3_minimo}
                  </p>
                </div>
              </div>
            </div>
          </Panel>
        </>
      )}

      {metricas && (
        <details className="validation-details rounded-panel border border-border bg-surface">
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-4 text-sm font-semibold text-content">
            <span>Metodología y validación del modelo</span>
            <ChevronDown aria-hidden="true" className="h-4 w-4 text-muted" />
          </summary>
        <Panel
          title="Métricas de validación"
          subtitle="Detalle metodológico de los modelos"
          className="border-0 shadow-none"
        >
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="validation-metric validation-metric-0 rounded-control border border-border bg-app p-4 shadow-panel">
              <p className="text-xs text-secondary">Error térmico +24h (MAE)</p>
              <p className="mt-1.5 text-xl font-bold tabular-nums text-content">
                ±{metricas.modelo_heladas.horizontes.h1?.mae_tmin_c} °C
              </p>
              <p className="mt-1 text-xs text-muted">
                {metricas.modelo_heladas.modelo_version ?? 'Hybrid-MOS-Regional-v2'}
                {metricas.modelo_heladas.horizontes.h1?.roc_auc_helada
                  ? ` (AUC ${metricas.modelo_heladas.horizontes.h1.roc_auc_helada})`
                  : ''}
              </p>
            </div>
            <div className="validation-metric validation-metric-1 rounded-control border border-border bg-app p-4 shadow-panel">
              <p className="text-xs text-secondary">Error térmico +48h / +72h</p>
              <p className="mt-1.5 text-xl font-bold tabular-nums text-content">
                ±{metricas.modelo_heladas.horizontes.h2?.mae_tmin_c} / ±{metricas.modelo_heladas.horizontes.h3?.mae_tmin_c} °C
              </p>
              <p className="mt-1 text-xs text-muted">
                {metricas.modelo_heladas.horizontes.h1?.cobertura_conformal_80_pct
                  ? `Cobertura conformal P10–P90: ${metricas.modelo_heladas.horizontes.h1.cobertura_conformal_80_pct}%`
                  : 'Periodo ciego out-of-time'}
              </p>
            </div>
            <div className="validation-metric validation-metric-2 rounded-control border border-border bg-app p-4 shadow-panel">
              <p className="text-xs text-secondary">ROC-AUC Campaña (LOCO)</p>
              <p className="mt-1.5 text-xl font-bold tabular-nums text-content">
                {metricas.modelo_riesgo_campana.roc_auc_loco}
              </p>
              <p className="mt-1 text-xs text-muted">{metricas.modelo_riesgo_campana.ganador}</p>
            </div>
            <div className="validation-metric validation-metric-3 rounded-control border border-border bg-app p-4 shadow-panel">
              <p className="text-xs text-secondary">Detección Siniestros (POD)</p>
              <p className="mt-1.5 text-xl font-bold tabular-nums text-content">
                {(metricas.modelo_riesgo_campana.pod_recall * 100).toFixed(1)}%
              </p>
              <p className="mt-1 text-xs text-muted">Brier Score: {metricas.modelo_riesgo_campana.brier_score}</p>
            </div>
          </div>
        </Panel>
        </details>
      )}
    </div>
  )
}

/* ============================================================================
 * 4. MODELO PRESCRIPTIVO (Recomendaciones Agronómicas)
 * ========================================================================== */
function RecommendationsWorkspace() {
  const [distritos, setDistritos] = useState<Array<{ provincia_norm: string; distrito_norm: string }>>([])
  const [distrito, setDistrito] = useState('CHIARA')
  const [cultivo, setCultivo] = useState('PAPA')
  const [pred, setPred] = useState<PrediccionIntegralResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [reload, setReload] = useState(0)
  const [dryPeriod, setDryPeriod] = useState<ReturnType<typeof findLongestDryPeriod>>(null)
  const [periodLoading, setPeriodLoading] = useState(false)
  const [periodError, setPeriodError] = useState(false)

  useEffect(() => {
    intelligenceApi.getGestionAgricola().then((gestion) => {
      if (gestion?.catalogo_distritos) setDistritos(gestion.catalogo_distritos)
    }).catch((cause) => console.error('No se pudo cargar el catálogo de distritos.', cause))
  }, [])

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(false)
    intelligenceApi
      .getPrediccionIntegral({ distrito, cultivo })
      .then((res) => {
        if (active) setPred(res)
      })
      .catch((cause) => {
        console.error('No se pudo generar la recomendación agrícola.', cause)
        if (active) setError(true)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [distrito, cultivo, reload])

  useEffect(() => {
    const stationId = pred?.ubicacion.estacion_id
    if (!stationId) return
    let active = true
    setPeriodLoading(true)
    setPeriodError(false)
    setDryPeriod(null)
    intelligenceApi.getMonitoreo(stationId, 365)
      .then((response) => {
        if (active) setDryPeriod(findLongestDryPeriod(response.serie_diaria))
      })
      .catch((cause) => {
        console.error('No se pudo verificar el periodo de días secos.', cause)
        if (active) setPeriodError(true)
      })
      .finally(() => {
        if (active) setPeriodLoading(false)
      })
    return () => {
      active = false
    }
  }, [pred?.ubicacion.estacion_id])

  const selectedCrop = cropCatalog[normalizeSelection(cultivo)] ?? { name: cultivo, family: 'Cultivo priorizado' }

  return (
    <div className="grid gap-5 xl:grid-cols-12">
      <Panel
        title="Recomendaciones agronómicas activas"
        subtitle="Protocolos de mitigación generados a partir del pronóstico de heladas e índices de sequía"
        className="prescription-results-panel order-last xl:col-span-8"
      >
        {loading || !pred ? (
          <div className="flex items-center justify-center py-10 text-secondary">
            {error ? (
              <button type="button" onClick={() => setReload((value) => value + 1)} className="min-h-10 rounded-control bg-primary px-4 py-2 text-sm font-semibold text-white">Reintentar</button>
            ) : (
              <>
                <Loader2 className="mr-2 h-5 w-5 animate-spin text-primary" />
                Generando recomendaciones...
              </>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="prescription-result-context">
              <div className="prescription-context-item">
                <MapPin aria-hidden="true" />
                <span><small>Zona evaluada</small><strong>{pred.ubicacion.distrito} · {pred.ubicacion.provincia}</strong></span>
              </div>
              <div className="prescription-context-item">
                <CalendarDays aria-hidden="true" />
                <span><small>Datos base</small><strong>{pred.ubicacion.fecha_base}</strong></span>
              </div>
              <div className="prescription-context-item prescription-context-item-threshold">
                <ThermometerSnowflake aria-hidden="true" />
                <span>
                  <small>Umbral de {selectedCrop.name}{pred.recomendaciones.etapa_referencia ? ` · ${pred.recomendaciones.etapa_referencia}` : ''}</small>
                  <strong>{pred.recomendaciones.umbral_helada_c} °C</strong>
                </span>
              </div>
            </div>

            {pred.recomendaciones.acciones.map((acc, index) => (
              <article key={index} className={`recommendation-action-card recommendation-action-card-${index} rounded-control border border-border bg-surface p-4 shadow-panel`}>
                <div className="prescription-action-heading">
                  <span className={`prescription-action-icon ${acc.amenaza === 'CONDICIONES ESTABLES' ? 'is-success' : ''}`}>
                    {acc.amenaza === 'CONDICIONES ESTABLES'
                      ? <CheckCircle2 aria-hidden="true" />
                      : <AlertTriangle aria-hidden="true" />}
                  </span>
                  <StatusBadge status={acc.amenaza === 'CONDICIONES ESTABLES' ? 'success' : 'watch'}>
                    {acc.amenaza}
                  </StatusBadge>
                </div>
                <p className="prescription-action-copy">{acc.recomendacion}</p>
              </article>
            ))}

            <div className="prescription-stages-card recommendation-stages rounded-control border border-border bg-app p-4">
              <div className="prescription-stages-heading">
                <span><Wheat aria-hidden="true" /></span>
                <div>
                  <p>Etapas de mayor sensibilidad</p>
                  <span>{selectedCrop.name} · ciclo fenológico</span>
                </div>
              </div>
              <div className="prescription-stage-list">
                {pred.recomendaciones.etapas_criticas.map((etapa) => (
                  <span key={etapa} className="prescription-stage-chip">{etapa}</span>
                ))}
              </div>
            </div>

            <div className="prescription-dry-period-note rounded-control border border-border bg-app p-4 text-xs leading-5 text-secondary" role="note">
              <div className="prescription-dry-period-heading">
                <Activity aria-hidden="true" />
                <p>Periodo de días secos verificado</p>
              </div>
              {periodLoading ? (
                <p className="mt-1">Contrastando el conteo del modelo con precipitación diaria observada.</p>
              ) : periodError ? (
                <p className="mt-1">No se pudo consultar la serie diaria; la API reporta {pred.riesgo_campana.indicadores_fenologicos.dias_secos_consecutivos} días, pero no entrega sus fechas.</p>
              ) : dryPeriod && dryPeriod.count === pred.riesgo_campana.indicadores_fenologicos.dias_secos_consecutivos ? (
                <p className="mt-1">{dryPeriod.count} días con precipitación menor a 1 mm/día: {dryPeriod.start} a {dryPeriod.end}. Coincide con el conteo informado por el modelo.</p>
              ) : (
                <p className="mt-1">
                  La API informa {pred.riesgo_campana.indicadores_fenologicos.dias_secos_consecutivos} días como máximo de los últimos ocho índices mensuales, no como racha actual.
                  {dryPeriod
                    ? ` La serie diaria observada registra una racha máxima distinta de ${dryPeriod.count} días (${dryPeriod.start} a ${dryPeriod.end}); no se asigna ese periodo al valor del modelo.`
                    : ' No se encontró una racha coincidente en las observaciones diarias disponibles; no se inventa un intervalo.'}
                </p>
              )}
            </div>
          </div>
        )}
      </Panel>

      <Panel
        title="Define tu escenario"
        subtitle="Elige la zona y el cultivo para personalizar el análisis"
        className="prescription-config-panel order-first xl:col-span-4 xl:self-start"
      >
        <div className="prescription-query-grid">
          <div className="prescription-query-field">
            <label htmlFor="prescription-district" className="prescription-field-label">
              <MapPin aria-hidden="true" />
              Distrito de análisis
            </label>
            <select
              id="prescription-district"
              value={distrito}
              onChange={(e) => setDistrito(e.target.value)}
              className="prescription-select"
            >
              {distritos.length > 0 ? (
                distritos.map((d) => (
                  <option key={`${d.provincia_norm}-${d.distrito_norm}`} value={d.distrito_norm}>
                    {d.distrito_norm} ({d.provincia_norm})
                  </option>
                ))
              ) : (
                <option value="CHIARA">CHIARA</option>
              )}
            </select>
            <p className="prescription-field-hint">Ubicación que define la estación y el contexto agroclimático.</p>
          </div>

          <div className="prescription-query-field">
            <label htmlFor="prescription-crop" className="prescription-field-label">
              <Sprout aria-hidden="true" />
              Cultivo evaluado
            </label>
            <select
              id="prescription-crop"
              value={cultivo}
              onChange={(e) => setCultivo(e.target.value)}
              className="prescription-select"
            >
              {Object.entries(cropCatalog).map(([value, crop]) => (
                <option key={value} value={value}>{crop.name}</option>
              ))}
            </select>
            <p className="prescription-field-hint">El pronóstico y las recomendaciones se filtran por este cultivo.</p>
          </div>

          <div className={`prescription-selected-crop crop-selection-preview-${normalizeSelection(cultivo).toLocaleLowerCase('es-PE').replace(/\s+/g, '-')}`}>
            <CropIconBadge crop={cultivo} />
            <div className="min-w-0">
              <p>Cultivo seleccionado</p>
              <strong>{selectedCrop.name}</strong>
              <span>{selectedCrop.family} · {distrito}</span>
            </div>
          </div>

          {pred && (
            <div className="prescription-query-summary">
              <div>
                <span className="text-secondary">Estación base</span>
                <span className="font-semibold text-content">{pred.ubicacion.estacion_referencia}</span>
              </div>
              <div>
                <span className="text-secondary">Riesgo helada +24h</span>
                <span className="font-semibold text-content">
                  {pred.pronostico_heladas['+1d'].probabilidad_helada_pct}%
                </span>
              </div>
              <div>
                <span className="text-secondary">Riesgo campaña</span>
                <span className="font-semibold text-content">
                  {pred.riesgo_campana.probabilidad_perdida_pct === null ? 'Sin datos DRA' : `${pred.riesgo_campana.probabilidad_perdida_pct}%`}
                </span>
              </div>
            </div>
          )}
        </div>
      </Panel>
    </div>
  )
}

/* ============================================================================
 * 5. GESTIÓN DE DATASETS (Auditoría WMO-No. 488 / WMO-No. 1203)
 * ========================================================================== */
function DatasetsWorkspace() {
  const [datasets, setDatasets] = useState<DatasetSummary[]>([])
  const [syncInfo, setSyncInfo] = useState<{
    hora_programada: string
    proxima_ejecucion: string
  } | null>(null)
  const [syncMsg, setSyncMsg] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [syncError, setSyncError] = useState(false)

  const cargarTodo = async () => {
    setLoading(true)
    setLoadError(false)
    try {
      const [ds, st] = await Promise.all([intelligenceApi.getDatasets(), intelligenceApi.getSyncStatus()])
      setDatasets(ds)
      setSyncInfo(st)
    } catch (cause) {
      console.error('No se pudo cargar el catálogo de datasets.', cause)
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    cargarTodo()
  }, [])

  const handleSyncNow = async () => {
    setSyncing(true)
    setSyncMsg(null)
    setSyncError(false)
    try {
      const res = await intelligenceApi.triggerSync()
      setSyncMsg(
        `Sincronización completada hasta ${res.fecha_cierre_sinoptico}: ${res.registros_procesados} registros validados (${(res.fuentes_utilizadas || []).join(', ') || 'al día'}).`,
      )
      await cargarTodo()
    } catch (cause) {
      console.error('Falló la sincronización de datasets.', cause)
      setSyncError(true)
      setSyncMsg('No se pudo completar la sincronización remota en este momento.')
    } finally {
      setSyncing(false)
    }
  }

  const totalValidos = datasets.reduce((acc, d) => acc + d.dias_validos_omm, 0)
  const totalCalendario = datasets.reduce((acc, d) => acc + d.total_dias_calendario, 0)

  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="dataset-stat-card dataset-stat-card-0 rounded-panel border border-border bg-surface p-4 shadow-panel">
          <div className="flex items-start justify-between gap-3">
            <p className="text-xs font-bold text-secondary">Registros diarios validados</p>
            <span className="dataset-stat-icon"><Database aria-hidden="true" className="h-5 w-5" /></span>
          </div>
          <p className="mt-1 text-2xl font-bold tabular-nums text-content">
            {totalValidos.toLocaleString('es-PE')}
          </p>
          <p className="mt-1 text-xs text-muted">De {totalCalendario.toLocaleString('es-PE')} días calendario</p>
        </div>
        <div className="dataset-stat-card dataset-stat-card-1 rounded-panel border border-border bg-surface p-4 shadow-panel">
          <div className="flex items-start justify-between gap-3">
            <p className="text-xs font-bold text-secondary">Ingesta automática diaria</p>
            <span className="dataset-stat-icon"><RefreshCw aria-hidden="true" className="h-5 w-5" /></span>
          </div>
          <p className="mt-1 text-lg font-bold text-primary">
            {syncInfo?.hora_programada ?? '07:30 America/Lima'}
          </p>
          <p className="mt-1 text-xs text-muted">
            Próxima ejecución: {syncInfo?.proxima_ejecucion ?? 'Programada'}
          </p>
        </div>
        <div className="dataset-stat-card dataset-stat-card-2 rounded-panel border border-border bg-surface p-4 shadow-panel">
          <div className="flex items-start justify-between gap-3">
            <p className="text-xs font-bold text-secondary">Fuentes oficiales integradas</p>
            <span className="dataset-stat-icon"><Layers aria-hidden="true" className="h-5 w-5" /></span>
          </div>
          <p className="mt-1 text-lg font-bold text-content">
            {Array.from(new Set(datasets.flatMap((dataset) => Object.keys(dataset.fuentes_por_estacion ?? {}))))
              .map(formatObservationSource)
              .join(' · ') || 'Fuente por verificar'}
          </p>
          <p className="mt-1 text-xs text-muted">Procedencia real por estación; la cobertura temporal se indica en la tabla.</p>
        </div>
      </div>

      {syncMsg && (
        <div role={syncError ? 'alert' : 'status'} className={`rounded-control border px-4 py-3 text-xs font-medium text-content ${syncError ? 'border-danger/30 bg-danger-soft' : 'border-primary/30 bg-primary-soft'}`}>
          {syncMsg}
        </div>
      )}

      <Panel
        title="Catálogo de datasets validados"
        subtitle="Series meteorológicas auditadas en PostgreSQL y listas para descarga CSV"
        action={
          <button
            type="button"
            onClick={handleSyncNow}
            disabled={syncing}
            className="inline-flex items-center gap-2 rounded-control bg-primary px-3.5 py-2 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {syncing ? 'Sincronizando SENAMHI...' : 'Sincronizar ahora (SENAMHI / Open-Meteo)'}
          </button>
        }
      >
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead className="border-b border-border bg-app text-xs uppercase tracking-wide text-secondary">
              <tr>
                {['Dataset / Estación', 'Fuente', 'Cobertura Temporal', 'Días Válidos OMM', 'Calidad', 'Descarga'].map(
                  (heading) => (
                    <th scope="col" key={heading} className="px-3 py-3 font-semibold">
                      {heading}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-3 py-10 text-center text-secondary">
                    <Loader2 className="mr-2 inline h-5 w-5 animate-spin text-primary" />
                    Cargando auditoría de datasets...
                  </td>
                </tr>
              ) : loadError ? (
                <tr>
                  <td colSpan={6} className="px-3 py-10 text-center">
                    <p className="mb-3 text-sm text-danger">No se pudo cargar el catálogo.</p>
                    <button type="button" onClick={() => void cargarTodo()} className="min-h-9 rounded-control bg-primary px-3 text-xs font-semibold text-white">Reintentar</button>
                  </td>
                </tr>
              ) : datasets.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-12">
                    <EmptyState
                      icon={Database}
                      title="Catálogo vacío"
                      description="No se encontraron registros de auditoría en el servidor."
                      className="min-h-40"
                    />
                  </td>
                </tr>
              ) : (
                datasets.map((ds) => (
                  <tr key={ds.estacion_id} className="hover:bg-app/60">
                    <td className="px-3 py-3.5">
                      <p className="font-semibold text-content">
                        {ds.nombre} ({ds.estacion_id})
                      </p>
                      <p className="text-xs text-muted">{ds.altitud_msnm} m s. n. m.</p>
                    </td>
                    <td className="px-3 py-3.5 text-secondary">
                      <div className="space-y-1">
                        {Object.entries(ds.fuentes_por_estacion ?? {}).length > 0
                          ? Object.entries(ds.fuentes_por_estacion).map(([source, count]) => (
                            <p key={source} className="whitespace-nowrap text-xs">
                              {formatObservationSource(source)} · {count.toLocaleString('es-PE')}
                            </p>
                          ))
                          : <p className="text-xs">{formatObservationSource(ds.fuente)}</p>}
                      </div>
                    </td>
                    <td className="px-3 py-3.5 tabular-nums text-secondary">
                      {ds.fecha_inicio} &rarr; {ds.fecha_fin}
                    </td>
                    <td className="px-3 py-3.5 tabular-nums text-content">
                      {ds.dias_validos_omm.toLocaleString('es-PE')} / {ds.total_dias_calendario.toLocaleString('es-PE')} d
                    </td>
                    <td className="px-3 py-3.5">
                      <StatusBadge status="neutral">
                        {ds.completitud_pct}% OMM
                      </StatusBadge>
                    </td>
                    <td className="px-3 py-3.5">
                      <a
                        href={intelligenceApi.getUrlExportarCsv(ds.estacion_id)}
                        download
                        className="inline-flex items-center gap-1.5 rounded-control border border-border bg-surface px-2.5 py-1.5 text-xs font-semibold text-primary transition hover:bg-app"
                      >
                        <Download className="h-3.5 w-3.5" />
                        CSV
                      </a>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  )
}

/* ============================================================================
 * 6. GESTIÓN AGRÍCOLA (Cultivos, Calendario Regional y Estadísticas DRA)
 * ========================================================================== */
function AgricultureWorkspace() {
  const [data, setData] = useState<{
    cultivos_priorizados: Record<
      string,
      {
        umbral_helada_c: number
        umbral_dano_c?: number
        etapas_criticas: string[]
        acciones: Record<string, string>
        fenologia_gdd?: boolean
        fuente_umbral?: string
        etapa_mas_sensible?: { etapa: string }
        etapas?: Array<{
          etapa: string
          gdd_min: number
          gdd_max: number | null
          umbral_alerta_c: number
          umbral_dano_c: number
        }>
      }
    >
    estadisticas_provinciales_dra: Array<{
      provincia_norm: string
      distritos: number
      sup_sembrada_total_ha: number
      sup_perdida_total_ha: number
      pct_perdida_media: number
    }>
  } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [sortDescending, setSortDescending] = useState(true)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(false)
    intelligenceApi
      .getGestionAgricola()
      .then((res) => {
        if (active) setData(res)
      })
      .catch((cause) => {
        console.error('No se pudo cargar la gestión agrícola.', cause)
        if (active) setError(true)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [reload])

  if (loading || !data) {
    return (
      <Panel title={error ? 'No se pudo cargar la gestión agrícola' : 'Cargando gestión agrícola...'} subtitle={error ? 'Comprueba la conexión e inténtalo nuevamente.' : 'Consultando estadísticas de DRA Ayacucho'}>
        <div className="flex items-center justify-center py-10 text-secondary">
          {error
            ? <button type="button" onClick={() => setReload((value) => value + 1)} className="min-h-10 rounded-control bg-primary px-4 py-2 text-sm font-semibold text-white">Reintentar</button>
            : <><Loader2 className="mr-2 h-5 w-5 animate-spin text-primary" />Cargando fichas de cultivo...</>}
        </div>
      </Panel>
    )
  }

  const calendarioCampana = [
    { etapa: 'Preparación y Siembra', meses: 'Ago – Oct', riesgo: 'Déficit hídrico inicial (CDD)', icon: Sprout },
    { etapa: 'Emergencia y Desarrollo Vegetativo', meses: 'Nov – Ene', riesgo: 'Granizadas y veranillos', icon: Wheat },
    { etapa: 'Floración y Tuberización (Crítica)', meses: 'Ene – Mar', riesgo: 'Heladas radiativas y sequía intra-estival', icon: ThermometerSnowflake },
    { etapa: 'Maduración y Cosecha', meses: 'Abr – Jun', riesgo: 'Heladas tempranas de otoño', icon: CheckCircle2 },
  ]
  const provinciasOrdenadas = [...data.estadisticas_provinciales_dra].sort((a, b) =>
    sortDescending
      ? b.pct_perdida_media - a.pct_perdida_media
      : a.pct_perdida_media - b.pct_perdida_media,
  )
  const maxLoss = Math.max(1, ...provinciasOrdenadas.map((provincia) => provincia.pct_perdida_media))

  return (
    <div className="space-y-5">
      <div className="grid gap-5 xl:grid-cols-12">
        <Panel
          title="Cultivos priorizados en Ayacucho"
          subtitle="Umbrales críticos de helada y ventanas de sensibilidad fenológica"
          className="xl:col-span-6"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            {Object.entries(data.cultivos_priorizados).map(([nombre, info], index) => {
              const cropKey = normalizeSelection(nombre)
              const crop = cropCatalog[cropKey] ?? { name: nombre, family: 'Cultivo priorizado' }

              return (
                <article key={nombre} className={`crop-priority-card crop-priority-card-${index % 4} crop-selection-preview-${cropKey.toLocaleLowerCase('es-PE').replace(/\s+/g, '-')} rounded-control border border-border bg-app p-4 shadow-panel`}>
                  <div className="crop-priority-heading">
                    <CropIconBadge crop={cropKey} />
                    <div className="min-w-0">
                      <h3>{crop.name}</h3>
                      <p>{crop.family}</p>
                    </div>
                  </div>
                  <div className="crop-priority-threshold">
                    <ThermometerSnowflake aria-hidden="true" />
                    <span>
                      {info.fenologia_gdd
                        ? `Umbral de alerta · ${info.etapa_mas_sensible?.etapa ?? 'etapa más sensible'}`
                        : 'Umbral referencial (sin GDD)'}
                    </span>
                    <strong>{info.umbral_helada_c} °C</strong>
                  </div>
                  {info.etapas && info.etapas.length > 0 && (
                    <table className="crop-stage-table">
                      <caption className="sr-only">Umbrales de helada por etapa fenológica de {crop.name}</caption>
                      <thead>
                        <tr>
                          <th scope="col">Etapa (GDD)</th>
                          <th scope="col">Alerta</th>
                          <th scope="col">Daño</th>
                        </tr>
                      </thead>
                      <tbody>
                        {info.etapas.map((stage) => (
                          <tr key={stage.etapa} className={stage.etapa === info.etapa_mas_sensible?.etapa ? 'crop-stage-critical' : undefined}>
                            <th scope="row">
                              {stage.etapa}
                              <small>{stage.gdd_max === null ? `≥ ${stage.gdd_min}` : `${stage.gdd_min}–${stage.gdd_max}`}</small>
                            </th>
                            <td>{stage.umbral_alerta_c} °C</td>
                            <td>{stage.umbral_dano_c} °C</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  <p className="crop-priority-stages-label">Etapas críticas</p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {info.etapas_criticas.map((et) => (
                      <span key={et} className="crop-priority-stage">{et}</span>
                    ))}
                  </div>
                </article>
              )
            })}
          </div>
        </Panel>

        <Panel
          title="Balance provincial de campañas (DRA Ayacucho)"
          subtitle="Superficie sembrada acumulada, superficie perdida y tasa media de siniestro"
          className="xl:col-span-6"
        >
          <div className="agriculture-balance-table-wrap overflow-x-auto">
            <table className="agriculture-balance-table w-full text-left text-sm">
              <thead className="border-b border-border bg-app text-xs uppercase text-secondary">
                <tr>
                  <th scope="col" className="px-3 py-2.5 font-semibold">Provincia</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">Distritos</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">Sembrado (ha)</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">Perdido (ha)</th>
                  <th scope="col" className="px-3 py-2.5 text-right">
                    <button type="button" onClick={() => setSortDescending((value) => !value)} className="font-semibold hover:text-primary" aria-label="Ordenar por porcentaje de pérdida">
                      % Pérdida {sortDescending ? '↓' : '↑'}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {provinciasOrdenadas.map((prov) => (
                  <tr key={prov.provincia_norm} className="hover:bg-app/60">
                    <td className="px-3 py-2.5 font-semibold text-content">{prov.provincia_norm}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-secondary">
                      <span className="agriculture-table-value agriculture-table-value-district">{prov.distritos}</span>
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-secondary">
                      <span className="agriculture-table-value agriculture-table-value-planted">
                        <Sprout aria-hidden="true" />
                        {prov.sup_sembrada_total_ha.toLocaleString('es-PE')}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-danger">
                      <span className="agriculture-table-value agriculture-table-value-lost">
                        <AlertTriangle aria-hidden="true" />
                        {prov.sup_perdida_total_ha.toLocaleString('es-PE')}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums font-semibold text-content">
                      <div className="agriculture-loss-metric">
                        <span>{prov.pct_perdida_media}%</span>
                        <div
                          className="agriculture-loss-progress"
                          role="meter"
                          aria-label={`Pérdida relativa para ${prov.provincia_norm}`}
                          aria-valuemin={0}
                          aria-valuemax={maxLoss}
                          aria-valuenow={prov.pct_perdida_media}
                        >
                          <div style={{ width: `${Math.min(100, (prov.pct_perdida_media / maxLoss) * 100)}%` }} />
                        </div>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>

      <Panel
        title="Calendario fenológico de campaña agrícola (Sierra de Ayacucho)"
        subtitle="Ventana de monitoreo integrada en el modelo predictivo de riesgo de campaña (Sep – Abr)"
      >
        <div className="relative grid gap-3 sm:grid-cols-2 lg:grid-cols-4 before:absolute before:left-3 before:top-3 before:hidden before:h-px before:w-[calc(100%-1.5rem)] before:bg-border lg:before:block">
          {calendarioCampana.map((fase, index) => (
            <article key={fase.etapa} className={`agriculture-season-card agriculture-season-card-${index} relative rounded-control border border-border bg-app p-4`}>
              <div className="agriculture-season-topline">
                <span className="agriculture-season-icon"><fase.icon aria-hidden="true" /></span>
                <span className="agriculture-season-months"><CalendarDays aria-hidden="true" />{fase.meses}</span>
                <span className="agriculture-season-index">0{index + 1}</span>
              </div>
              <h3>{fase.etapa}</h3>
              <div className="agriculture-season-risk">
                <span>Riesgo a monitorear</span>
                <p><ThermometerSnowflake aria-hidden="true" />{fase.riesgo}</p>
              </div>
            </article>
          ))}
        </div>
      </Panel>
    </div>
  )
}

/* ============================================================================
 * 7. REPORTES (Boletín Institucional + Impresión PDF + Exportación CSV OMM)
 * ========================================================================== */
function ReportsWorkspace() {
  const [estacionId, setEstacionId] = useState('000665')
  const [datasets, setDatasets] = useState<DatasetSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [reload, setReload] = useState(0)
  const [dashboard, setDashboard] = useState<{
    fecha_actualizacion: string
    kpis: {
      estaciones_monitoreadas: number
      distritos_cubiertos: number
      registros_observados_omm: number
      completitud_global_pct: number
      alertas_activas_count: number
      precision_modelo_24h_auc: number
    }
    ultimas_alertas: Array<{
      estacion_nombre: string
      provincia: string
      probabilidad_24h_pct: number
      tmin_pronosticada_24h_c: number
      nivel_riesgo: string
    }>
  } | null>(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(false)
    intelligenceApi.getDashboard()
      .then((res) => {
        if (active) setDashboard(res)
      })
      .catch((cause) => {
        console.error('No se pudo cargar el resumen del reporte.', cause)
        if (active) setError(true)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    intelligenceApi.getDatasets()
      .then((res) => {
        if (active) setDatasets(res)
      })
      .catch((cause) => console.error('No se pudo consultar la procedencia del reporte.', cause))
    return () => {
      active = false
    }
  }, [reload])

  const estaciones = [
    { id: '000665', nombre: 'LOS MOROCHUCOS (Cangallo · 3 330 m)' },
    { id: '000664', nombre: 'WAYLLAPAMPA (Huamanga · 2 470 m)' },
    { id: '000666', nombre: 'VILCASHUAMÁN (Vilcas Huamán · 3 490 m)' },
    { id: '000742', nombre: 'PUQUIO (Lucanas · 3 214 m)' },
    { id: '000743', nombre: 'CORACORA (Parinacochas · 3 149 m)' },
  ]

  return (
    <div className="grid gap-5 xl:grid-cols-12">
      <Panel
        title="Vista previa del boletín agroclimático"
        subtitle="Resumen ejecutivo listo para descarga CSV o impresión PDF"
        className="xl:col-span-8"
        action={
          <div className="report-toolbar">
            <select
              aria-label="Seleccionar estación a exportar"
              value={estacionId}
              onChange={(e) => setEstacionId(e.target.value)}
              className="report-select"
            >
              {estaciones.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.nombre}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => window.print()}
              className="report-button"
            >
              <Printer className="h-4 w-4 text-primary" />
              Imprimir / PDF
            </button>
            <a
              href={intelligenceApi.getUrlExportarCsv(estacionId)}
              download
              className="report-button report-button-primary"
            >
              <Download className="h-4 w-4" />
              Exportar CSV (OMM)
            </a>
          </div>
        }
      >
        <div className="report-sheet mx-auto max-w-2xl border border-border bg-surface p-6 sm:p-8">
          <div className="report-sheet-header border-b border-border pb-5">
            <span className="report-sheet-icon">
              <FileText className="h-5 w-5" />
            </span>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-primary">AgroAlerta · Ayacucho</p>
              <h3 className="mt-1 text-lg font-bold text-content">Boletín Técnico Agroclimático Regional</h3>
              <p className="mt-1 text-xs text-muted">
                Fuente meteorológica: {Array.from(new Set(datasets.flatMap((dataset) => Object.keys(dataset.fuentes_por_estacion ?? {}))))
                  .map(formatObservationSource)
                  .join(' · ') || 'No disponible'}
              </p>
              {dashboard && <p className="mt-1 text-xs text-muted">Fecha de los datos: {dashboard.fecha_actualizacion}</p>}
            </div>
          </div>

          {dashboard ? (
            <div className="report-content space-y-5 py-6 text-sm">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div className="report-metric report-metric-0 rounded-control bg-app p-3">
                  <p className="text-xs text-muted">Estaciones activas</p>
                  <p className="mt-1 text-lg font-bold text-content">{dashboard.kpis.estaciones_monitoreadas}</p>
                </div>
                <div className="report-metric report-metric-1 rounded-control bg-app p-3">
                  <p className="text-xs text-muted">Distritos cubiertos</p>
                  <p className="mt-1 text-lg font-bold text-content">{dashboard.kpis.distritos_cubiertos}</p>
                </div>
                <div className="report-metric report-metric-2 rounded-control bg-app p-3">
                  <p className="text-xs text-muted">Completitud OMM</p>
                  <p className="mt-1 text-lg font-bold text-primary">{dashboard.kpis.completitud_global_pct}%</p>
                </div>
              </div>

              <div>
                <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-secondary">
                  Estado de vigilancia térmica (+24h) por estación
                </h4>
                <div className="report-alert-list">
                  {dashboard.ultimas_alertas.map((al) => (
                    <div key={al.estacion_nombre} className="report-alert-row">
                      <span className="report-alert-station">
                        <MapPinned aria-hidden="true" />
                        {al.estacion_nombre} ({al.provincia})
                      </span>
                      <span className="report-alert-data">
                        <span>Tmin <strong>{al.tmin_pronosticada_24h_c} °C</strong></span>
                        <span>Helada <strong>{al.probabilidad_24h_pct}%</strong></span>
                        <span className={`report-risk-badge report-risk-badge-${al.nivel_riesgo.toLowerCase()}`}>{al.nivel_riesgo}</span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3 py-8 text-center text-sm text-secondary" aria-busy={loading}>
              {error
                ? <><p role="alert">No se pudo cargar el boletín.</p><button type="button" onClick={() => setReload((value) => value + 1)} className="min-h-9 rounded-control bg-primary px-3 text-xs font-semibold text-white">Reintentar</button></>
                : <><Loader2 className="h-5 w-5 animate-spin text-primary" />Cargando datos del boletín...</>}
            </div>
          )}

          <div className="border-t border-border pt-4 text-xs text-muted">
            Nota: apoyo a la decisión agrícola; no sustituye los avisos meteorológicos oficiales de SENAMHI.
          </div>
        </div>
      </Panel>

      <Panel title="Contenido del informe" subtitle="Secciones incluidas en el sistema" className="report-sidebar xl:col-span-4">
        <ol className="report-section-list">
          {[
            'Resumen ejecutivo regional',
            'Indicadores de calidad OMM',
            'Pronóstico de heladas (+24h)',
            'Exportación serie diaria CSV',
          ].map((section) => (
            <li
              key={section}
              className="report-section-item"
            >
              <CheckCircle2 aria-hidden="true" className="h-4 w-4 text-primary" />
              {section}
            </li>
          ))}
        </ol>
        <p className="mt-4 text-xs leading-5 text-muted">
          Selecciona una estación en la cabecera y haz clic en <strong>Exportar CSV (OMM)</strong> para descargar el archivo con variables diarias validadas, o usa <strong>Imprimir / PDF</strong> para generar el boletín institucional.
        </p>
      </Panel>
    </div>
  )
}

/* ============================================================================
 * COMPONENTE PRINCIPAL
 * ========================================================================== */
export default function ModulePlaceholder({ title }: { title: string }) {
  const module = moduleInfo[title as keyof typeof moduleInfo]
  if (!module) {
    return (
      <div className="space-y-6">
        <PageHeader eyebrow="Módulo" title={title} description="Esta sección todavía no tiene una vista configurada." />
        <EmptyState icon={ClipboardList} title="Vista no configurada" description="No se encontró una configuración para este módulo." />
      </div>
    )
  }

  const content = {
    'Mapa agrícola': <MapWorkspace />,
    'Alertas agroclimáticas': <AlertsWorkspace />,
    'Modelo predictivo': <PredictiveWorkspace />,
    'Modelo prescriptivo': <RecommendationsWorkspace />,
    'Gestión de datasets': <DatasetsWorkspace />,
    'Gestión agrícola': <AgricultureWorkspace />,
    Reportes: <ReportsWorkspace />,
  }[title]

  return (
    <div className={`module-page module-page-${module.tone} space-y-6`}>
      <PageHeader
        eyebrow={module.section}
        title={title}
        description={module.description}
        icon={module.icon}
        source={title === 'Gestión agrícola'
          ? 'Dirección Regional Agraria de Ayacucho'
          : title === 'Gestión de datasets'
            ? 'Fuentes y conteos por estación en la tabla'
            : title === 'Reportes'
              ? 'Procedencia meteorológica indicada por estación'
              : 'Observaciones y pronósticos; origen de observaciones en Datasets'}
      />
      {content}
    </div>
  )
}