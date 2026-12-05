import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  AlertTriangle,
  BarChart3,
  ChevronDown,
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  Database,
  Download,
  FileText,
  Layers,
  Loader2,
  MapPin,
  MapPinned,
  Printer,
  RefreshCw,
  Search,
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

const moduleInfo = {
  'Mapa agrícola': {
    section: 'Monitoreo',
    description: 'Ubicación de estaciones y vulnerabilidad territorial de Ayacucho.',
    icon: MapPinned,
  },
  'Alertas agroclimáticas': {
    section: 'Monitoreo',
    description: 'Riesgo de heladas por estación para las próximas 24 horas.',
    icon: AlertTriangle,
  },
  'Modelo predictivo': {
    section: 'Análisis',
    description: 'Pronóstico a 24, 48 y 72 horas y evaluación del riesgo de campaña.',
    icon: BarChart3,
  },
  'Modelo prescriptivo': {
    section: 'Análisis',
    description: 'Acciones recomendadas según distrito, cultivo y etapa sensible.',
    icon: Sprout,
  },
  'Gestión de datasets': {
    section: 'Gestión',
    description: 'Procedencia, cobertura, calidad y descarga de las series disponibles.',
    icon: Database,
  },
  'Gestión agrícola': {
    section: 'Gestión',
    description: 'Cultivos, pérdidas agrícolas y calendario de campaña en Ayacucho.',
    icon: Wheat,
  },
  Reportes: {
    section: 'Gestión',
    description: 'Boletín agroclimático para impresión y descarga de series en CSV.',
    icon: FileText,
  },
} as const

type RiskLevel = 'BAJO' | 'MODERADO' | 'ALTO'

function riskToBadgeStatus(nivel: string): 'success' | 'watch' | 'danger' | 'neutral' {
  if (nivel === 'ALTO') return 'danger'
  if (nivel === 'MODERADO') return 'watch'
  if (nivel === 'BAJO') return 'success'
  return 'neutral'
}

