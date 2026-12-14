import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { CloudRain, Loader2, RefreshCw, Snowflake } from 'lucide-react'
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { PageHeader, Panel, StatusBadge } from '../components/ui'
import { ClimatologyPanel, normalWeekRain } from '../components/ClimatologyPanel'
import {
  intelligenceApi,
  type ClimatologyResponse,
  type Forecast15DaysResponse,
  type ForecastLocation,
  type ForecastScenario,
} from '../services/intelligenceApi'
import { riskLabel, riskTone } from '../lib/riskScale'

const SCENARIOS: Array<{ id: ForecastScenario; label: string; hint: string }> = [
  { id: 'mediana', label: 'Altitud media', hint: 'Altitud mediana del distrito' },
  { id: 'fondo_valle', label: 'Fondo de valle', hint: 'Zonas bajas, donde se acumula el aire frío' },
  { id: 'ladera_media', label: 'Ladera alta', hint: 'Laderas cultivables más altas' },
]

const dayFormat = new Intl.DateTimeFormat('es-PE', { weekday: 'short', day: '2-digit', month: 'short', timeZone: 'UTC' })
const shortDay = new Intl.DateTimeFormat('es-PE', { day: '2-digit', month: 'short', timeZone: 'UTC' })
const formatDay = (iso: string, short = false) => (short ? shortDay : dayFormat).format(new Date(`${iso}T12:00:00Z`))
const mm = (value: number | null) => (value === null ? '—' : `${value.toLocaleString('es-PE')} mm`)
const pct = (value: number | null) => (value === null ? '—' : `${value} %`)
const LOW_CONFIDENCE_MODELS = 2

