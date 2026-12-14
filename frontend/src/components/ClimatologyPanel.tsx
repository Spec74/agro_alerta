import { CalendarDays, CloudRain, Snowflake } from 'lucide-react'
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
import { Panel } from './ui'
import type { ClimatologyResponse } from '../services/intelligenceApi'

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic']

/** "11-20" -> "20 nov" */
export function formatMonthDay(value: string | null | undefined) {
  if (!value) return '—'
  const [month, day] = value.split('-').map(Number)
  return `${day} ${MONTHS[month - 1]}`
}

/**
 * Clima típico de la ubicación: lluvia CHIRPS 1991-2020 del propio distrito y heladas de la estación
 * SENAMHI de referencia (rotulada), para interpretar el pronóstico y planificar la siembra.
 */
export function ClimatologyPanel({ data, placeName }: { data: ClimatologyResponse; placeName: string }) {
  const onset = data.inicio_lluvias
  const frost = data.heladas
  const ref = frost.referencia
  const frostPlace = ref && !ref.es_propia ? ` en ${ref.nombre} (${ref.altitud_m.toLocaleString('es-PE')} m)` : ''
  const chartData = data.mensual.map((month) => ({
    mes: MONTHS[month.mes - 1],
    lluvia: month.lluvia_mm_p50,
    helada: month.prob_helada_dia_pct,
  }))

  return (
    <Panel title={`Clima típico de ${placeName}`} subtitle="Normal 1991–2020: referencia para planificar la siembra y leer el pronóstico">
      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-control border border-border bg-app p-4">
          <p className="flex items-center gap-2 text-xs font-bold text-secondary"><CloudRain aria-hidden="true" className="h-4 w-4 text-primary" />Inicio de las lluvias</p>
          {onset.fecha_p50 ? (
            <>
              <p className="mt-1 text-xl font-bold text-content">Hacia el {formatMonthDay(onset.fecha_p50)}</p>
              <p className="mt-1 text-xs leading-5 text-secondary">
                En 6 de cada 10 años empieza entre el {formatMonthDay(onset.fecha_p20)} y el {formatMonthDay(onset.fecha_p80)}.
                {' '}<strong className="text-content">Falso inicio en el {onset.falso_inicio_pct} % de los años</strong>: llueve fuerte y luego vienen días secos que secan la semilla.
                {onset.sin_inicio_pct ? ` En el ${onset.sin_inicio_pct} % de los años no se cumplió el criterio antes de febrero.` : ''}
              </p>
            </>
          ) : (
            <p className="mt-1 text-sm text-secondary">No hay suficientes años con un inicio de lluvias claro.</p>
          )}
        </div>
        <div className="rounded-control border border-border bg-app p-4">
          <p className="flex items-center gap-2 text-xs font-bold text-secondary"><Snowflake aria-hidden="true" className="h-4 w-4 text-primary" />Temporada de heladas{frostPlace}</p>
          <p className="mt-1 text-xl font-bold text-content">
            {frost.ultima_helada_jul_dic_p50 ? `Última hacia el ${formatMonthDay(frost.ultima_helada_jul_dic_p50)}` : 'Sin heladas de jul a dic'}
          </p>
          <p className="mt-1 text-xs leading-5 text-secondary">
            {frost.ultima_helada_jul_dic_p80
              ? `En 8 de cada 10 años la última helada de la temporada seca ocurre antes del ${formatMonthDay(frost.ultima_helada_jul_dic_p80)} (hubo heladas de julio a diciembre en el ${frost.anios_con_helada_jul_dic_pct} % de los años). `
              : ''}
            {frost.primera_helada_feb_jun_p50
              ? `Las heladas vuelven hacia el ${formatMonthDay(frost.primera_helada_feb_jun_p50)} (temprano: ${formatMonthDay(frost.primera_helada_feb_jun_p20)}).`
              : 'No hubo heladas de febrero a junio en el registro.'}
          </p>
          {ref && !ref.es_propia && (
            <p className="mt-2 text-xs leading-5 text-secondary">
              Son heladas medidas en la estación SENAMHI más cercana. {placeName} está a unos {ref.altitud_ubicacion_m.toLocaleString('es-PE')} m
              y la helada cambia mucho con la altitud y el relieve. Para tu parcela, usa el pronóstico con el escenario de terreno.
            </p>
          )}
        </div>
      </div>

      <div className="mt-4 h-64" role="img" aria-label={`Gráfico mensual de lluvia típica y de noches con helada${frostPlace}; valores en la tabla siguiente`}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={chartData} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
            <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="mes" tick={{ fontSize: 11, fill: 'var(--text-muted)' }} />
            <YAxis yAxisId="mm" unit=" mm" tick={{ fontSize: 11, fill: 'var(--text-muted)' }} />
            <YAxis yAxisId="pct" orientation="right" domain={[0, 100]} unit="%" tick={{ fontSize: 11, fill: 'var(--text-muted)' }} />
            <Tooltip
              contentStyle={{ background: 'var(--bg-surface)', border: '1px solid var(--border-color)', borderRadius: 12, color: 'var(--text-content)' }}
              formatter={(value, name) => (name === 'lluvia' ? [`${value} mm`, 'Lluvia de un año típico'] : [`${value} %`, `Noches con helada${frostPlace}`])}
            />
            <Legend formatter={(value) => (value === 'lluvia' ? 'Lluvia del mes (mm)' : `Noches con helada${frostPlace} (%)`)} />
            <Bar yAxisId="mm" dataKey="lluvia" fill="var(--chart-precipitation)" radius={[4, 4, 0, 0]} />
            <Line yAxisId="pct" dataKey="helada" stroke="var(--chart-frost)" strokeWidth={2.5} dot={{ r: 3 }} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      <details className="mt-3 text-xs text-secondary">
        <summary className="cursor-pointer font-semibold"><CalendarDays aria-hidden="true" className="mr-1 inline h-3.5 w-3.5" />Ver valores por mes y fuentes</summary>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[560px] text-left">
            <caption className="sr-only">Clima típico mensual</caption>
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className="px-2 py-1">Mes</th>
                <th scope="col" className="px-2 py-1 text-right">Lluvia típica</th>
                <th scope="col" className="px-2 py-1 text-right">Año seco – año lluvioso</th>
                <th scope="col" className="px-2 py-1 text-right">Noches con helada{ref && !ref.es_propia ? ` (${ref.nombre})` : ''}</th>
                <th scope="col" className="px-2 py-1 text-right">Mínima media{ref && !ref.es_propia ? ` (${ref.nombre})` : ''}</th>
              </tr>
            </thead>
            <tbody>
              {data.mensual.map((month) => (
                <tr key={month.mes} className="border-b border-border/50">
                  <th scope="row" className="px-2 py-1 font-semibold">{MONTHS[month.mes - 1]}</th>
                  <td className="px-2 py-1 text-right">{month.lluvia_mm_p50} mm</td>
                  <td className="px-2 py-1 text-right">{month.lluvia_mm_p20} – {month.lluvia_mm_p80} mm</td>
                  <td className="px-2 py-1 text-right">{month.prob_helada_dia_pct ?? '—'} %</td>
                  <td className="px-2 py-1 text-right">{month.tmin_media_c ?? '—'} °C</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul className="mt-2 list-disc space-y-0.5 pl-5">
          {Object.values(data.fuentes).map((source) => <li key={source}>{source}</li>)}
          {onset.criterio && <li>Inicio de lluvias: {onset.criterio}.</li>}
        </ul>
      </details>
    </Panel>
  )
}

/** Lluvia normal esperada para una semana que empieza en `isoDate` (a partir de la mediana mensual). */
export function normalWeekRain(data: ClimatologyResponse, isoDate: string) {
  const month = Number(isoDate.slice(5, 7))
  const normal = data.mensual.find((item) => item.mes === month)
  if (!normal) return null
  const days = new Date(Date.UTC(2001, month, 0)).getUTCDate()
  return Math.round((normal.lluvia_mm_p50 / days) * 7 * 10) / 10
}