function riskLabel(nivel: string): string {
  if (nivel === 'ALTO') return 'Peligro / Alto'
  if (nivel === 'MODERADO') return 'Vigilancia / Moderado'
  return 'Normal / Bajo'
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
                const fill =
                  est.nivel_riesgo_actual === 'ALTO'
                    ? '#DC2626'
                    : est.nivel_riesgo_actual === 'MODERADO'
                      ? '#D97706'
                      : '#15803D'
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
                    <StatusBadge
                      status={
                        d.prob_riesgo_campana >= 0.55
                          ? 'danger'
                          : d.prob_riesgo_campana >= 0.35
                            ? 'watch'
                            : 'success'
                      }
                    >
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
      nivel_riesgo: RiskLevel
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
      const riskRank: Record<RiskLevel, number> = { ALTO: 0, MODERADO: 1, BAJO: 2 }
      return riskRank[a.nivel_riesgo] - riskRank[b.nivel_riesgo]
        || b.probabilidad_24h_pct - a.probabilidad_24h_pct
    })
  const conteo = {
    BAJO: alertas.filter((a) => a.nivel_riesgo === 'BAJO').length,
    MODERADO: alertas.filter((a) => a.nivel_riesgo === 'MODERADO').length,
    ALTO: alertas.filter((a) => a.nivel_riesgo === 'ALTO').length,
  }

  return (
    <div className="space-y-5">
      <Panel title="Filtros de avisos operativos" subtitle="Filtra las estaciones según el nivel de probabilidad de helada a 24 horas">
        <div className="flex flex-wrap gap-2">
          {[
            { id: 'TODOS', label: `Todos (${alertas.length})` },
            { id: 'ALTO', label: `Peligro / Alto (${conteo.ALTO})` },
            { id: 'MODERADO', label: `Vigilancia / Moderado (${conteo.MODERADO})` },
            { id: 'BAJO', label: `Normal / Bajo (${conteo.BAJO})` },
          ].map((btn) => (
            <button
              key={btn.id}
              type="button"
              onClick={() => setFiltroNivel(btn.id)}
              className={`rounded-badge border px-3.5 py-1.5 text-sm font-medium transition ${
                filtroNivel === btn.id
                  ? 'border-primary bg-primary text-white'
                  : 'border-border bg-app text-secondary hover:bg-primary-soft/50'
              }`}
            >
              {btn.label}
            </button>
          ))}
        </div>
      </Panel>

      <div className="grid gap-5 xl:grid-cols-12">
        <Panel title="Resumen por nivel" subtitle="Distribución actual de estaciones SENAMHI" className="xl:col-span-4">
          <div className="space-y-3">
            {[
              { label: 'Normal (Prob. < 25%)', count: conteo.BAJO, color: 'bg-success' },
              { label: 'Vigilancia (25% - 49%)', count: conteo.MODERADO, color: 'bg-watch' },
              { label: 'Peligro / Helada (≥ 50%)', count: conteo.ALTO, color: 'bg-danger' },
            ].map((item) => (
              <div
                key={item.label}
                className="flex items-center justify-between rounded-control border border-border px-3.5 py-3 shadow-panel"
              >
                <span className="flex items-center gap-2 text-sm text-secondary">
                  <span className={`h-2.5 w-2.5 rounded-badge ${item.color}`} />
                  {item.label}
                </span>
                <span className="text-sm font-bold tabular-nums text-content">{item.count} est.</span>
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

        <Panel title="Boletín de vigilancia térmica (+24h)" subtitle="Ordenado por probabilidad de helada meteorológica" className="xl:col-span-8">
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
                  className="flex flex-wrap items-center justify-between gap-4 rounded-control border border-border bg-app p-4 shadow-panel"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge status={riskToBadgeStatus(al.nivel_riesgo)}>
                        {riskLabel(al.nivel_riesgo)}
                      </StatusBadge>
                      <span className="text-xs font-semibold text-primary">{al.fenomeno}</span>
                    </div>
                    <h3 className="text-base font-bold text-content">
                      Estación {al.estacion_nombre} ({al.estacion_id})
                    </h3>
                    <p className="text-xs text-secondary">
                      {al.distrito}, {al.provincia} · {al.altitud_msnm} m s. n. m. · Fecha base: {al.fecha_emision}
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

  return (
    <div className="space-y-5">
      <Panel
        title="Configuración de inferencia y simulador de escenarios"
        subtitle="Selecciona distrito y cultivo para ejecutar los modelos calibrados en tiempo real"
      >
        <div className="grid gap-4 md:grid-cols-3">
          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-secondary">
              Distrito (Ayacucho)
            </label>
            <select
              value={distrito}
              onChange={(e) => setDistrito(e.target.value)}
              className="h-10 w-full rounded-control border border-border bg-surface px-3 text-sm font-medium text-content"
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
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-secondary">
              Cultivo Evaluado
            </label>
            <select
              value={cultivo}
              onChange={(e) => setCultivo(e.target.value)}
              className="h-10 w-full rounded-control border border-border bg-surface px-3 text-sm font-medium text-content"
            >
              {['PAPA', 'MAIZ AMILACEO', 'QUINUA', 'CEBADA', 'TRIGO', 'HABA'].map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col justify-end">
            <label className="flex h-10 cursor-pointer items-center gap-2.5 rounded-control border border-border bg-app px-3.5 text-sm font-medium text-content">
              <input
                type="checkbox"
                checked={usarSimulacion}
                onChange={(e) => setUsarSimulacion(e.target.checked)}
                className="h-4 w-4 accent-primary"
              />
              <SlidersHorizontal className="h-4 w-4 text-primary" />
              Activar simulador térmico manual
            </label>
          </div>
        </div>

        {usarSimulacion && (
          <div className="mt-4 grid gap-4 rounded-control border border-primary/30 bg-primary-soft p-4 sm:grid-cols-2" role="note">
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
                    <div key={horizonte} className="rounded-control border border-border bg-app p-4 shadow-panel">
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
                        </div>
                      </div>
                      <p className="mt-3 border-t border-border pt-2 text-[11px] text-muted">{hData.modelo}</p>
                    </div>
                  )
                })}
              </div>

              <div className="h-48 rounded-control border border-border bg-surface p-3 lg:col-span-4">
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

          <Panel
            title={`Riesgo de pérdida significativa en campaña (${pred.riesgo_campana.campana_evaluada})`}
            subtitle="Modelo Random Forest validado bajo esquema Leave-One-Campaign-Out (ventana fenológica Sep-Abr)"
          >
            <div className="grid gap-4 lg:grid-cols-12">
              <div className="flex flex-col justify-between rounded-control border border-border bg-app p-4 lg:col-span-4">
                <div>
                  <p className="text-xs font-semibold uppercase text-secondary">Probabilidad de siniestro agrícola</p>
                  <p className="mt-2 text-3xl font-bold tabular-nums text-content">
                    {pred.riesgo_campana.probabilidad_perdida_pct}%
                  </p>
                </div>
                <div className="mt-3">
                  <StatusBadge status={riskToBadgeStatus(pred.riesgo_campana.nivel_riesgo)}>
                    Riesgo de campaña {pred.riesgo_campana.nivel_riesgo}
                  </StatusBadge>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2 lg:col-span-8 lg:grid-cols-4">
                <div className="rounded-control border border-border p-3.5">
                  <p className="text-xs text-muted">Días helada (Sep-Abr)</p>
                  <p className="mt-1.5 text-xl font-bold tabular-nums text-content">
                    {pred.riesgo_campana.indicadores_fenologicos.dias_helada_sep_abr} d
                  </p>
                </div>
                <div className="rounded-control border border-border p-3.5">
                  <p className="text-xs text-muted">Tmin absoluta campaña</p>
                  <p className="mt-1.5 text-xl font-bold tabular-nums text-content">
                    {pred.riesgo_campana.indicadores_fenologicos.tmin_absoluta_c} °C
                  </p>
                </div>
                <div className="rounded-control border border-border p-3.5">
                  <p className="text-xs text-muted">Días secos consec. (CDD)</p>
                  <p className="mt-1.5 text-xl font-bold tabular-nums text-content">
                    {pred.riesgo_campana.indicadores_fenologicos.dias_secos_consecutivos} d
                  </p>
                </div>
                <div className="rounded-control border border-border p-3.5">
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
        <details className="rounded-panel border border-border bg-surface">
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
            <div className="rounded-control border border-border bg-app p-4 shadow-panel">
              <p className="text-xs text-secondary">Error térmico +24h (MAE)</p>
              <p className="mt-1.5 text-xl font-bold tabular-nums text-content">
                ±{metricas.modelo_heladas.horizontes.h1?.mae_tmin_c} °C
              </p>
              <p className="mt-1 text-xs text-muted">Extra Trees Calibrado (AUC 0.956)</p>
            </div>
            <div className="rounded-control border border-border bg-app p-4 shadow-panel">
              <p className="text-xs text-secondary">Error térmico +48h / +72h</p>
              <p className="mt-1.5 text-xl font-bold tabular-nums text-content">
                ±{metricas.modelo_heladas.horizontes.h2?.mae_tmin_c} / ±{metricas.modelo_heladas.horizontes.h3?.mae_tmin_c} °C
              </p>
              <p className="mt-1 text-xs text-muted">Periodo ciego 2024-2026</p>
            </div>
            <div className="rounded-control border border-border bg-app p-4 shadow-panel">
              <p className="text-xs text-secondary">ROC-AUC Campaña (LOCO)</p>
              <p className="mt-1.5 text-xl font-bold tabular-nums text-content">
                {metricas.modelo_riesgo_campana.roc_auc_loco}
              </p>
              <p className="mt-1 text-xs text-muted">{metricas.modelo_riesgo_campana.ganador}</p>
            </div>
            <div className="rounded-control border border-border bg-app p-4 shadow-panel">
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

  return (
    <div className="grid gap-5 xl:grid-cols-12">
      <Panel
        title="Recomendaciones agronómicas activas"
        subtitle="Protocolos de mitigación generados a partir del pronóstico de heladas e índices de sequía"
        className="order-last xl:col-span-12"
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
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-border bg-app px-4 py-3 text-xs text-secondary">
              <span>
                Zona evaluada: <strong className="text-content">{pred.ubicacion.distrito}</strong> ({pred.ubicacion.provincia})
              </span>
              <span>Datos base: <strong className="text-content">{pred.ubicacion.fecha_base}</strong></span>
              <span>
                Umbral crítico de daño por helada en {pred.recomendaciones.cultivo}:{' '}
                <strong className="text-danger">{pred.recomendaciones.umbral_helada_c} °C</strong>
              </span>
            </div>

            {pred.recomendaciones.acciones.map((acc, index) => (
              <article key={index} className="rounded-control border border-border bg-surface p-4 shadow-panel">
                <div className="flex items-center gap-2">
                  <StatusBadge status={acc.amenaza === 'CONDICIONES ESTABLES' ? 'success' : 'watch'}>
                    {acc.amenaza}
                  </StatusBadge>
                </div>
                <p className="mt-2.5 text-sm leading-6 text-content">{acc.recomendacion}</p>
              </article>
            ))}

            <div className="rounded-control border border-border bg-app p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-secondary">
                Etapas fenológicas de mayor sensibilidad ({pred.recomendaciones.cultivo})
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {pred.recomendaciones.etapas_criticas.map((etapa) => (
                  <span
                    key={etapa}
                    className="rounded-badge border border-primary-soft bg-primary-soft/60 px-3 py-1 text-xs font-semibold text-primary"
                  >
                    {etapa}
                  </span>
                ))}
              </div>
            </div>

            <div className="rounded-control border border-border bg-app p-4 text-xs leading-5 text-secondary" role="note">
              <p className="font-semibold text-content">Periodo de días secos verificado</p>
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

      <Panel title="Parámetros de consulta" subtitle="Selecciona distrito y cultivo" className="order-first xl:col-span-12">
        <div className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase text-secondary">Distrito</label>
            <select
              value={distrito}
              onChange={(e) => setDistrito(e.target.value)}
              className="h-10 w-full rounded-control border border-border bg-surface px-3 text-sm text-content"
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
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase text-secondary">Cultivo</label>
            <select
              value={cultivo}
              onChange={(e) => setCultivo(e.target.value)}
              className="h-10 w-full rounded-control border border-border bg-surface px-3 text-sm text-content"
            >
              {['PAPA', 'MAIZ AMILACEO', 'QUINUA', 'CEBADA', 'TRIGO', 'HABA'].map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          {pred && (
            <div className="space-y-2 border-t border-border pt-3 text-xs">
              <div className="flex justify-between py-1">
                <span className="text-secondary">Estación base</span>
                <span className="font-semibold text-content">{pred.ubicacion.estacion_referencia}</span>
              </div>
              <div className="flex justify-between py-1">
                <span className="text-secondary">Riesgo helada +24h</span>
                <span className="font-semibold text-content">
                  {pred.pronostico_heladas['+1d'].probabilidad_helada_pct}%
                </span>
              </div>
              <div className="flex justify-between py-1">
                <span className="text-secondary">Riesgo campaña</span>
                <span className="font-semibold text-content">{pred.riesgo_campana.probabilidad_perdida_pct}%</span>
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
        <div className="rounded-panel border border-border bg-surface p-4 shadow-panel">
          <p className="text-xs font-medium text-secondary">Registros diarios validados</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-content">
            {totalValidos.toLocaleString('es-PE')}
          </p>
          <p className="mt-1 text-xs text-muted">De {totalCalendario.toLocaleString('es-PE')} días calendario</p>
        </div>
        <div className="rounded-panel border border-border bg-surface p-4 shadow-panel">
          <p className="text-xs font-medium text-secondary">Ingesta automática diaria</p>
          <p className="mt-1 text-lg font-bold text-primary">
            {syncInfo?.hora_programada ?? '07:30 America/Lima'}
          </p>
          <p className="mt-1 text-xs text-muted">
            Próxima ejecución: {syncInfo?.proxima_ejecucion ?? 'Programada'}
          </p>
        </div>
        <div className="rounded-panel border border-border bg-surface p-4 shadow-panel">
          <p className="text-xs font-medium text-secondary">Fuentes oficiales integradas</p>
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
        etapas_criticas: string[]
        acciones: Record<string, string>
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
    { etapa: 'Preparación y Siembra', meses: 'Ago – Oct', riesgo: 'Déficit hídrico inicial (CDD)' },
    { etapa: 'Emergencia y Desarrollo Vegetativo', meses: 'Nov – Ene', riesgo: 'Granizadas y veranillos' },
    { etapa: 'Floración y Tuberización (Crítica)', meses: 'Ene – Mar', riesgo: 'Heladas radiativas y sequía intra-estival' },
    { etapa: 'Maduración y Cosecha', meses: 'Abr – Jun', riesgo: 'Heladas tempranas de otoño' },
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
            {Object.entries(data.cultivos_priorizados).map(([nombre, info]) => (
              <div key={nombre} className="rounded-control border border-border bg-app p-4 shadow-panel">
                <div className="flex items-center justify-between">
                  <h3 className="font-bold text-content">{nombre}</h3>
                  <StatusBadge status="neutral">Umbral {info.umbral_helada_c} °C</StatusBadge>
                </div>
                <p className="mt-2 text-xs text-secondary">Etapas críticas:</p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {info.etapas_criticas.map((et) => (
                    <span key={et} className="rounded-badge bg-surface px-2 py-0.5 text-xs font-medium text-content">
                      {et}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Panel>

        <Panel
          title="Balance provincial de campañas (DRA Ayacucho)"
          subtitle="Superficie sembrada acumulada, superficie perdida y tasa media de siniestro"
          className="xl:col-span-6"
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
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
                    <td className="px-3 py-2.5 text-right tabular-nums text-secondary">{prov.distritos}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-secondary">
                      {prov.sup_sembrada_total_ha.toLocaleString('es-PE')}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-danger">
                      {prov.sup_perdida_total_ha.toLocaleString('es-PE')}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums font-semibold text-content">
                      <div>{prov.pct_perdida_media}%</div>
                      <div className="ml-auto mt-1 h-1.5 w-20 overflow-hidden rounded-full bg-elevated" aria-hidden="true">
                        <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, (prov.pct_perdida_media / maxLoss) * 100)}%` }} />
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
          {calendarioCampana.map((fase) => (
            <div key={fase.etapa} className="relative rounded-control border border-border bg-app p-4">
              <div className="flex items-center gap-2 text-xs font-bold text-primary">
                <CalendarDays className="h-4 w-4" />
                {fase.meses}
              </div>
              <h3 className="mt-1.5 text-sm font-bold text-content">{fase.etapa}</h3>
              <p className="mt-1 text-xs text-secondary">Amenaza principal: {fase.riesgo}</p>
            </div>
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
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Seleccionar estación a exportar"
              value={estacionId}
              onChange={(e) => setEstacionId(e.target.value)}
              className="h-9 rounded-control border border-border bg-surface px-2.5 text-xs font-semibold text-content"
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
              className="inline-flex items-center gap-1.5 rounded-control border border-border bg-surface px-3 py-2 text-xs font-semibold text-content transition hover:bg-app"
            >
              <Printer className="h-4 w-4 text-primary" />
              Imprimir / PDF
            </button>
            <a
              href={intelligenceApi.getUrlExportarCsv(estacionId)}
              download
              className="inline-flex items-center gap-2 rounded-control bg-primary px-3.5 py-2 text-xs font-semibold text-white transition hover:opacity-90"
            >
              <Download className="h-4 w-4" />
              Exportar CSV (OMM)
            </a>
          </div>
        }
      >
        <div className="report-sheet mx-auto max-w-2xl border border-border bg-surface p-6 sm:p-8">
          <div className="flex items-start gap-3 border-b border-border pb-5">
            <span className="rounded-control bg-primary-soft p-2 text-primary">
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
                <div className="rounded-control bg-app p-3">
                  <p className="text-xs text-muted">Estaciones activas</p>
                  <p className="mt-1 text-lg font-bold text-content">{dashboard.kpis.estaciones_monitoreadas}</p>
                </div>
                <div className="rounded-control bg-app p-3">
                  <p className="text-xs text-muted">Distritos cubiertos</p>
                  <p className="mt-1 text-lg font-bold text-content">{dashboard.kpis.distritos_cubiertos}</p>
                </div>
                <div className="rounded-control bg-app p-3">
                  <p className="text-xs text-muted">Completitud OMM</p>
                  <p className="mt-1 text-lg font-bold text-primary">{dashboard.kpis.completitud_global_pct}%</p>
                </div>
              </div>

              <div>
                <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-secondary">
                  Estado de vigilancia térmica (+24h) por estación
                </h4>
                <div className="divide-y divide-border rounded-control border border-border">
                  {dashboard.ultimas_alertas.map((al) => (
                    <div key={al.estacion_nombre} className="flex items-center justify-between px-3 py-2 text-xs">
                      <span className="font-semibold text-content">
                        {al.estacion_nombre} ({al.provincia})
                      </span>
                      <span className="tabular-nums text-secondary">
                        Tmin est.: {al.tmin_pronosticada_24h_c} °C · Prob.: {al.probabilidad_24h_pct}% ({al.nivel_riesgo})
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
        <ol className="space-y-3">
          {[
            'Resumen ejecutivo regional',
            'Indicadores de calidad OMM',
            'Pronóstico de heladas (+24h)',
            'Exportación serie diaria CSV',
          ].map((section) => (
            <li
              key={section}
              className="flex items-center gap-3 rounded-control border border-border px-3 py-3 text-sm text-content shadow-panel"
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
    <div className="space-y-6">
      <PageHeader
        eyebrow={module.section}
        title={title}
        description={module.description}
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