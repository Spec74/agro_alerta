import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Activity,
  AlertCircle,
  ArrowRight,
  Database,
  MapPin,
  Radio,
  RefreshCw,
  ShieldCheck,
  ThermometerSun,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react'
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { ChartFigure } from '../components/ChartFigure'
import { CHART_COLORS, chartDay, chartTick } from '../lib/chartStyle'
import { MetricCard, PageHeader, Panel, StatusBadge } from '../components/ui'
import {
  formatObservationSource,
  intelligenceApi,
  type DatasetSummary,
  type ModelMetricsResponse,
} from '../services/intelligenceApi'
import { compareRiskDesc, riskTone, type RiskLevel } from '../lib/riskScale'

type SyncStatus = {
  fecha_maxima_bd: string | null
  ultima_sincronizacion_exitosa: string | null
  proxima_ejecucion: string | null
  total_registros_bd: number | null
  error_bd: string | null
  conteo_por_fuente?: Record<string, number>
}

/** Días transcurridos desde una fecha ISO (AAAA-MM-DD) en hora de Lima. */
function daysSince(isoDate: string | null | undefined): number | null {
  if (!isoDate) return null
  const then = new Date(`${isoDate.slice(0, 10)}T12:00:00-05:00`).getTime()
  if (!Number.isFinite(then)) return null
  return Math.max(0, Math.floor((Date.now() - then) / 86_400_000))
}

type DashboardData = {
  fecha_actualizacion: string
  kpis: {
    estaciones_monitoreadas: number
    distritos_cubiertos: number
    registros_observados_omm: number
    completitud_global_pct: number
    alertas_activas_count: number
    precision_modelo_24h_auc: number | null
  }
  serie_regional_14d: Array<{
    fecha: string
    tmin_c: number
    tmax_c: number
    pp_mm: number
  }>
  ultimas_alertas: Array<{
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
}

const axisTick = { fontSize: 11, fill: 'var(--text-muted)', fontWeight: 500, fontFamily: 'Manrope' }
const numberFormat = new Intl.NumberFormat('es-PE')
const percentFormat = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})
const tooltipStyle = {
  background: 'var(--bg-surface)',
  border: '1px solid var(--border-color)',
  borderRadius: '10px',
  color: 'var(--text-content)',
  padding: '10px 12px',
}

const getBadgeStatus = riskTone

type DashboardPanelTone = 'temperature' | 'frost' | 'coverage' | 'models'

function DashboardPanelHeading({
  icon: Icon,
  tone,
  children,
}: {
  icon: LucideIcon
  tone: DashboardPanelTone
  children: string
}) {
  return (
    <span className={`dashboard-panel-heading dashboard-panel-heading-${tone}`}>
      <span className="dashboard-panel-heading-icon">
        <Icon aria-hidden="true" className="h-4 w-4" />
      </span>
      <span>{children}</span>
    </span>
  )
}

