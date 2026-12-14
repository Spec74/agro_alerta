import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { CalendarDays, MapPin, Sprout } from 'lucide-react'
import { useAuth } from '../lib/auth'
import { accountsApi, type Parcel } from '../services/accountsApi'
import { intelligenceApi } from '../services/intelligenceApi'

/** Cultivos con umbrales y fenología (Tabla 4) y su clave en la API de predicción. */
export const SCENARIO_CROPS: Array<{ value: string; label: string; parcelKey: string }> = [
  { value: 'PAPA', label: 'Papa', parcelKey: 'papa' },
  { value: 'MAIZ AMILACEO', label: 'Maíz amiláceo', parcelKey: 'maiz' },
  { value: 'QUINUA', label: 'Quinua', parcelKey: 'quinua' },
  { value: 'CEBADA', label: 'Cebada', parcelKey: 'cebada' },
  { value: 'HABA', label: 'Haba', parcelKey: 'haba' },
]

const DEFAULT_DISTRICT = 'AYACUCHO'

export interface Scenario {
  distrito: string
  cultivo: string
  siembra: string | null
}

/**
 * Selección compartida por Predicción y Prescripción: vive en la URL (?distrito=&cultivo=&siembra=)
 * para que al pasar de un módulo a otro se mantenga el mismo distrito, cultivo y fecha de siembra.
 */
export function useScenario(): [Scenario, (patch: Partial<Scenario>) => void] {
  const [params, setParams] = useSearchParams()
  const scenario: Scenario = {
    distrito: params.get('distrito')?.trim().toUpperCase() || DEFAULT_DISTRICT,
    cultivo: params.get('cultivo')?.trim().toUpperCase() || 'PAPA',
    siembra: params.get('siembra') || null,
  }
  const update = (patch: Partial<Scenario>) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      for (const [key, value] of Object.entries(patch)) {
        if (value) next.set(key, String(value))
        else next.delete(key)
      }
      return next
    }, { replace: true })
  }
  return [scenario, update]
}

/** Enlace a otro módulo conservando la selección actual. */
export function scenarioLink(path: string, scenario: Scenario) {
  const params = new URLSearchParams({ distrito: scenario.distrito, cultivo: scenario.cultivo })
  if (scenario.siembra) params.set('siembra', scenario.siembra)
  return `${path}?${params.toString()}`
}

const selectClass = 'w-full rounded-control border border-border bg-app px-3 py-2 text-sm text-content'
const labelClass = 'flex flex-col gap-1 text-xs font-semibold text-secondary'

export function ScenarioPicker({
  scenario,
  onChange,
  sowingUsed,
}: {
  scenario: Scenario
  onChange: (patch: Partial<Scenario>) => void
  /** Fecha de siembra que usó el cálculo y su origen, para explicarla. */
  sowingUsed?: { fecha: string | null; origen: string | null } | null
}) {
  const { user } = useAuth()
  const [districts, setDistricts] = useState<Array<{ provincia_norm: string; distrito_norm: string }>>([])
  const [parcels, setParcels] = useState<Parcel[]>([])

  useEffect(() => {
    intelligenceApi.getGestionAgricola()
      .then((data) => setDistricts(data?.catalogo_distritos ?? []))
      .catch((cause) => console.error('No se pudo cargar el catálogo de distritos.', cause))
  }, [])

  useEffect(() => {
    if (!user) { setParcels([]); return }
    accountsApi.parcels().then((data) => setParcels(data.parcelas)).catch(() => setParcels([]))
  }, [user])

  const sortedDistricts = useMemo(
    () => [...districts].sort((a, b) => a.distrito_norm.localeCompare(b.distrito_norm, 'es')),
    [districts],
  )

  const applyParcel = (id: string) => {
    const parcel = parcels.find((item) => item.id === id)
    if (!parcel) return
    const crop = SCENARIO_CROPS.find((item) => item.parcelKey === parcel.cultivo)
    onChange({
      distrito: (parcel.distrito ?? scenario.distrito).toUpperCase(),
      cultivo: crop?.value ?? scenario.cultivo,
      siembra: parcel.fecha_siembra,
    })
  }

  const sowingText = sowingUsed?.fecha
    ? `${new Date(`${sowingUsed.fecha}T12:00:00Z`).toLocaleDateString('es-PE', { day: 'numeric', month: 'long', timeZone: 'UTC' })}${
        sowingUsed.origen === 'inicio_lluvias_tipico' ? ' · inicio típico de lluvias del distrito' : ' · fecha indicada'}`
    : sowingUsed
      ? 'Aún no empieza la siembra en este distrito: se usa la etapa más sensible del cultivo.'
      : null

  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      {parcels.length > 0 && (
        <label className={labelClass}>
          Mi parcela
          <select defaultValue="" onChange={(e) => applyParcel(e.target.value)} className={selectClass}>
            <option value="" disabled>Elegir una de mis parcelas…</option>
            {parcels.map((parcel) => <option key={parcel.id} value={parcel.id}>{parcel.nombre} · {parcel.distrito}</option>)}
          </select>
        </label>
      )}
      <label className={labelClass}>
        <span className="flex items-center gap-1"><MapPin aria-hidden="true" className="h-3.5 w-3.5" />Distrito</span>
        <select value={scenario.distrito} onChange={(e) => onChange({ distrito: e.target.value })} className={selectClass}>
          {sortedDistricts.length === 0 && <option value={scenario.distrito}>{scenario.distrito}</option>}
          {sortedDistricts.map((d) => (
            <option key={`${d.provincia_norm}-${d.distrito_norm}`} value={d.distrito_norm}>{d.distrito_norm} ({d.provincia_norm})</option>
          ))}
        </select>
      </label>
      <label className={labelClass}>
        <span className="flex items-center gap-1"><Sprout aria-hidden="true" className="h-3.5 w-3.5" />Cultivo</span>
        <select value={scenario.cultivo} onChange={(e) => onChange({ cultivo: e.target.value })} className={selectClass}>
          {SCENARIO_CROPS.map((crop) => <option key={crop.value} value={crop.value}>{crop.label}</option>)}
        </select>
      </label>
      <label className={labelClass}>
        <span className="flex items-center gap-1"><CalendarDays aria-hidden="true" className="h-3.5 w-3.5" />Fecha de siembra (opcional)</span>
        <input type="date" value={scenario.siembra ?? ''} onChange={(e) => onChange({ siembra: e.target.value || null })} className={selectClass} />
        {sowingText && <span className="font-normal text-muted">{scenario.siembra ? 'Usada para estimar la etapa del cultivo.' : `Sin fecha: ${sowingText}`}</span>}
      </label>
      {!user && (
        <p className="text-xs text-secondary md:col-span-2 xl:col-span-4">
          <Link to="/cuenta" className="font-semibold text-primary hover:underline">Ingresa</Link> para elegir directamente una de tus parcelas.
        </p>
      )}
    </div>
  )
}
