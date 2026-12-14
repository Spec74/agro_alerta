import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ChevronDown, CloudRain, CloudSun, Loader2, MapPin, Snowflake, Sprout } from 'lucide-react'
import { PageHeader, Panel, StatusBadge } from '../components/ui'
import { SCENARIO_CROPS } from '../lib/crops'
import { normalWeekRain } from '../components/ClimatologyPanel'
import { useAuth } from '../lib/auth'
import { likelihoodText } from '../lib/likelihood'
import { RISK_SCALE, riskShortLabel, riskTone, type RiskLevel } from '../lib/riskScale'
import { accountsApi, type Parcel, type ParcelStatus } from '../services/accountsApi'
import {
  intelligenceApi,
  type ClimatologyResponse,
  type ForecastLocation,
  type PrediccionIntegralResponse,
  type RegionalForecast,
  type RegionalLocation,
} from '../services/intelligenceApi'

const STORAGE_KEY = 'agroalerta.micampo'
const dayFormat = new Intl.DateTimeFormat('es-PE', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' })
const shortDay = new Intl.DateTimeFormat('es-PE', { weekday: 'short', day: 'numeric', timeZone: 'UTC' })
const formatDay = (iso: string) => dayFormat.format(new Date(`${iso}T12:00:00Z`))
const formatShort = (iso: string) => shortDay.format(new Date(`${iso}T12:00:00Z`))
const titleCase = (text: string | null | undefined) => (text ?? '').toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase())
const sentence = (text: string) => {
  const lower = text.toLowerCase().replace(/(\d+) d\b/g, '$1 días')
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}
const rank = (level: string) => RISK_SCALE[level as RiskLevel]?.rank ?? 0

interface Selection {
  tipo: 'distrito' | 'parcela'
  id: string
  cultivo: string
  siembra: string | null
}

function readSelection(): Selection {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw) return JSON.parse(raw) as Selection
  } catch {
    // selección guardada ilegible: se usa la predeterminada
  }
  return { tipo: 'distrito', id: '050101', cultivo: 'PAPA', siembra: null }
}

