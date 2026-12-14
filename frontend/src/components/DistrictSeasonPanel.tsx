import { Panel } from './ui'
import type { ClimatologyResponse } from '../services/intelligenceApi'

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic']
const SEASON_ORDER = [8, 9, 10, 11, 12, 1, 2, 3, 4, 5, 6, 7]

function monthDay(value?: string | null) {
  if (!value) return '—'
  const [month, day] = value.split('-').map(Number)
  return `${day} ${MONTHS[month - 1]}`
}

/** Calendario típico de la campaña en el distrito: lluvia del mes y noches con helada de la estación de referencia. */
export function DistrictSeasonPanel({ climate, placeName }: { climate: ClimatologyResponse; placeName: string }) {
  const currentMonth = Number(new Intl.DateTimeFormat('en-US', { month: 'numeric', timeZone: 'America/Lima' }).format(new Date()))
  const byMonth = new Map(climate.mensual.map((month) => [month.mes, month]))
  const maxRain = Math.max(1, ...climate.mensual.map((month) => month.lluvia_mm_p50))
  const reference = climate.heladas.referencia
  const frostPlace = reference && !reference.es_propia ? ` en ${reference.nombre} (${reference.altitud_m.toLocaleString('es-PE')} m)` : ''
  const rainiest = [...climate.mensual].sort((a, b) => b.lluvia_mm_p50 - a.lluvia_mm_p50).slice(0, 3).map((m) => MONTHS[m.mes - 1])

  return (
    <Panel
      title={`Así suele ser el año en ${placeName}`}
      subtitle={`Las lluvias empiezan hacia el ${monthDay(climate.inicio_lluvias.fecha_p50)}; los meses más lluviosos son ${rainiest.join(', ')}`}
    >
      <div className="grid gap-3 text-sm sm:grid-cols-3">
        <div className="rounded-control border border-border bg-app p-3">
          <p className="text-xs text-secondary">Inicio de las lluvias</p>
          <p className="mt-1 text-lg font-bold text-content">{monthDay(climate.inicio_lluvias.fecha_p50)}</p>
          <p className="text-xs text-muted">En 6 de cada 10 años, entre el {monthDay(climate.inicio_lluvias.fecha_p20)} y el {monthDay(climate.inicio_lluvias.fecha_p80)}</p>
        </div>
        <div className="rounded-control border border-border bg-app p-3">
          <p className="text-xs text-secondary">Falso inicio</p>
          <p className="mt-1 text-lg font-bold text-content">{climate.inicio_lluvias.falso_inicio_pct ?? '—'} % de los años</p>
          <p className="text-xs text-muted">Llueve y luego vienen 10 días secos que secan la semilla</p>
        </div>
        <div className="rounded-control border border-border bg-app p-3">
          <p className="text-xs text-secondary">Última helada de la temporada seca</p>
          <p className="mt-1 text-lg font-bold text-content">{monthDay(climate.heladas.ultima_helada_jul_dic_p50)}</p>
          <p className="text-xs text-muted">{reference ? `Medida${frostPlace || ` en ${reference.nombre}`}` : 'Estación de referencia'}</p>
        </div>
      </div>
      <ol className="mt-4 grid grid-cols-6 gap-1.5 sm:grid-cols-12" aria-label="Meses de la campaña, de agosto a julio">
        {SEASON_ORDER.map((month) => {
          const data = byMonth.get(month)
          const frost = data?.prob_helada_dia_pct ?? 0
          return (
            <li key={month} aria-current={month === currentMonth ? 'date' : undefined}
              className={`rounded-control border bg-app p-1.5 text-center text-[11px] ${month === currentMonth ? 'border-primary ring-2 ring-primary/40' : 'border-border'}`}>
              <p className="font-semibold text-content">{MONTHS[month - 1]}</p>
              <div className="mx-auto mt-1 flex h-12 w-3 items-end rounded-sm bg-border/40" aria-hidden="true">
                <div className="w-3 rounded-sm bg-[#3b82f6]" style={{ height: `${Math.round(((data?.lluvia_mm_p50 ?? 0) / maxRain) * 100)}%` }} />
              </div>
              <p className="mt-1 tabular-nums text-secondary">{Math.round(data?.lluvia_mm_p50 ?? 0)} mm</p>
              <p className={`tabular-nums ${frost >= 10 ? 'font-semibold text-alert' : 'text-muted'}`}>{frost >= 1 ? `${Math.round(frost)} % hel.` : '—'}</p>
            </li>
          )
        })}
      </ol>
      <p className="mt-2 text-xs text-secondary">
        Barra azul: lluvia de un año típico (1991–2020). “% hel.”: noches con helada{frostPlace || ' en la estación de referencia'}; se resalta desde 10 %. El mes actual está marcado.
      </p>
    </Panel>
  )
}