export default function Dashboard() {
  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [modelMetrics, setModelMetrics] = useState<ModelMetricsResponse | null>(null)
  const [modelMetricsError, setModelMetricsError] = useState(false)
  const [datasets, setDatasets] = useState<DatasetSummary[]>([])
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null)
  const [syncStatusError, setSyncStatusError] = useState(false)

  const loadDashboard = useCallback(async () => {
    setLoading(true)
    setError(false)
    try {
      setData(await intelligenceApi.getDashboard())
    } catch (cause) {
      console.error('No se pudo cargar el resumen agroclimático.', cause)
      setError(true)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadDashboard()
  }, [loadDashboard])

  useEffect(() => {
    let active = true
    intelligenceApi
      .getMetricasModelos()
      .then((metrics) => {
        if (active) {
          setModelMetrics(metrics)
          setModelMetricsError(false)
        }
      })
      .catch((cause) => {
        console.error('No se pudieron consultar las métricas de validación.', cause)
        if (active) setModelMetricsError(true)
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    let active = true
    intelligenceApi.getSyncStatus()
      .then((response: SyncStatus) => {
        if (active) setSyncStatus(response)
      })
      .catch((cause: unknown) => {
        console.error('No se pudo consultar el estado de sincronización.', cause)
        if (active) setSyncStatusError(true)
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    let active = true
    intelligenceApi.getDatasets()
      .then((response) => {
        if (active) setDatasets(response)
      })
      .catch((cause) => {
        console.error('No se pudo consultar la procedencia de las observaciones.', cause)
      })
    return () => {
      active = false
    }
  }, [])

  const pageHeader = (
    <div className="dashboard-page-header">
      <PageHeader
        eyebrow="Datos y métodos"
        title="Estado y precisión"
        description="Estado de las estaciones, control de calidad de las observaciones y precisión verificada de los modelos de helada."
        source={Array.from(new Set(datasets.flatMap((dataset) => Object.keys(dataset.fuentes_por_estacion ?? {}))))
          .map(formatObservationSource)
          .join(' · ') || 'Procedencia por estación en Fuentes y calidad'}
        updatedAt={
          data
            ? new Intl.DateTimeFormat('es-PE', {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
                timeZone: 'UTC',
              }).format(new Date(`${data.fecha_actualizacion}T00:00:00Z`))
            : undefined
        }
      />
    </div>
  )

  if (loading && !data) {
    return (
      <div className="space-y-6" aria-busy="true">
        {pageHeader}
        <section
          aria-label="Indicadores principales"
          className="dashboard-kpis grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
        >
          {['Estaciones', 'Completitud', 'Alertas', 'ROC-AUC'].map((label) => (
            <div
              key={label}
              className="metric-card h-36 animate-pulse rounded-panel border border-border bg-surface p-4"
              aria-label={`Cargando ${label}`}
            >
              <div className="h-4 w-2/3 rounded bg-border" />
              <div className="mt-5 h-9 w-1/2 rounded bg-primary-soft" />
              <div className="mt-5 h-3 w-full rounded bg-app" />
            </div>
          ))}
        </section>
      </div>
    )
  }

  if (error || !data) {
    return (
      <div className="space-y-6">
        {pageHeader}
        <Panel title="No se pudo cargar el dashboard">
          <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center">
            <span className="rounded-control bg-danger-soft p-3 text-danger">
              <AlertCircle aria-hidden="true" className="h-5 w-5" />
            </span>
            <p className="flex-1 text-sm leading-6 text-secondary">
              No fue posible consultar los indicadores agroclimáticos. Comprueba la conexión con la API e inténtalo nuevamente.
            </p>
            <button
              type="button"
              onClick={() => void loadDashboard()}
              className="inline-flex min-h-10 items-center gap-2 rounded-control bg-primary px-4 py-2 text-sm font-semibold text-on-primary transition hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
            >
              <RefreshCw aria-hidden="true" className="h-4 w-4" />
              Reintentar
            </button>
          </div>
        </Panel>
      </div>
    )
  }

  const { kpis, serie_regional_14d = [], ultimas_alertas = [] } = data
  const coldestDay = serie_regional_14d.reduce<(typeof serie_regional_14d)[number] | null>((a, b) => (a === null || b.tmin_c < a.tmin_c ? b : a), null)
  const regionalHeadline = coldestDay
    ? `La noche más fría fue el ${chartDay(coldestDay.fecha)}: ${coldestDay.tmin_c} °C de mínima media regional`
    : 'Sin datos regionales recientes'
  const estacionesCount = kpis.estaciones_monitoreadas
  const distritosCount = kpis.distritos_cubiertos
  const completitudPct = kpis.completitud_global_pct
  const registrosOmm = kpis.registros_observados_omm
  const alertasActivas = kpis.alertas_activas_count
  const precisionAuc = kpis.precision_modelo_24h_auc

  const cards = [
    {
      label: 'Estaciones SENAMHI',
      value: `${estacionesCount} est.`,
      detail: `Cobertura en ${numberFormat.format(distritosCount)} distritos agrícolas`,
      icon: Radio,
      variable: 'primary' as const,
    },
    {
      label: 'Completitud OMM',
      value: `${percentFormat.format(completitudPct)} %`,
      detail: `${numberFormat.format(registrosOmm)} registros diarios válidos`,
      icon: Database,
      variable: 'humidity' as const,
    },
    {
      label: 'Alertas Helada (+24h)',
      value: `${alertasActivas} act.`,
      detail:
        alertasActivas > 0
          ? 'Estaciones con riesgo moderado o superior'
          : 'Ninguna estación supera el nivel bajo',
      icon: TriangleAlert,
      variable: 'watch' as const,
    },
    {
      label: 'ROC-AUC modelo +24h',
      value: precisionAuc === null ? '—' : `${(precisionAuc * 100).toFixed(1)} %`,
      detail: precisionAuc === null
        ? 'Métrica no registrada en el modelo'
        : `${modelMetrics?.modelo_heladas.modelo_version ?? 'Modelo de heladas'} · validación out-of-time`,
      icon: ShieldCheck,
      variable: 'wind' as const,
    },
  ]

  return (
    <div className="space-y-5">
      {pageHeader}

      <section aria-label="Indicadores principales" className="dashboard-kpis grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map(({ label, value, detail, icon, variable }) => (
          <MetricCard
            key={label}
            label={label}
            labelClassName="font-bold"
            value={value}
            detail={detail}
            icon={icon}
            variable={variable}
          />
        ))}
      </section>

      <section className="dashboard-panels-layout">
        <div className="dashboard-panel-column dashboard-panel-column-main">
          <Panel
            title={
              <DashboardPanelHeading icon={ThermometerSun} tone="temperature">
                Temperatura regional, últimos 14 días
              </DashboardPanelHeading>
            }
            subtitle={`${serie_regional_14d.length} días con datos · promedio de las estaciones`}
            className="data-panel data-panel-temperature"
            action={
              <Link
                to="/clima"
                className="inline-flex items-center gap-1.5 rounded-control border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-primary transition hover:bg-app"
              >
                Ver detalle por estación
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            }
          >
            <ChartFigure
              title={regionalHeadline}
              description="Líneas: promedio de las estaciones SENAMHI de la máxima (magenta) y de la mínima (violeta, discontinua) de cada día. La línea punteada marca 0 °C."
              table={{
                caption: 'Temperatura regional diaria, últimos 14 días',
                columns: ['Día', 'Mínima', 'Máxima'],
                rows: serie_regional_14d.map((d) => [chartDay(d.fecha), `${d.tmin_c} °C`, `${d.tmax_c} °C`]),
              }}
              height="h-64 sm:h-72"
            >
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={serie_regional_14d} margin={{ top: 12, right: 12, left: -16, bottom: 0 }}>
                  <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="2 4" vertical={false} />
                  <XAxis dataKey="fecha" axisLine={false} tickLine={false} tick={axisTick} tickFormatter={chartTick} />
                  <YAxis unit="°" axisLine={false} tickLine={false} tick={axisTick} domain={['auto', 'auto']} />
                  <Tooltip contentStyle={tooltipStyle} labelFormatter={(value) => chartDay(String(value))}
                    formatter={(value, name) => [`${value ?? ''} °C`, String(name ?? '')]} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <ReferenceLine y={0} stroke={CHART_COLORS.reference} strokeDasharray="4 4" />
                  <Line type="monotone" dataKey="tmax_c" name="Máxima (°C)" stroke={CHART_COLORS.tmax} strokeWidth={2} dot={{ r: 4, strokeWidth: 2, stroke: 'var(--bg-surface)' }} connectNulls={false} />
                  <Line type="monotone" dataKey="tmin_c" name="Mínima (°C)" stroke={CHART_COLORS.tmin} strokeWidth={2} strokeDasharray="5 3" dot={{ r: 4, strokeWidth: 2, stroke: 'var(--bg-surface)' }} connectNulls={false} />
                </LineChart>
              </ResponsiveContainer>
            </ChartFigure>
          </Panel>

        </div>

        <div className="dashboard-panel-column dashboard-panel-column-side">
          <Panel
            title={
              <DashboardPanelHeading icon={TriangleAlert} tone="frost">
                Vigilancia de heladas (+24h)
              </DashboardPanelHeading>
            }
            subtitle={
              ultimas_alertas.length
                ? `Riesgo +24 h · ${ultimas_alertas.length} estaciones entre ${numberFormat.format(Math.min(...ultimas_alertas.map((a) => a.altitud_msnm)))} y ${numberFormat.format(Math.max(...ultimas_alertas.map((a) => a.altitud_msnm)))} m s. n. m.`
                : 'Riesgo +24 h · sin estaciones con pronóstico'
            }
            className="data-panel data-panel-alert"
            action={
              <Link to="/reportes" className="text-xs font-semibold text-primary hover:underline">
                Ver boletín
              </Link>
            }
          >
            <div className="space-y-2">
              {ultimas_alertas.length === 0 ? (
                <p className="rounded-control border border-border bg-surface p-4 text-sm text-muted">No hay estaciones con pronóstico disponible.</p>
              ) : [...ultimas_alertas].sort((a, b) => {
                return compareRiskDesc(a.nivel_riesgo, b.nivel_riesgo)
                  || b.probabilidad_24h_pct - a.probabilidad_24h_pct
              }).map((al) => (
                <div
                  key={al.estacion_id}
                  className={`alert-station-card alert-station-card-${getBadgeStatus(al.nivel_riesgo)} flex items-center justify-between gap-3 rounded-control border border-border bg-surface px-3 py-2.5`}
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-content">{al.estacion_nombre}</p>
                    <p className="mt-0.5 flex items-center gap-1 text-xs text-muted">
                      <MapPin aria-hidden="true" className="h-3 w-3 shrink-0" />
                      <span className="min-w-0 break-words leading-4">{al.distrito} · {al.provincia}</span>
                    </p>
                    <p className="mt-0.5 text-xs text-secondary">
                      Tmin estimada: {al.tmin_pronosticada_24h_c} °C
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className={`alert-probability alert-probability-${getBadgeStatus(al.nivel_riesgo)}`}>
                      {al.probabilidad_24h_pct}%
                    </span>
                    <StatusBadge status={getBadgeStatus(al.nivel_riesgo)}>
                      {al.nivel_riesgo}
                    </StatusBadge>
                  </div>
                </div>
              ))}
            </div>
          </Panel>

          <Panel
            title={
              <DashboardPanelHeading icon={Activity} tone="models">
                Estado de modelos y canalizaciones
              </DashboardPanelHeading>
            }
            subtitle="Ingesta de datos y desempeño del modelo"
            className="data-panel data-panel-activity"
          >
            <ol className="space-y-2.5">
              {(() => {
                const ageDays = daysSince(syncStatus?.fecha_maxima_bd ?? data.fecha_actualizacion)
                const ingestBadge = syncStatusError && ageDays === null
                  ? 'Sin respuesta'
                  : ageDays === null
                    ? 'Consultando'
                    : ageDays <= 1
                      ? 'Al día'
                      : `Atrasada ${ageDays} d`
                const ingestDetail = syncStatus
                  ? `Última observación: ${syncStatus.fecha_maxima_bd ?? data.fecha_actualizacion} · última sincronización: ${syncStatus.ultima_sincronizacion_exitosa ?? 'sin registro'} · próxima: ${syncStatus.proxima_ejecucion ?? '—'}`
                  : `Última observación: ${data.fecha_actualizacion}`
                const withForecast = ultimas_alertas.filter((alerta) => alerta.tmin_pronosticada_24h_c !== null).length
                const h1 = modelMetrics?.modelo_heladas.horizontes.h1
                return [
                  ['Ingesta SENAMHI y control OMM-488', ingestDetail, ingestBadge],
                  [
                    'Pronóstico de heladas (+24/+48/+72 h)',
                    `${withForecast} de ${estacionesCount} estaciones con pronóstico vigente.`,
                    `${withForecast}/${estacionesCount}`,
                  ],
                  [
                    'Error del modelo (validación out-of-time)',
                    h1
                      ? `MAE +24 h: ±${h1.mae_tmin_c?.toFixed(2) ?? '—'} °C · ROC-AUC heladas: ${h1.roc_auc_helada?.toFixed(3) ?? '—'}`
                      : modelMetricsError
                        ? 'No fue posible consultar las métricas.'
                        : 'Consultando métricas…',
                    h1 ? 'Medido' : modelMetricsError ? 'Sin dato' : 'Consultando',
                  ],
                ]
              })().map(([title, detail, badge], index) => (
                <li key={title} className={`pipeline-step-card pipeline-step-card-${index} flex gap-3 rounded-control border border-border bg-surface p-3`}>
                  <span className="pipeline-step-number mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-control text-xs font-bold">
                    {index + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <p className="text-sm font-semibold text-content">{title}</p>
                      <span className={`pipeline-state pipeline-state-${index}`}>{badge}</span>
                    </div>
                    <p className="mt-1 text-xs leading-5 text-muted">{detail}</p>
                  </div>
                </li>
              ))}
            </ol>
          </Panel>
        </div>
      </section>
    </div>
  )
}