import { useStations } from '../lib/useStations'
import { useCallback, useEffect, useState } from 'react'
import {
  CalendarDays,
  CloudRain,
  Download,
  Droplets,
  Loader2,
  MapPin,
  Snowflake,
  Sun,
  Thermometer,
} from 'lucide-react'
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  ReferenceLine,
} from 'recharts'
import { ChartFigure, type ChartTable } from '../components/ChartFigure'
import { CHART_COLORS, axisTick, chartDay, chartTick, tooltipStyle } from '../lib/chartStyle'
import { MetricCard, PageHeader, Panel } from '../components/ui'
import {
  formatObservationSource,
  intelligenceApi,
  type DatasetSummary,
} from '../services/intelligenceApi'

type MonitoreoResponse = {
  estacion: {
    estacion_id: string
    nombre: string
    provincia: string
    distrito: string
    altitud: number
    lat: number
    lon: number
  }
  resumen_periodo: {
    tmin_minima_c: number | null
    tmax_maxima_c: number | null
    pp_acumulada_mm: number | null
    dias_helada_0c: number
    dias_helada_agro_2c: number
  }
  serie_diaria: Array<{
    fecha: string
    tmin_c: number
    tmax_c: number
    pp_mm: number
    hr_pct: number | null
  }>
  indices_mensuales: Array<{
    campana: string
    mes: number
    pp_mensual: number
    dias_helada_0c: number
    dias_secos_consecutivos: number
    spi3: number | null
  }>
}


const MONTH_NAMES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic']
const chartMargin = { top: 8, right: 12, left: -20, bottom: 0 }

function ChartFrame({ children, title, description, table }: {
  children: React.ReactElement
  title: string
  description: string
  table: ChartTable
}) {
  return (
    <ChartFigure title={title} description={description} table={table} height="h-64 sm:h-72">
      <ResponsiveContainer width="100%" height="100%">
        {children}
      </ResponsiveContainer>
    </ChartFigure>
  )
}