export default function Forecast15() {
  const [locations, setLocations] = useState<ForecastLocation[]>([])
  const [searchParams] = useSearchParams()
  const [locationId, setLocationId] = useState(() => {
    const requested = searchParams.get('id')
    return requested && /^\d{6}$/.test(requested) ? requested : '000664'
  })
  const [scenario, setScenario] = useState<ForecastScenario>('mediana')
  const [data, setData] = useState<Forecast15DaysResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [climate, setClimate] = useState<ClimatologyResponse | null>(null)

  useEffect(() => {
    let active = true
    intelligenceApi.getClimatology(locationId)
      .then((response) => { if (active) setClimate(response) })
      .catch(() => { if (active) setClimate(null) })
    return () => { active = false }
  }, [locationId])

  useEffect(() => {
    intelligenceApi.getForecastLocations()
      .then(setLocations)
      .catch((cause) => console.error('No se pudo cargar el catálogo de ubicaciones.', cause))
  }, [])

  const location = locations.find((item) => item.id === locationId)
  const isStation = location?.tipo === 'ESTACION'
  const effectiveScenario: ForecastScenario = isStation ? 'mediana' : scenario

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    intelligenceApi.getForecast15Days(locationId, effectiveScenario)
      .then((response) => { if (active) setData(response) })
      .catch((cause) => {
        console.error('No se pudo cargar el pronóstico a 15 días.', cause)
        if (active) setError('No se pudo obtener el pronóstico. El servicio de pronóstico está ocupado; vuelve a intentarlo en unos minutos.')
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [locationId, effectiveScenario, reload])

  const grouped = useMemo(() => {
    const groups = new Map<string, ForecastLocation[]>()
    for (const item of locations) {
      const key = item.tipo === 'ESTACION' ? 'Estaciones SENAMHI' : `Provincia ${item.provincia || '—'}`
      groups.set(key, [...(groups.get(key) ?? []), item])
    }
    return [...groups.entries()]
  }, [locations])

  const summary = useMemo(() => {
    if (!data) return null
    const frostDays = data.dias.filter((day) => (day.helada.prob_tmin_le_0_pct ?? 0) >= 25)
    const rainyDays = data.dias.filter((day) => (day.lluvia.prob_ge_1mm_pct ?? 0) >= 60)
    return { frostDays, firstFrost: frostDays[0] ?? null, rainyDays }
  }, [data])

  const chartData = data?.dias.map((day) => ({
    dia: formatDay(day.fecha, true),
    lluvia: day.lluvia.prob_ge_1mm_pct,
    helada: day.helada.prob_tmin_le_0_pct,
  })) ?? []

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Pronóstico y mapa"
        title="Pronóstico 15 días"
        description="Probabilidad diaria de lluvia y de helada para decidir siembra, riego y protección de cultivos."
        icon={CloudRain}
        source={data?.fuente}
        updatedAt={data ? `Actualizado ${new Date(data.generado_utc).toLocaleString('es-PE', { timeZone: 'America/Lima' })}` : undefined}
      />

      <Panel title="Ubicación" subtitle="Elige el distrito o la estación y la parte del terreno que quieres evaluar">
        <div className="flex flex-wrap items-end gap-4">
          <label className="flex min-w-64 flex-1 flex-col gap-1 text-xs font-semibold text-secondary">
            Distrito o estación
            <select
              value={locationId}
              onChange={(event) => setLocationId(event.target.value)}
              className="predictive-select rounded-control border border-border bg-app px-3 py-2 text-sm text-content"
            >
              {grouped.map(([group, items]) => (
                <optgroup key={group} label={group}>
                  {items.map((item) => <option key={item.id} value={item.id}>{item.nombre}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          <div role="radiogroup" aria-label="Parte del terreno" className="flex flex-wrap gap-1 rounded-control border border-border bg-app p-1">
            {SCENARIOS.map((item) => {
              const altitude = location?.altitudes_m[item.id]
              const disabled = isStation && item.id !== 'mediana'
              return (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={effectiveScenario === item.id}
                  disabled={disabled}
                  title={item.hint}
                  aria-label={`${item.label}${altitude ? `, ${Math.round(altitude)} metros` : ''}: ${item.hint}`}
                  onClick={() => setScenario(item.id)}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold transition disabled:opacity-40 ${effectiveScenario === item.id ? 'bg-primary text-on-primary' : 'text-secondary hover:text-content'}`}
                >
                  {item.label}{altitude ? ` · ${Math.round(altitude).toLocaleString('es-PE')} m` : ''}
                </button>
              )
            })}
          </div>
        </div>
      </Panel>

      {loading && !data && (
        <p className="flex items-center gap-2 text-sm text-secondary" aria-busy="true">
          <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Calculando el pronóstico con 5 modelos…
        </p>
      )}
      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-content">
          {error}
          <button type="button" onClick={() => setReload((value) => value + 1)} className="inline-flex items-center gap-1 rounded-control bg-primary px-3 py-1.5 text-xs font-semibold text-on-primary">
            <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" /> Reintentar
          </button>
        </div>
      )}

      {data && summary && (
        <div className={`space-y-5 ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
          <section aria-label="Resumen" className="grid gap-3 md:grid-cols-3">
            {data.acumulados.map((week, index) => (
              <div key={week.desde} className="rounded-panel border border-border bg-surface p-4 shadow-panel">
                <p className="flex items-center gap-2 text-xs font-bold text-secondary"><CloudRain aria-hidden="true" className="h-4 w-4 text-primary" />Lluvia semana {index + 1}</p>
                <p className="mt-1 text-2xl font-bold tabular-nums text-content">{mm(week.mm_p50)}</p>
                <p className="mt-1 text-xs text-secondary">
                  {formatDay(week.desde, true)} – {formatDay(week.hasta, true)} · rango probable {mm(week.mm_p10)} a {mm(week.mm_p90)}.
                  {' '}Probabilidad de juntar 20 mm o más: <strong className="text-content">{week.prob_ge_20mm_pct} %</strong>.
                </p>
                {climate && week.mm_p50 !== null && (() => {
                  const normal = normalWeekRain(climate, week.desde)
                  if (normal === null) return null
                  const ratio = normal > 0 ? week.mm_p50 / normal : 1
                  const verdict = ratio > 1.25 ? 'por encima de lo normal' : ratio < 0.75 ? 'por debajo de lo normal' : 'dentro de lo normal'
                  return <p className="mt-1 text-xs font-semibold text-content">Normal para estas fechas: {mm(normal)} → {verdict}.</p>
                })()}
              </div>
            ))}
            <div className="rounded-panel border border-border bg-surface p-4 shadow-panel">
              <p className="flex items-center gap-2 text-xs font-bold text-secondary"><Snowflake aria-hidden="true" className="h-4 w-4 text-primary" />Heladas en 15 días</p>
              {summary.firstFrost ? (
                <>
                  <p className="mt-1 text-2xl font-bold text-content">{formatDay(summary.firstFrost.fecha)}</p>
                  <p className="mt-1 text-xs text-secondary">
                    Primer día con probabilidad de helada de {summary.firstFrost.helada.prob_tmin_le_0_pct} %.
                    {' '}{summary.frostDays.length} {summary.frostDays.length === 1 ? 'día' : 'días'} con probabilidad de 25 % o más.
                  </p>
                </>
              ) : (
                <>
                  <p className="mt-1 text-2xl font-bold text-content">No probables</p>
                  <p className="mt-1 text-xs text-secondary">Ningún día supera el 25 % de probabilidad de helada (mínima de 0 °C o menos).</p>
                </>
              )}
            </div>
          </section>

          <Panel title="Probabilidad día a día" subtitle="Barras: lluvia de 1 mm o más. Línea: helada (mínima de 0 °C o menos).">
            <div className="h-72" role="img" aria-label="Gráfico de probabilidad diaria de lluvia y helada; los valores están en la tabla siguiente">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={chartData} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                  <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="dia" tick={{ fontSize: 11, fill: 'var(--text-muted)' }} />
                  <YAxis domain={[0, 100]} unit="%" tick={{ fontSize: 11, fill: 'var(--text-muted)' }} />
                  <Tooltip
                    contentStyle={{ background: 'var(--bg-surface)', border: '1px solid var(--border-color)', borderRadius: 12, color: 'var(--text-content)' }}
                    formatter={(value, name) => [`${value} %`, name === 'lluvia' ? 'Lluvia ≥ 1 mm' : 'Helada']}
                  />
                  <Legend formatter={(value) => (value === 'lluvia' ? 'Lluvia ≥ 1 mm' : 'Helada (mínima ≤ 0 °C)')} />
                  <Bar dataKey="lluvia" fill="var(--chart-precipitation)" radius={[4, 4, 0, 0]} />
                  <Line dataKey="helada" stroke="var(--chart-frost)" strokeWidth={2.5} dot={{ r: 3 }} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </Panel>

          <Panel title="Detalle por día" subtitle="Valor más probable y rango en que cae en 8 de cada 10 casos">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-left text-sm">
                <caption className="sr-only">Pronóstico diario de lluvia y helada para {data.ubicacion.nombre}</caption>
                <thead className="border-b border-border text-xs uppercase tracking-wide text-secondary">
                  <tr>
                    <th scope="col" className="px-3 py-2">Día</th>
                    <th scope="col" className="px-3 py-2 text-right">Prob. lluvia</th>
                    <th scope="col" className="px-3 py-2 text-right">Lluvia probable</th>
                    <th scope="col" className="px-3 py-2 text-right">Prob. lluvia ≥ 10 mm</th>
                    <th scope="col" className="px-3 py-2 text-right">Prob. helada</th>
                    <th scope="col" className="px-3 py-2 text-right">Mínima probable</th>
                    <th scope="col" className="px-3 py-2">Riesgo de helada</th>
                  </tr>
                </thead>
                <tbody>
                  {data.dias.map((day) => (
                    <tr key={day.fecha} className="border-b border-border/60">
                      <th scope="row" className="px-3 py-2 font-semibold text-content">
                        {formatDay(day.fecha)}
                        {(day.modelos ?? 5) <= LOW_CONFIDENCE_MODELS && <span className="block text-[11px] font-normal text-muted">menor confianza ({day.modelos} {day.modelos === 1 ? 'modelo' : 'modelos'})</span>}
                      </th>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {pct(day.lluvia.prob_ge_1mm_pct)}
                        {data.calibracion_local && day.lluvia.prob_ge_1mm_sin_calibrar_pct !== undefined && day.lluvia.prob_ge_1mm_sin_calibrar_pct !== day.lluvia.prob_ge_1mm_pct && (
                          <span className="block text-[11px] text-muted">modelo sin calibrar: {pct(day.lluvia.prob_ge_1mm_sin_calibrar_pct ?? null)}</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {mm(day.lluvia.mm_p50)}
                        <span className="block text-[11px] text-muted">{day.lluvia.mm_p10 ?? '—'}–{day.lluvia.mm_p90 ?? '—'} mm</span>
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{pct(day.lluvia.prob_ge_10mm_pct)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{pct(day.helada.prob_tmin_le_0_pct)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {day.helada.tmin_p50_c ?? '—'} °C
                        <span className="block text-[11px] text-muted">{day.helada.tmin_p10_c ?? '—'} a {day.helada.tmin_p90_c ?? '—'} °C</span>
                      </td>
                      <td className="px-3 py-2"><StatusBadge status={riskTone(day.helada.nivel_riesgo)}>{riskLabel(day.helada.nivel_riesgo)}</StatusBadge></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-xs leading-5 text-muted">
              Cómo leerlo: «70 % de lluvia» significa que, en promedio entre los modelos, 70 de cada 100 pronósticos dan lluvia ese día.
              {' '}Ubicación: {data.ubicacion.nombre} a {data.ubicacion.altitud_usada_m?.toLocaleString('es-PE') ?? '—'} m s. n. m.
              {' '}{data.nota}
            </p>
          </Panel>

          {climate && <ClimatologyPanel data={climate} placeName={data.ubicacion.nombre} />}
        </div>
      )}
    </div>
  )
}