export default function MyField() {
  const { user } = useAuth()
  const [params] = useSearchParams()
  const [selection, setSelection] = useState<Selection>(() => {
    const fromUrl = params.get('id')
    return fromUrl && /^\d{6}$/.test(fromUrl) ? { ...readSelection(), tipo: 'distrito', id: fromUrl } : readSelection()
  })
  const [locations, setLocations] = useState<ForecastLocation[]>([])
  const [parcels, setParcels] = useState<Parcel[]>([])
  const [regional, setRegional] = useState<RegionalForecast | null>(null)
  const [prediction, setPrediction] = useState<PrediccionIntegralResponse | null>(null)
  const [parcelStatus, setParcelStatus] = useState<ParcelStatus | null>(null)
  const [climate, setClimate] = useState<ClimatologyResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(selection)) }, [selection])

  useEffect(() => {
    intelligenceApi.getForecastLocations()
      .then((items) => setLocations(items.filter((item) => item.tipo === 'DISTRITO').sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))))
      .catch(() => setError('No se pudo cargar la lista de distritos.'))
    let active = true
    let timer: number | undefined
    const loadRegional = () => intelligenceApi.getRegionalForecast()
      .then((result) => {
        if (!active) return
        if ('ubicaciones' in result) setRegional(result)
        else timer = window.setTimeout(loadRegional, 8000)
      })
      .catch(() => { if (active) setError('No se pudo cargar el pronóstico de 15 días.') })
    loadRegional()
    return () => { active = false; window.clearTimeout(timer) }
  }, [])

  useEffect(() => {
    if (!user) { setParcels([]); return }
    accountsApi.parcels().then((data) => setParcels(data.parcelas.filter((p) => p.activa))).catch(() => setParcels([]))
  }, [user])

  const parcel = selection.tipo === 'parcela' ? parcels.find((p) => p.id === selection.id) ?? null : null
  const districtId = parcel?.ubigeo ?? (selection.tipo === 'distrito' ? selection.id : '050101')
  const cropValue = parcel ? (SCENARIO_CROPS.find((c) => c.parcelKey === parcel.cultivo)?.value ?? 'PAPA') : selection.cultivo
  const sowing = parcel ? parcel.fecha_siembra : selection.siembra

  useEffect(() => {
    let active = true
    setPrediction(null)
    intelligenceApi.getPrediccionIntegral({ ubigeo: districtId, cultivo: cropValue, fecha_siembra: sowing })
      .then((result) => { if (active) setPrediction(result) })
      .catch(() => { if (active) setPrediction(null) })
    intelligenceApi.getClimatology(districtId).then((result) => { if (active) setClimate(result) }).catch(() => { if (active) setClimate(null) })
    return () => { active = false }
  }, [districtId, cropValue, sowing])

  useEffect(() => {
    if (!parcel) { setParcelStatus(null); return }
    let active = true
    accountsApi.parcelStatus(parcel.id).then((result) => { if (active) setParcelStatus(result) }).catch(() => { if (active) setParcelStatus(null) })
    return () => { active = false }
  }, [parcel])

  // Si el pronóstico regional aún se está calculando (minutos tras un despliegue), se pide el del distrito.
  const [single, setSingle] = useState<RegionalLocation | null>(null)
  useEffect(() => {
    if (regional?.ubicaciones[districtId]) { setSingle(null); return }
    let active = true
    intelligenceApi.getForecast15Days(districtId, 'mediana')
      .then((result) => {
        if (!active) return
        setSingle({
          id: districtId, tipo: 'DISTRITO', nombre: result.ubicacion.nombre, provincia: result.ubicacion.provincia,
          lat: result.ubicacion.lat, lon: result.ubicacion.lon, altitud_m: result.ubicacion.altitud_usada_m, estacion_referencia: null,
          dias: result.dias.map((d) => ({
            fecha: d.fecha, modelos: d.modelos ?? null, helada_nivel: d.helada.nivel_riesgo, helada_prob: d.helada.prob_tmin_le_0_pct,
            tmin_p50: d.helada.tmin_p50_c, tmin_p10: d.helada.tmin_p10_c, lluvia_prob: d.lluvia.prob_ge_1mm_pct,
            lluvia_mm: d.lluvia.mm_p50, lluvia_fuerte_prob: d.lluvia.prob_ge_10mm_pct,
          })),
          acumulados: result.acumulados,
        })
      })
      .catch(() => { if (active) setSingle(null) })
    return () => { active = false }
  }, [districtId, regional])
  const district: RegionalLocation | undefined = regional?.ubicaciones[districtId] ?? single ?? undefined
  const week = district?.dias.slice(0, 7) ?? []
  const frostWorst = useMemo(() => week.reduce<(typeof week)[number] | null>((worst, day) =>
    !worst || rank(day.helada_nivel) > rank(worst.helada_nivel) ? day : worst, null), [week])
  const location = locations.find((loc) => loc.id === districtId)
  const placeName = parcel ? parcel.nombre : titleCase(location?.nombre ?? prediction?.ubicacion.distrito ?? '')
  const crop = SCENARIO_CROPS.find((c) => c.value === cropValue)
  const stage = parcelStatus?.etapa ?? prediction?.recomendaciones.etapa_referencia ?? null
  const alertThreshold = parcelStatus?.umbral_alerta_c ?? prediction?.recomendaciones.umbral_helada_c
  const damageThreshold = parcelStatus?.umbral_dano_c ?? prediction?.recomendaciones.umbral_dano_c

  // Helada: en una parcela manda el cálculo con el umbral del cultivo en su punto exacto (3 días).
  const parcelFrost = parcelStatus?.eventos.filter((e) => e.peligro === 'helada').reduce<ParcelStatus['eventos'][number] | null>((worst, e) =>
    !worst || rank(e.nivel) > rank(worst.nivel) ? e : worst, null) ?? null
  const frostLevel = (parcelFrost && rank(parcelFrost.nivel) >= rank(frostWorst?.helada_nivel ?? 'BAJO') ? parcelFrost.nivel : frostWorst?.helada_nivel) ?? 'BAJO'
  const frostSentence = parcelFrost && rank(parcelFrost.nivel) > 0 && rank(parcelFrost.nivel) >= rank(frostWorst?.helada_nivel ?? 'BAJO')
    ? `Helada el ${formatDay(parcelFrost.fecha)}: ${likelihoodText(parcelFrost.prob_alerta_pct)} de bajar de ${alertThreshold} °C. Mínima esperada ${parcelFrost.tmin_p50_c} °C.`
    : frostWorst && rank(frostWorst.helada_nivel) > 0
      ? `Helada el ${formatDay(frostWorst.fecha)}: ${likelihoodText(frostWorst.helada_prob)}. Mínima esperada ${frostWorst.tmin_p50} °C.`
      : week.length ? 'Sin helada en los próximos 7 días.' : null

  const weekRain = district?.acumulados?.[0]
  const normal = climate && weekRain ? normalWeekRain(climate, weekRain.desde) : null
  const rainSentence = weekRain && weekRain.mm_p50 !== null
    ? `Lluvia esperada esta semana: ${weekRain.mm_p50} mm${normal !== null ? ` (lo normal son ${normal} mm: ${weekRain.mm_p50 < normal * 0.75 ? 'menos de lo normal' : weekRain.mm_p50 > normal * 1.25 ? 'más de lo normal' : 'lo normal'})` : ''}.`
    : null
  const actions = (prediction?.recomendaciones.acciones ?? []).filter((a) => a.amenaza !== 'CONDICIONES ESTABLES')

  const chooseLocation = (value: string) => {
    if (value.startsWith('parcela:')) setSelection({ ...selection, tipo: 'parcela', id: value.slice(8) })
    else setSelection({ ...selection, tipo: 'distrito', id: value })
  }

  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Inicio" title="Mi campo" icon={Sprout}
        description="Qué tiempo viene para tu chacra y qué hacer, en una sola página."
        source="Ensamble de 5 modelos calibrado con SENAMHI · modelo local de heladas · Tabla 4 de cultivos" />

      <Panel title="¿Dónde está tu chacra?">
        <div className="grid gap-3 md:grid-cols-3">
          <label className="flex flex-col gap-1 text-xs font-semibold text-secondary">
            <span className="flex items-center gap-1"><MapPin aria-hidden="true" className="h-3.5 w-3.5" />Parcela o distrito</span>
            <select value={parcel ? `parcela:${parcel.id}` : districtId} onChange={(e) => chooseLocation(e.target.value)} className="rounded-control border border-border bg-app px-3 py-2 text-sm text-content">
              {parcels.length > 0 && (
                <optgroup label="Mis parcelas">
                  {parcels.map((p) => <option key={p.id} value={`parcela:${p.id}`}>{p.nombre} · {titleCase(p.distrito)}</option>)}
                </optgroup>
              )}
              <optgroup label="Distritos">
                {locations.length === 0 && <option value={districtId}>{districtId}</option>}
                {locations.map((loc) => <option key={loc.id} value={loc.id}>{titleCase(loc.nombre)} ({titleCase(loc.provincia)})</option>)}
              </optgroup>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold text-secondary">
            <span className="flex items-center gap-1"><Sprout aria-hidden="true" className="h-3.5 w-3.5" />Cultivo</span>
            <select value={cropValue} disabled={!!parcel} onChange={(e) => setSelection({ ...selection, cultivo: e.target.value })} className="rounded-control border border-border bg-app px-3 py-2 text-sm text-content disabled:opacity-60">
              {SCENARIO_CROPS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold text-secondary">
            Fecha de siembra (opcional)
            <input type="date" value={sowing ?? ''} disabled={!!parcel} onChange={(e) => setSelection({ ...selection, siembra: e.target.value || null })} className="rounded-control border border-border bg-app px-3 py-2 text-sm text-content disabled:opacity-60" />
          </label>
        </div>
        {!user && <p className="mt-3 text-xs text-secondary"><Link to="/cuenta" className="font-semibold text-primary hover:underline">Registra tu parcela</Link> para recibir estas alertas por correo, calculadas en su punto y altitud exactos.</p>}
      </Panel>

      {error && <p role="alert" className="text-sm text-danger">{error}</p>}

      <section aria-label="Avisos" className="grid gap-4 lg:grid-cols-2">
        <article className="rounded-panel border border-border bg-surface p-5 shadow-panel" aria-live="polite">
          <div className="flex items-start justify-between gap-3">
            <h2 className="flex items-center gap-2 text-base font-bold text-content"><Snowflake aria-hidden="true" className="h-5 w-5 text-primary" />Helada</h2>
            {frostSentence && <StatusBadge status={riskTone(frostLevel)}>{riskShortLabel(frostLevel)}</StatusBadge>}
          </div>
          {!frostSentence && <p className="mt-2 flex items-center gap-2 text-sm text-secondary"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />Calculando…</p>}
          {frostSentence && <p className="mt-2 text-lg font-semibold leading-7 text-content">{frostSentence}</p>}
          {frostSentence && rank(frostLevel) > 0 && <p className="mt-2 text-sm text-content">{RISK_SCALE[frostLevel as RiskLevel].action}</p>}
          {crop && stage && alertThreshold !== undefined && (
            <p className="mt-3 text-xs text-secondary">
              {crop.label} en {stage.toLowerCase()}: se resiente desde {alertThreshold} °C{damageThreshold !== undefined && damageThreshold !== null ? ` y se daña desde ${damageThreshold} °C` : ''}.
            </p>
          )}
        </article>
        <article className="rounded-panel border border-border bg-surface p-5 shadow-panel">
          <h2 className="flex items-center gap-2 text-base font-bold text-content"><CloudRain aria-hidden="true" className="h-5 w-5 text-primary" />Lluvia</h2>
          {rainSentence ? <p className="mt-2 text-lg font-semibold leading-7 text-content">{rainSentence}</p> : <p className="mt-2 flex items-center gap-2 text-sm text-secondary"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />Calculando…</p>}
          <Link to={`/siembra?id=${districtId}&cultivo=${crop?.parcelKey ?? "papa"}`} className="mt-3 inline-block text-xs font-semibold text-primary hover:underline">¿Conviene sembrar? Ver la mejor fecha</Link>
        </article>
      </section>

      {actions.length > 0 && (
        <Panel title="Qué hacer">
          <ul className="space-y-2">
            {actions.map((action) => (
              <li key={action.amenaza + action.recomendacion} className="rounded-control border border-border bg-app p-3 text-sm text-content">
                <span className="block text-xs font-bold text-secondary">{sentence(action.amenaza)}</span>
                {action.recomendacion}
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <Panel title={`Próximos 7 días en ${placeName || 'tu zona'}`} subtitle="Mínima esperada y probabilidad de lluvia de cada día">
        {week.length === 0
          ? <p className="flex items-center gap-2 text-sm text-secondary"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />Preparando el pronóstico de los distritos…</p>
          : (
            <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
              {week.map((day) => {
                const frost = rank(day.helada_nivel) > 0
                const rainy = (day.lluvia_prob ?? 0) >= 60
                const Icon = frost ? Snowflake : rainy ? CloudRain : CloudSun
                return (
                  <li key={day.fecha} className="rounded-control border border-border bg-app p-3 text-center">
                    <p className="text-xs font-semibold capitalize text-content">{formatShort(day.fecha)}</p>
                    <Icon aria-hidden="true" className={`mx-auto my-2 h-6 w-6 ${frost ? 'text-primary' : 'text-secondary'}`} />
                    <p className="text-sm font-bold tabular-nums text-content">{day.tmin_p50 ?? '—'} °C</p>
                    <p className="text-[11px] text-secondary">lluvia {likelihoodText(day.lluvia_prob)}</p>
                    {frost && <span className="mt-1 inline-block"><StatusBadge status={riskTone(day.helada_nivel)}>Helada {riskShortLabel(day.helada_nivel).toLowerCase()}</StatusBadge></span>}
                  </li>
                )
              })}
            </ol>
          )}
        <div className="mt-3 flex flex-wrap gap-4 text-xs font-semibold">
          <Link to={`/pronostico?id=${districtId}`} className="text-primary hover:underline">Ver los 15 días con gráficos</Link>
          <Link to="/mapa" className="text-primary hover:underline">Ver en el mapa de riesgo</Link>
        </div>
      </Panel>

      {prediction && (
        <details className="rounded-panel border border-border bg-surface">
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-4 text-sm font-semibold text-content">
            Detalle técnico: modelo local de 72 horas, etapa del cultivo y riesgo de la campaña
            <ChevronDown aria-hidden="true" className="h-4 w-4 text-muted" />
          </summary>
          <div className="space-y-4 px-4 pb-4 text-sm">
            <table className="w-full text-left text-xs">
              <caption className="mb-1 text-left text-secondary">Modelo local entrenado con SENAMHI · estación {prediction.ubicacion.estacion_referencia} ({prediction.ubicacion.altitud_msnm} m)</caption>
              <thead><tr className="border-b border-border text-secondary"><th className="py-1">Noche</th><th className="py-1 text-right">Helada (0 °C)</th><th className="py-1 text-right">Mínima</th><th className="py-1 text-right">Rango (8 de 10 casos)</th></tr></thead>
              <tbody>
                {(['+1d', '+2d', '+3d'] as const).map((key, index) => {
                  const h = prediction.pronostico_heladas[key]
                  return (
                    <tr key={key} className="border-b border-border/50">
                      <th scope="row" className="py-1 font-semibold">{['Mañana', 'Pasado mañana', 'En 3 días'][index]}</th>
                      <td className="py-1 text-right">{likelihoodText(h.probabilidad_helada_pct)}</td>
                      <td className="py-1 text-right tabular-nums">{h.tmin_estimada_c} °C</td>
                      <td className="py-1 text-right tabular-nums">{h.tmin_p10_c ?? '—'} a {h.tmin_p90_c ?? '—'} °C</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <dl className="grid gap-2 text-xs sm:grid-cols-3">
              <div><dt className="text-secondary">Etapa del cultivo</dt><dd className="font-semibold text-content">{stage ?? '—'}{prediction.fisica_andina?.fenologia_gdd ? ` (${prediction.fisica_andina.fenologia_gdd.gdd_acumulado} grados-día)` : ''}</dd></div>
              <div><dt className="text-secondary">Tipo de helada mañana</dt><dd className="font-semibold text-content">{prediction.fisica_andina?.tipo_helada_24h === 'HELADA_NEGRA' ? 'Seca (más dañina)' : prediction.fisica_andina?.tipo_helada_24h === 'HELADA_BLANCA' ? 'Con escarcha' : prediction.fisica_andina?.tipo_helada_24h ? 'Sin helada' : 'Sin dato de humedad'}</dd></div>
              <div><dt className="text-secondary">Riesgo de pérdida en la campaña</dt><dd className="font-semibold text-content">{prediction.riesgo_campana.probabilidad_perdida_pct === null ? 'Sin registros de pérdidas' : `${prediction.riesgo_campana.probabilidad_perdida_pct} %`}</dd></div>
            </dl>
            <Link to="/dashboard" className="text-xs font-semibold text-primary hover:underline">Precisión de los modelos y fuentes de datos</Link>
          </div>
        </details>
      )}
    </div>
  )
}