export default function Climate() {
  const stations = useStations()
  const [estacionId, setEstacionId] = useState('000665')
  const [dias, setDias] = useState(30)
  const [data, setData] = useState<MonitoreoResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [sources, setSources] = useState<DatasetSummary[]>([])
  const [activeTab, setActiveTab] = useState<'temperatura' | 'lluvia' | 'humedad' | 'sequía'>('temperatura')
  const [page, setPage] = useState(0)

  const loadData = useCallback(async () => {
    setLoading(true)
    setError(false)
    try {
      setData(await intelligenceApi.getMonitoreo(estacionId, dias))
      setPage(0)
    } catch (cause) {
      console.error('No se pudo cargar la serie meteorológica.', cause)
      setError(true)
    } finally {
      setLoading(false)
    }
  }, [estacionId, dias])

  useEffect(() => {
    void loadData()
  }, [loadData])

  useEffect(() => {
    let active = true
    intelligenceApi.getDatasets()
      .then((response) => {
        if (active) setSources(response)
      })
      .catch((cause) => console.error('No se pudo consultar la fuente de la serie.', cause))
    return () => {
      active = false
    }
  }, [])

  const controlesCabecera = (
    <div className="flex flex-wrap items-center gap-2">
      <div className="climate-station-selector flex flex-wrap gap-1.5 rounded-xl border border-border bg-surface p-1.5" role="group" aria-label="Seleccionar estación meteorológica">
        {stations.map((est, index) => (
          <button
            key={est.id}
            type="button"
            title={est.label}
            aria-pressed={estacionId === est.id}
            data-active={estacionId === est.id}
            className={`climate-station-option climate-station-option-${index}`}
            onClick={() => setEstacionId(est.id)}
          >
            <MapPin aria-hidden="true" className="h-3 w-3" />
            {est.label.split(' (')[0]}
          </button>
        ))}
      </div>

      <div className="climate-period-selector flex gap-1 rounded-xl border border-border bg-surface p-1" role="group" aria-label="Seleccionar ventana temporal">
        {[14, 30, 90].map((period) => (
          <button
            key={period}
            type="button"
            aria-pressed={dias === period}
            data-active={dias === period}
            onClick={() => setDias(period)}
            className="climate-period-option"
          >
            {period}d
          </button>
        ))}
      </div>

      <a
        href={intelligenceApi.getUrlExportarCsv(estacionId)}
        download
        aria-label="Descargar serie CSV"
        title="Descargar registros validados en formato CSV"
        className="climate-download inline-flex h-10 items-center gap-1.5 rounded-control border border-border bg-surface px-3 text-sm font-semibold text-primary shadow-sm transition hover:bg-app"
      >
        <Download aria-hidden="true" className="h-4 w-4" />
        CSV
      </a>
    </div>
  )

  if (loading || !data) {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Datos y métodos"
          title="Series por estación"
          icon={CloudRain}
          description="Observaciones diarias e indicadores de la estación seleccionada."
          source="Procedencia por estación en Fuentes y calidad"
          action={controlesCabecera}
        />
        <Panel title={error ? 'No se pudo cargar la serie' : 'Cargando serie meteorológica...'} subtitle={error ? 'Revisa la conexión e inténtalo nuevamente.' : 'Consultando registros disponibles'}>
          <div className="flex items-center justify-center py-14 text-secondary">
            {error ? (
              <button type="button" onClick={() => void loadData()} className="inline-flex min-h-10 items-center gap-2 rounded-control bg-primary px-4 py-2 text-sm font-semibold text-on-primary">
                Reintentar
              </button>
            ) : (
              <>
                <Loader2 className="mr-2 h-5 w-5 animate-spin text-primary" />
                Obteniendo observaciones de la estación {estacionId}...
              </>
            )}
          </div>
        </Panel>
      </div>
    )
  }

  const { estacion, resumen_periodo, serie_diaria, indices_mensuales } = data
  const hrValidas = serie_diaria.map((d) => d.hr_pct).filter((v): v is number => v !== null)
  const hrPromedio = hrValidas.length > 0 ? (hrValidas.reduce((a, b) => a + b, 0) / hrValidas.length).toFixed(1) : '—'

  const indicators = [
    {
      label: 'Tmin Mínima del Periodo',
      value: resumen_periodo.tmin_minima_c !== null ? `${resumen_periodo.tmin_minima_c} °C` : '—',
      detail: `Tmax máxima: ${resumen_periodo.tmax_maxima_c ?? '—'} °C`,
      icon: Thermometer,
      variable: 'temperature' as const,
    },
    {
      label: 'Precipitación Acumulada',
      value: resumen_periodo.pp_acumulada_mm !== null ? `${resumen_periodo.pp_acumulada_mm} mm` : '—',
      detail: `Acumulado en ${serie_diaria.length} días válidos`,
      icon: CloudRain,
      variable: 'precipitation' as const,
    },
    {
      label: 'Humedad Relativa Media',
      value: hrPromedio !== '—' ? `${hrPromedio} %` : '—',
      detail: 'Promedio diario observado',
      icon: Droplets,
      variable: 'humidity' as const,
    },
    {
      label: 'Días de Helada (≤ 0 °C)',
      value: `${resumen_periodo.dias_helada_0c} d`,
      detail: `Helada agrometeorológica (≤ 2°C): ${resumen_periodo.dias_helada_agro_2c} d`,
      icon: Snowflake,
      variable: 'frost' as const,
    },
  ]

  const indicesChart = indices_mensuales.map((idx) => ({
    ...idx,
    periodo: `${MONTH_NAMES[idx.mes - 1]} ${idx.mes >= 8 ? idx.campana.slice(0, 4) : idx.campana.slice(-4)}`,
  }))
  const coldest = serie_diaria.reduce<(typeof serie_diaria)[number] | null>((a, b) => (a === null || b.tmin_c < a.tmin_c ? b : a), null)
  const frostNights = serie_diaria.filter((d) => d.tmin_c <= 0).length
  const temperatureHeadline = coldest
    ? `Mínima más baja: ${coldest.tmin_c} °C el ${chartDay(coldest.fecha)}; ${frostNights === 0 ? 'ninguna noche con helada' : `${frostNights} ${frostNights === 1 ? 'noche' : 'noches'} con helada`}`
    : 'Sin datos de temperatura'
  const rainTotal = Math.round(serie_diaria.reduce((sum, d) => sum + d.pp_mm, 0) * 10) / 10
  const wettest = serie_diaria.reduce<(typeof serie_diaria)[number] | null>((a, b) => (a === null || b.pp_mm > a.pp_mm ? b : a), null)
  const rainHeadlineObserved = !wettest || rainTotal === 0
    ? `Sin lluvia en los ${serie_diaria.length} días`
    : `${rainTotal} mm en ${serie_diaria.length} días; el día más lluvioso fue el ${chartDay(wettest.fecha)} (${wettest.pp_mm} mm)`
  const humidityHeadline = hrValidas.length
    ? `Humedad entre ${Math.min(...hrValidas)} y ${Math.max(...hrValidas)} % (media ${Math.round(hrValidas.reduce((a, b) => a + b, 0) / hrValidas.length)} %)`
    : 'Sin datos de humedad en este periodo'
  const longestDry = indicesChart.reduce<(typeof indicesChart)[number] | null>((a, b) => (a === null || b.dias_secos_consecutivos > a.dias_secos_consecutivos ? b : a), null)
  const frostDaysYear = indicesChart.reduce((sum, m) => sum + m.dias_helada_0c, 0)
  const droughtHeadline = longestDry
    ? `Racha seca más larga: ${longestDry.dias_secos_consecutivos} días (${longestDry.periodo}); ${frostDaysYear} días con helada en ${indicesChart.length} meses`
    : 'Sin índices mensuales'

  const pageSize = 10
  const pageCount = Math.max(1, Math.ceil(serie_diaria.length / pageSize))
  const paginatedRows = [...serie_diaria]
    .reverse()
    .slice(page * pageSize, (page + 1) * pageSize)
  const maxPrecipitation = Math.max(1, ...serie_diaria.map((row) => row.pp_mm))

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={`Estación ${estacion.estacion_id} · ${estacion.provincia}`}
        title={`Series por estación — ${estacion.nombre}`}
        icon={CloudRain}
        description={`Ubicación: ${estacion.distrito}, ${estacion.provincia} (${estacion.altitud} m s. n. m.)`}
        updatedAt={serie_diaria.at(-1)?.fecha ?? 'Fecha no disponible'}
        source={sources.find((dataset) => dataset.estacion_id === estacion.estacion_id)
          ? Object.keys(sources.find((dataset) => dataset.estacion_id === estacion.estacion_id)?.fuentes_por_estacion ?? {})
            .map(formatObservationSource)
            .join(' · ')
          : 'Procedencia por estación en Fuentes y calidad'}
        action={controlesCabecera}
      />

      <section aria-label="Indicadores climáticos" className="climate-indicators-grid grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {indicators.map(({ label, value, detail, icon, variable }) => (
          <MetricCard key={label} label={label} value={value} detail={detail} icon={icon} variable={variable} />
        ))}
      </section>

      <section aria-label="Gráficos climáticos">
        <div className="climate-variable-tabs mb-3 flex max-w-full gap-1 overflow-x-auto rounded-xl border border-border bg-surface p-1.5" role="tablist" aria-label="Variable climática">
          {([
            ['temperatura', 'Temperatura', Thermometer],
            ['lluvia', 'Lluvia', CloudRain],
            ['humedad', 'Humedad', Droplets],
            ['sequía', 'Sequía', Sun],
          ] as const).map(([tab, label, Icon]) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={activeTab === tab}
              data-active={activeTab === tab}
              data-variable={tab}
              onClick={() => setActiveTab(tab)}
              className="climate-variable-tab"
            >
              <span className="climate-variable-tab-icon" aria-hidden="true">
                <Icon />
              </span>
              {label}
            </button>
          ))}
        </div>
        {activeTab === 'temperatura' && <Panel
          title={
            <span className="climate-chart-title" data-variable="temperatura">
              <span className="climate-chart-title-icon"><Thermometer aria-hidden="true" /></span>
              <span>Temperatura máxima y mínima diaria</span>
            </span>
          }
          subtitle={`Últimos ${serie_diaria.length} días válidos · °C`}
          className="data-panel data-panel-temperature"
        >
          <ChartFrame
            title={temperatureHeadline}
            description="Líneas: temperatura máxima (magenta) y mínima (violeta, discontinua) medidas cada día. La línea punteada marca 0 °C, la helada."
            table={{
              caption: `Temperatura diaria en ${estacion.nombre}`,
              columns: ['Día', 'Mínima', 'Máxima'],
              rows: serie_diaria.map((d) => [chartDay(d.fecha), `${d.tmin_c} °C`, `${d.tmax_c} °C`]),
            }}
          >
            <LineChart data={serie_diaria} margin={chartMargin}>
              <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="2 4" vertical={false} />
              <XAxis
                dataKey="fecha"
                axisLine={false}
                tickLine={false}
                tick={axisTick}
                tickFormatter={chartTick}
              />
              <YAxis unit="°" axisLine={false} tickLine={false} tick={axisTick} domain={['auto', 'auto']} />
              <Tooltip
                contentStyle={tooltipStyle}
                labelFormatter={(value) => chartDay(String(value))}
                formatter={(value, name) => [`${value ?? ''} °C`, String(name ?? '')]}
              />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <ReferenceLine y={0} stroke={CHART_COLORS.reference} strokeDasharray="4 4" />
              <Line
                type="monotone"
                dataKey="tmax_c"
                name="Máxima (°C)"
                stroke={CHART_COLORS.tmax}
                strokeWidth={2}
                dot={false}
                connectNulls={false}
              />
              <Line
                type="monotone"
                dataKey="tmin_c"
                name="Mínima (°C)"
                stroke={CHART_COLORS.tmin}
                strokeWidth={2}
                strokeDasharray="5 3"
                dot={false}
                connectNulls={false}
              />
            </LineChart>
          </ChartFrame>
        </Panel>}

        {activeTab === 'lluvia' && <Panel
          title={
            <span className="climate-chart-title" data-variable="lluvia">
              <span className="climate-chart-title-icon"><CloudRain aria-hidden="true" /></span>
              <span>Lluvia diaria</span>
            </span>
          }
          subtitle="Acumulado diario · mm"
          className="data-panel data-panel-precipitation"
        >
          <ChartFrame
            title={rainHeadlineObserved}
            description="Barras: lluvia medida cada día en la estación, en milímetros."
            table={{
              caption: `Lluvia diaria en ${estacion.nombre}`,
              columns: ['Día', 'Lluvia'],
              rows: serie_diaria.map((d) => [chartDay(d.fecha), `${d.pp_mm} mm`]),
            }}
          >
            <BarChart data={serie_diaria} margin={chartMargin}>
              <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="2 4" vertical={false} />
              <XAxis
                dataKey="fecha"
                axisLine={false}
                tickLine={false}
                tick={axisTick}
                tickFormatter={chartTick}
              />
              <YAxis width={48} unit=" mm" axisLine={false} tickLine={false} tick={axisTick} />
              <Tooltip
                contentStyle={tooltipStyle}
                labelFormatter={(value) => chartDay(String(value))}
                formatter={(value) => [`${value ?? ''} mm`, 'Lluvia']}
              />
              <Bar
                dataKey="pp_mm"
                name="Lluvia (mm)"
                fill={CHART_COLORS.rain}
                radius={[4, 4, 0, 0]}
                maxBarSize={24}
              />
            </BarChart>
          </ChartFrame>
        </Panel>}

        {activeTab === 'humedad' && <Panel
          title={
            <span className="climate-chart-title" data-variable="humedad">
              <span className="climate-chart-title-icon"><Droplets aria-hidden="true" /></span>
              <span>Humedad relativa diaria</span>
            </span>
          }
          subtitle="Porcentaje diario observado · %"
          className="data-panel data-panel-humidity"
        >
          <ChartFrame
            title={humidityHeadline}
            description="Línea: humedad relativa media de cada día. Con aire seco las heladas son más dañinas."
            table={{
              caption: `Humedad relativa diaria en ${estacion.nombre}`,
              columns: ['Día', 'Humedad relativa'],
              rows: serie_diaria.map((d) => [chartDay(d.fecha), d.hr_pct === null ? null : `${d.hr_pct} %`]),
            }}
          >
            <AreaChart data={serie_diaria} margin={chartMargin}>
              <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="2 4" vertical={false} />
              <XAxis
                dataKey="fecha"
                axisLine={false}
                tickLine={false}
                tick={axisTick}
                tickFormatter={chartTick}
              />
              <YAxis unit="%" axisLine={false} tickLine={false} tick={axisTick} domain={[0, 100]} />
              <Tooltip contentStyle={tooltipStyle} labelFormatter={(value) => chartDay(String(value))} formatter={(value) => [`${value ?? ''} %`, 'Humedad relativa']} />
              <Area
                type="monotone"
                dataKey="hr_pct"
                name="Humedad (%)"
                stroke={CHART_COLORS.humidity}
                strokeWidth={2}
                fill={CHART_COLORS.humidity}
                fillOpacity={0.12}
              />
            </AreaChart>
          </ChartFrame>
        </Panel>}

        {activeTab === 'sequía' && <Panel
          title={
            <span className="climate-chart-title" data-variable="sequía">
              <span className="climate-chart-title-icon"><Sun aria-hidden="true" /></span>
              <span>Índices mensuales de sequía y heladas (WMO-No. 1203)</span>
            </span>
          }
          subtitle="Últimos 12 meses válidos · Días secos consecutivos (CDD) y días de helada"
          className="data-panel"
        >
          <ChartFrame
            title={droughtHeadline}
            description="Barras por mes: racha más larga de días seguidos sin lluvia (CDD, color tierra) y días con helada de 0 °C o menos (violeta)."
            table={{
              caption: `Índices mensuales en ${estacion.nombre}`,
              columns: ['Mes', 'Racha seca más larga', 'Días con helada'],
              rows: indicesChart.map((m) => [m.periodo, `${m.dias_secos_consecutivos} días`, `${m.dias_helada_0c} días`]),
            }}
          >
            <BarChart data={indicesChart} margin={chartMargin}>
              <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="2 4" vertical={false} />
              <XAxis dataKey="periodo" axisLine={false} tickLine={false} tick={axisTick} />
              <YAxis unit=" d" axisLine={false} tickLine={false} tick={axisTick} />
              <Tooltip
                contentStyle={tooltipStyle}
                formatter={(value, name) => [`${value ?? ''} días`, String(name ?? '')]}
              />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar
                dataKey="dias_secos_consecutivos"
                name="Racha seca (días)"
                fill={CHART_COLORS.dry}
                radius={[4, 4, 0, 0]}
                maxBarSize={22}
              />
              <Bar
                dataKey="dias_helada_0c"
                name="Días con helada"
                fill={CHART_COLORS.tmin}
                radius={[4, 4, 0, 0]}
                maxBarSize={22}
              />
            </BarChart>
          </ChartFrame>
        </Panel>}
      </section>

      <Panel
        title={`Registros diarios validados — ${estacion.nombre}`}
        subtitle={`Página ${page + 1} de ${pageCount} · ${serie_diaria.length} registros`}
      >
        <div className="climate-records-table-wrap max-h-96 overflow-auto">
          <table className="climate-records-table w-full min-w-[720px] text-left text-sm">
            <thead className="sticky top-0 border-b border-border bg-app text-xs uppercase tracking-wide text-secondary">
              <tr>
                <th scope="col" className="px-3 py-3 font-semibold"><span className="climate-table-heading"><CalendarDays aria-hidden="true" />Fecha</span></th>
                <th scope="col" className="px-3 py-3 font-semibold"><span className="climate-table-heading climate-table-heading-temperature"><Thermometer aria-hidden="true" />Tmin <small>°C</small></span></th>
                <th scope="col" className="px-3 py-3 font-semibold"><span className="climate-table-heading climate-table-heading-temperature"><Thermometer aria-hidden="true" />Tmax <small>°C</small></span></th>
                <th scope="col" className="px-3 py-3 font-semibold"><span className="climate-table-heading climate-table-heading-precipitation"><CloudRain aria-hidden="true" />Precipitación</span></th>
                <th scope="col" className="px-3 py-3 font-semibold"><span className="climate-table-heading climate-table-heading-humidity"><Droplets aria-hidden="true" />Humedad relativa</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {paginatedRows.map((row, index) => (
                <tr key={row.fecha} className={`climate-record-row ${index % 2 === 0 ? 'bg-surface' : 'bg-app/60'}`}>
                  <th scope="row" className="px-3 py-2.5 font-medium tabular-nums text-content">
                    <span className="climate-table-date"><CalendarDays aria-hidden="true" />{row.fecha}</span>
                  </th>
                  <td className="px-3 py-2.5">
                    <span className={`climate-table-value climate-table-temperature ${row.tmin_c <= 2 ? 'is-frost' : ''}`}>
                      <Thermometer aria-hidden="true" />{row.tmin_c} <small>°C</small>
                    </span>
                  </td>
                  <td className="px-3 py-2.5">
                    <span className="climate-table-value climate-table-temperature-max">
                      <Thermometer aria-hidden="true" />{row.tmax_c} <small>°C</small>
                    </span>
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="climate-table-precipitation">
                      <span className="climate-table-value climate-table-precipitation-value">
                        <CloudRain aria-hidden="true" />{row.pp_mm} <small>mm</small>
                      </span>
                      <div
                        className="climate-table-precipitation-meter"
                        role="meter"
                        aria-label={`Precipitación diaria ${row.fecha}`}
                        aria-valuemin={0}
                        aria-valuemax={maxPrecipitation}
                        aria-valuenow={row.pp_mm}
                      >
                        <div style={{ width: `${(row.pp_mm / maxPrecipitation) * 100}%` }} />
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="climate-table-humidity">
                      <span className="climate-table-value climate-table-humidity-value">
                        <Droplets aria-hidden="true" />{row.hr_pct !== null ? `${row.hr_pct}%` : '—'}
                      </span>
                      {row.hr_pct !== null && (
                        <div
                          className="climate-table-humidity-meter"
                          role="meter"
                          aria-label={`Humedad relativa ${row.fecha}`}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={row.hr_pct}
                        >
                          <div style={{ width: `${Math.min(100, Math.max(0, row.hr_pct))}%` }} />
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <details className="text-xs text-muted">
            <summary className="cursor-pointer font-semibold text-secondary">Metodología y control de calidad</summary>
            <p className="mt-1 max-w-2xl leading-5">Las observaciones se presentan según el control de calidad WMO-No. 488. La procedencia por fuente está resumida en Fuentes y calidad; el servicio de monitoreo no expone la fuente individual de cada día.</p>
          </details>
          <div className="flex items-center gap-2">
            <button type="button" disabled={page === 0} onClick={() => setPage((current) => Math.max(0, current - 1))} className="min-h-9 rounded-control border border-border px-3 text-xs font-semibold text-secondary disabled:opacity-40">Anterior</button>
            <button type="button" disabled={page + 1 >= pageCount} onClick={() => setPage((current) => Math.min(pageCount - 1, current + 1))} className="min-h-9 rounded-control border border-border px-3 text-xs font-semibold text-secondary disabled:opacity-40">Siguiente</button>
          </div>
        </div>
      </Panel>
    </div>
  )
}