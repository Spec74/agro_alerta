import { useEffect, useMemo, useState } from 'react'
import { CalendarDays, Loader2, Sprout, Waves } from 'lucide-react'
import { PageHeader, Panel, StatusBadge } from '../components/ui'
import {
  intelligenceApi,
  type ClimatologyResponse,
  type ForecastLocation,
  type ForecastScenario,
  type PlantingAdviceResponse,
  type SeasonalOutlookResponse,
} from '../services/intelligenceApi'
import { RISK_SCALE, isRiskLevel, riskShortLabel, riskTone } from '../lib/riskScale'
import { DistrictSeasonPanel } from '../components/DistrictSeasonPanel'
import { useSearchParams } from 'react-router-dom'

const titleCase = (text: string) => text.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase())

const CROPS = [
  { id: 'papa', label: 'Papa' },
  { id: 'maiz', label: 'Maíz amiláceo' },
  { id: 'quinua', label: 'Quinua' },
  { id: 'cebada', label: 'Cebada' },
  { id: 'haba', label: 'Haba' },
]

const TERRAIN: Array<{ id: ForecastScenario; label: string }> = [
  { id: 'fondo_valle', label: 'Fondo de valle' },
  { id: 'mediana', label: 'Altitud media' },
  { id: 'ladera_media', label: 'Ladera alta' },
]

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic']
const SEASON_MONTHS = [9, 10, 11, 12, 1, 2, 3, 4]
const dayFormat = new Intl.DateTimeFormat('es-PE', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const formatDate = (iso: string | null) => (iso ? dayFormat.format(new Date(`${iso}T12:00:00Z`)) : '—')
const todayIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date())
const signed = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(2)}`

export default function Planting() {
  const [locations, setLocations] = useState<ForecastLocation[]>([])
  const [params] = useSearchParams()
  const [locationId, setLocationId] = useState(params.get('id') ?? '050101')
  const [crop, setCrop] = useState(CROPS.some((c) => c.id === params.get('cultivo')) ? params.get('cultivo')! : 'papa')
  const [climate, setClimate] = useState<ClimatologyResponse | null>(null)
  const [terrain, setTerrain] = useState<ForecastScenario>('fondo_valle')
  const [outlook, setOutlook] = useState<SeasonalOutlookResponse | null>(null)
  const [advice, setAdvice] = useState<PlantingAdviceResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [outlookState, setOutlookState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [showPast, setShowPast] = useState(false)

  useEffect(() => {
    intelligenceApi.getForecastLocations()
      .then(setLocations)
      .catch((cause) => console.error('No se pudo cargar el catálogo de ubicaciones.', cause))
  }, [])

  const location = locations.find((item) => item.id === locationId)
  const altitude = location ? (location.altitudes_m[terrain] ?? location.altitudes_m.mediana) : null

  useEffect(() => {
    let active = true
    setClimate(null)
    intelligenceApi.getClimatology(locationId)
      .then((response) => { if (active) setClimate(response) })
      .catch(() => { if (active) setClimate(null) })
    return () => { active = false }
  }, [locationId])

  useEffect(() => {
    let active = true
    intelligenceApi.getSeasonalOutlook(locationId)
      .then((response) => { if (active) { setOutlook(response); setOutlookState('ready') } })
      .catch(() => { if (active) { setOutlook(null); setOutlookState('error') } })
    return () => { active = false }
  }, [locationId])

  useEffect(() => {
    if (!location) return
    let active = true
    setLoading(true)
    setError(null)
    intelligenceApi.getPlantingAdvice(locationId, crop, altitude)
      .then((response) => { if (active) setAdvice(response) })
      .catch((cause) => {
        console.error('No se pudo calcular el asesor de siembra.', cause)
        if (active) setError('No se pudo calcular el riesgo de siembra para esta ubicación.')
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [locationId, crop, altitude, location])

  const grouped = useMemo(() => {
    const groups = new Map<string, ForecastLocation[]>()
    for (const item of locations) {
      const key = item.tipo === 'ESTACION' ? 'Estaciones SENAMHI' : `Provincia ${item.provincia || '—'}`
      groups.set(key, [...(groups.get(key) ?? []), item])
    }
    return [...groups.entries()]
  }, [locations])

  const enso = outlook?.enso ?? advice?.enso ?? null
  const history = outlook?.historico ?? null
  const upcoming = advice?.fechas.filter((row) => !row.pasada) ?? []
  const pastCount = (advice?.fechas.length ?? 0) - upcoming.length
  const visibleRows = advice ? (showPast || upcoming.length === 0 ? advice.fechas : upcoming) : []
  const best = advice?.mejor_ventana
  const isStation = location?.tipo === 'ESTACION'
  const altitudeGap = advice ? Math.abs(advice.diferencia_altitud_estacion_m) : 0

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Planificación"
        title="Siembra y temporada"
        description="Cuándo sembrar según la lluvia típica del distrito, la fase de El Niño y el riesgo de helada en la etapa sensible del cultivo."
        icon={Sprout}
        source="CHIRPS 1991-2025 · NOAA CPC (ONI) · SENAMHI · Tabla 4 de cultivos"
      />

      <Panel title="Chacra" subtitle="Elige el distrito, el cultivo y la parte del terreno donde está tu chacra">
        <div className="flex flex-wrap items-end gap-4">
          <label className="flex min-w-64 flex-1 flex-col gap-1 text-xs font-semibold text-secondary">
            Distrito o estación
            <select value={locationId} onChange={(event) => setLocationId(event.target.value)} className="predictive-select rounded-control border border-border bg-app px-3 py-2 text-sm text-content">
              {grouped.map(([group, items]) => (
                <optgroup key={group} label={group}>
                  {items.map((item) => <option key={item.id} value={item.id}>{item.nombre}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          <label className="flex min-w-44 flex-col gap-1 text-xs font-semibold text-secondary">
            Cultivo
            <select value={crop} onChange={(event) => setCrop(event.target.value)} className="predictive-select rounded-control border border-border bg-app px-3 py-2 text-sm text-content">
              {CROPS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <div role="radiogroup" aria-label="Parte del terreno de la chacra" className="flex flex-wrap gap-1 rounded-control border border-border bg-app p-1">
            {TERRAIN.map((item) => {
              const value = location?.altitudes_m[item.id]
              const disabled = isStation && item.id !== 'mediana'
              const checked = (isStation ? 'mediana' : terrain) === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  disabled={disabled}
                  onClick={() => setTerrain(item.id)}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold transition disabled:opacity-40 ${checked ? 'bg-primary text-on-primary' : 'text-secondary hover:text-content'}`}
                >
                  {item.label}{value ? ` · ${Math.round(value).toLocaleString('es-PE')} m` : ''}
                </button>
              )
            })}
          </div>
        </div>
      </Panel>

      <Panel
        title={advice ? `Cuándo sembrar ${advice.cultivo.split(' (')[0].toLowerCase()} · temporada ${advice.temporada}` : 'Cuándo sembrar'}
        subtitle={advice ? `Chacra a ${advice.altitud_m.toLocaleString('es-PE')} m · agua según ${advice.base_agua === 'todos' ? 'todos los años' : `los años ${advice.enso?.fase_nombre ?? ''}`} desde 1991` : undefined}
      >
        {loading && !advice && (
          <p className="flex items-center gap-2 text-sm text-secondary" aria-busy="true"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />Calculando…</p>
        )}
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        {advice && best && (
          <div className={loading ? 'opacity-60' : ''} aria-busy={loading}>
            <div className="flex flex-wrap items-center gap-3 rounded-control border border-border bg-app p-4">
              <CalendarDays aria-hidden="true" className="h-6 w-6 text-primary" />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold text-secondary">Mejor ventana que queda</p>
                {best.desde ? (
                  <p className="text-xl font-bold text-content">
                    {best.desde === best.hasta ? formatDate(best.desde) : `${formatDate(best.desde)} – ${formatDate(best.hasta)}`}
                  </p>
                ) : (
                  <p className="text-xl font-bold text-content">Sin fechas disponibles</p>
                )}
              </div>
              {best.nivel && <StatusBadge status={riskTone(best.nivel)}>Riesgo {riskShortLabel(best.nivel).toLowerCase()}</StatusBadge>}
            </div>
            {upcoming.length > 0 && upcoming.every((row) => !row.alcanza_madurez) && (
              <p className="mt-3 rounded-control border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-content">
                A {advice.altitud_m.toLocaleString('es-PE')} m el cultivo no completa su ciclo con la temperatura típica. Prueba con la altitud del fondo de valle o con otro cultivo.
              </p>
            )}
            {altitudeGap > 300 && (
              <p className="mt-3 text-xs leading-5 text-secondary">
                La helada se estima con la estación {advice.estacion_referencia.nombre} ({advice.estacion_referencia.altitud_m.toLocaleString('es-PE')} m), que está {altitudeGap.toLocaleString('es-PE')} m {advice.diferencia_altitud_estacion_m > 0 ? 'más abajo' : 'más arriba'} que tu chacra: tómala como referencia, no como valor exacto.
              </p>
            )}

            <figure className="mt-4">
              <figcaption className="text-xs font-semibold text-secondary">Riesgo según la fecha de siembra (cada cuadro es una fecha; ★ mejor ventana)</figcaption>
              <ol className="mt-2 flex gap-0.5" aria-label="Fechas de siembra con su nivel de riesgo">
                {advice.fechas.map((row) => {
                  const spec = isRiskLevel(row.riesgo) ? RISK_SCALE[row.riesgo] : null
                  const isBest = best.fechas.includes(row.fecha_siembra)
                  const isToday = row.fecha_siembra <= todayIso && todayIso < (advice.fechas[advice.fechas.indexOf(row) + 1]?.fecha_siembra ?? '9999')
                  return (
                    <li key={row.fecha_siembra} className="min-w-0 flex-1 text-center"
                      aria-label={`${formatDate(row.fecha_siembra)}: riesgo ${spec ? spec.label.toLowerCase() : 'sin dato'}${isBest ? ', mejor ventana' : ''}${row.pasada ? ', ya pasó' : ''}`}>
                      <span aria-hidden="true" className={`flex h-7 items-center justify-center rounded-sm text-[11px] font-bold text-black/80 ${row.pasada ? 'opacity-40' : ''} ${isToday ? 'ring-2 ring-content' : ''}`}
                        style={{ backgroundColor: spec?.mapHex ?? 'var(--border)' }}>
                        {isBest ? '★' : spec?.symbol}
                      </span>
                      <span aria-hidden="true" className={`mt-1 block text-[10px] ${isToday ? 'font-bold text-content' : 'text-muted'}`}>
                        {isToday ? 'hoy' : row.fecha_siembra.slice(5, 7) !== advice.fechas[advice.fechas.indexOf(row) - 1]?.fecha_siembra.slice(5, 7) ? MONTHS[Number(row.fecha_siembra.slice(5, 7)) - 1] : '\u00a0'}
                      </span>
                    </li>
                  )
                })}
              </ol>
              <p className="mt-2 flex flex-wrap gap-3 text-[11px] text-secondary" aria-hidden="true">
                {(['BAJO', 'MODERADO', 'ALTO', 'CRITICO'] as const).map((level) => (
                  <span key={level} className="flex items-center gap-1">
                    <span className="inline-flex h-3 w-3 items-center justify-center rounded-sm text-[8px] text-black/80" style={{ backgroundColor: RISK_SCALE[level].mapHex }}>{RISK_SCALE[level].symbol}</span>
                    {RISK_SCALE[level].label}
                  </span>
                ))}
              </p>
            </figure>

            <details className="mt-4">
              <summary className="cursor-pointer text-xs font-semibold text-primary">Ver la tabla fecha por fecha (agua, etapa sensible, helada y cosecha)</summary>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[760px] text-left text-xs">
                <caption className="sr-only">Riesgo por fecha de siembra</caption>
                <thead>
                  <tr className="border-b border-border text-secondary">
                    <th scope="col" className="px-2 py-2">Siembra</th>
                    <th scope="col" className="px-2 py-2">Riesgo</th>
                    <th scope="col" className="px-2 py-2 text-right">10 días secos después</th>
                    <th scope="col" className="px-2 py-2 text-right">Lluvias ya iniciadas</th>
                    <th scope="col" className="px-2 py-2">Etapa sensible</th>
                    <th scope="col" className="px-2 py-2 text-right">Noches con helada en esa etapa</th>
                    <th scope="col" className="px-2 py-2">Cosecha aprox.</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((row) => {
                    const isBest = best.fechas.includes(row.fecha_siembra)
                    return (
                      <tr key={row.fecha_siembra} className={`border-b border-border/50 ${row.pasada ? 'text-muted' : ''} ${isBest ? 'bg-primary/10' : ''}`}>
                        <th scope="row" className="px-2 py-1.5 font-semibold">
                          {formatDate(row.fecha_siembra)}{row.pasada ? ' (pasada)' : ''}{isBest ? ' ★' : ''}
                        </th>
                        <td className="px-2 py-1.5"><StatusBadge status={riskTone(row.riesgo)}>{riskShortLabel(row.riesgo)}</StatusBadge></td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{row.seco_10d_pct} % de años</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{row.lluvias_establecidas_pct} % de años</td>
                        <td className="px-2 py-1.5">
                          {row.alcanza_madurez ? `${formatDate(row.etapa_sensible_inicio)} – ${formatDate(row.etapa_sensible_fin)}` : 'No completa el ciclo'}
                        </td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{row.helada_etapa_sensible_pct === null ? '—' : `${row.helada_etapa_sensible_pct} %`}</td>
                        <td className="px-2 py-1.5">{formatDate(row.madurez)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {pastCount > 0 && upcoming.length > 0 && (
              <button type="button" onClick={() => setShowPast((value) => !value)} aria-expanded={showPast} className="mt-2 text-xs font-semibold text-primary hover:underline">
                {showPast ? 'Ocultar fechas pasadas' : `Ver también las ${pastCount} fechas que ya pasaron`}
              </button>
            )}
            </details>
            <details className="mt-3 text-xs text-secondary">
              <summary className="cursor-pointer font-semibold">Cómo se calcula</summary>
              <p className="mt-2 leading-5">{advice.metodo}</p>
              <p className="mt-1 leading-5">
                Etapa sensible de {advice.cultivo.split(' (')[0].toLowerCase()}: {advice.fechas[0]?.etapa_sensible}. Temperatura base {advice.t_base_c} °C.
                Nivel de riesgo: bajo si el problema ocurrió en menos del 15 % de los años, moderado hasta 30 %, alto hasta 50 % y crítico desde 50 %.
              </p>
            </details>
          </div>
        )}
      </Panel>
      {climate && <DistrictSeasonPanel climate={climate} placeName={location?.nombre ? titleCase(location.nombre) : 'el distrito'} />}

      <section aria-label="Fase de El Niño y temporada" className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <div className="rounded-panel border border-border bg-surface p-4 shadow-panel">
          <p className="flex items-center gap-2 text-xs font-bold text-secondary"><Waves aria-hidden="true" className="h-4 w-4 text-primary" />El Niño – La Niña ahora</p>
          {!enso && outlookState === 'loading' ? (
            <p className="mt-1 flex items-center gap-2 text-sm text-secondary" aria-busy="true"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />Consultando NOAA…</p>
          ) : enso ? (
            <>
              <p className="mt-1 text-2xl font-bold text-content">{enso.fase_nombre}</p>
              <p className="mt-1 text-xs leading-5 text-secondary">
                Temperatura del Pacífico central {signed(enso.anomalia_c)} °C respecto a lo normal ({enso.temporada} {enso.anio}).
                {enso.fase === 'nino' && ' En años El Niño las lluvias en el sur de Ayacucho tienden a ser más irregulares y escasas.'}
                {enso.fase === 'nina' && ' En años La Niña las lluvias tienden a ser más abundantes en la segunda mitad de la temporada.'}
              </p>
              <p className="mt-2 text-[11px] text-muted">{enso.fuente}</p>
            </>
          ) : (
            <p className="mt-1 text-sm text-secondary">No se pudo consultar el índice de NOAA. Las cifras de siembra usan todos los años.</p>
          )}
        </div>

        <Panel
          title={history ? `Cómo fue la lluvia en los ${history.anios} años ${history.fase_nombre} desde 1991` : 'Lluvia de la temporada según la fase de El Niño'}
          subtitle="Porcentaje de años en que cada mes fue seco, normal o lluvioso para este distrito (en un año cualquiera, 1 de cada 3)"
        >
          {history ? (
            <ul className="space-y-1.5" aria-label="Meses de la temporada">
              {SEASON_MONTHS.map((month) => {
                const row = history.mensual.find((item) => item.mes === month)
                if (!row) return null
                return (
                  <li key={month} className="grid grid-cols-[2.5rem_minmax(0,1fr)_8.5rem] items-center gap-2 text-xs">
                    <span className="font-semibold text-content">{MONTHS[month - 1]}</span>
                    <span className="flex h-4 overflow-hidden rounded-sm" aria-hidden="true">
                      <span className="bg-alert" style={{ width: `${row.seco_pct}%` }} />
                      <span style={{ width: `${row.normal_pct}%`, backgroundColor: "var(--text-muted)", opacity: 0.55 }} />
                      <span className="bg-primary" style={{ width: `${row.lluvioso_pct}%` }} />
                    </span>
                    <span className="text-secondary tabular-nums">
                      <span className={row.seco_pct >= 45 ? 'font-bold text-content' : ''}>seco {row.seco_pct} %</span> · lluvioso {row.lluvioso_pct} %
                    </span>
                  </li>
                )
              })}
              <li className="flex flex-wrap gap-3 pt-1 text-[11px] text-secondary" aria-hidden="true">
                <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-alert" />Seco</span>
                <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: "var(--text-muted)", opacity: 0.55 }} />Normal</span>
                <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-primary" />Lluvioso</span>
              </li>
            </ul>
          ) : (
            <p className="text-sm text-secondary">Sin datos históricos para esta ubicación.</p>
          )}
        </Panel>
      </section>

      {outlook?.modelo && (
        <Panel
          title="Pronóstico para los próximos meses"
          subtitle={`Probabilidad de que cada mes sea seco, normal o lluvioso (modelo europeo ECMWF, emitido el ${outlook.modelo.inicio}). Solo se resaltan los meses en que acertó más que el azar en este distrito`}
        >
          <ul className="space-y-1.5" aria-label="Probabilidad por mes según el modelo">
            {outlook.modelo.meses.map((row) => (
              <li key={`${row.anio}-${row.mes}`} className={`grid grid-cols-[4.5rem_minmax(0,1fr)_minmax(9rem,auto)] items-center gap-2 text-xs ${row.util ? '' : 'opacity-50'}`}>
                <span className="font-semibold text-content">{MONTHS[row.mes - 1]} {row.anio}</span>
                <span className="flex h-4 overflow-hidden rounded-sm" aria-hidden="true">
                  <span className="bg-alert" style={{ width: `${row.prob_seco_pct}%` }} />
                  <span style={{ width: `${row.prob_normal_pct}%`, backgroundColor: 'var(--text-muted)', opacity: 0.55 }} />
                  <span className="bg-primary" style={{ width: `${row.prob_lluvioso_pct}%` }} />
                </span>
                <span className="text-secondary tabular-nums">
                  {row.util
                    ? <>seco {row.prob_seco_pct} % · lluvioso {row.prob_lluvioso_pct} % <span className="text-muted">(acertó {row.aciertos_pct} %)</span></>
                    : <>sin acierto comprobado aquí{row.aciertos_pct !== null ? ` (${row.aciertos_pct} %)` : ''}</>}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs leading-5 text-secondary">
            Solo se resaltan los meses en que el modelo acertó más que el azar en este distrito ({outlook.modelo.criterio_util}). Los demás se muestran atenuados: para esos meses guíate por los años con la misma fase de El Niño.
          </p>
        </Panel>
      )}

    </div>
  )
}
