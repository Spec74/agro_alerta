import { titleCase } from '../lib/text'
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { CircleMarker, MapContainer, Polygon, TileLayer, Tooltip } from 'react-leaflet'
import { ParcelLocator, type LocatorValue } from '../components/ParcelLocator'
import { formatArea } from '../lib/geo'
import 'leaflet/dist/leaflet.css'
import { Bell, Download, Loader2, LogOut, MapPin, Plus, Snowflake, Sprout, Trash2, Wheat } from 'lucide-react'
import { PageHeader, Panel, StatusBadge } from '../components/ui'
import { useAuth } from '../lib/auth'
import { riskShortLabel, riskTone } from '../lib/riskScale'
import {
  accountsApi,
  apiErrorMessage,
  type AccountsStatus,
  type AlertLevel,
  type Parcel,
  type ParcelStatus,
  type SentAlert,
} from '../services/accountsApi'

const inputClass = 'w-full rounded-control border border-border bg-app px-3 py-2 text-sm text-content focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30'
const labelClass = 'flex flex-col gap-1 text-xs font-semibold text-secondary'
const dayFormat = new Intl.DateTimeFormat('es-PE', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const formatDay = (iso: string) => dayFormat.format(new Date(`${iso}T12:00:00Z`))

const LEVEL_OPTIONS: Array<{ value: AlertLevel; label: string }> = [
  { value: 'MODERADO', label: 'Desde moderado (recomendado)' },
  { value: 'ALTO', label: 'Desde alto' },
  { value: 'CRITICO', label: 'Solo crítico' },
]

function ParcelForm({ crops, onCreated, onCancel }: { crops: AccountsStatus['cultivos']; onCreated: (parcel: Parcel) => void; onCancel: () => void }) {
  const [form, setForm] = useState({ nombre: '', cultivo: crops[0]?.id ?? 'papa', fecha_siembra: '' })
  const [located, setLocated] = useState<LocatorValue>({ location: null, info: null })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!located.location) {
      setError(located.info?.dentro_ayacucho === false
        ? 'La ubicación está fuera de Ayacucho. Usa el buscador para ir a tu distrito.'
        : 'Indica dónde está la parcela: busca el lugar y marca un punto o dibuja el contorno.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      onCreated(await accountsApi.createParcel({ ...located.location, nombre: form.nombre, cultivo: form.cultivo, fecha_siembra: form.fecha_siembra || null }))
    } catch (cause) {
      setError(apiErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-3 md:grid-cols-3">
        <label className={labelClass}>
          Nombre de la parcela
          <input required minLength={2} maxLength={80} placeholder="Ej. Chacra de abajo" value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} className={inputClass} />
        </label>
        <label className={labelClass}>
          Cultivo
          <select value={form.cultivo} onChange={(e) => setForm({ ...form, cultivo: e.target.value })} className={inputClass}>
            {crops.map((crop) => <option key={crop.id} value={crop.id}>{crop.nombre}</option>)}
          </select>
        </label>
        <label className={labelClass}>
          Fecha de siembra
          <input type="date" value={form.fecha_siembra} onChange={(e) => setForm({ ...form, fecha_siembra: e.target.value })} className={inputClass} aria-describedby="ayuda-siembra" />
          <span id="ayuda-siembra" className="font-normal text-muted">Con ella estimamos la etapa del cultivo. Sin fecha, usamos la etapa más sensible.</span>
        </label>
      </div>
      <ParcelLocator onChange={setLocated} />
      {error && <p role="alert" className="rounded-control border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-content">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy || !located.location} className="inline-flex items-center gap-2 rounded-control bg-primary px-4 py-2 text-sm font-semibold text-on-primary disabled:opacity-50">
          {busy && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />}Guardar parcela
        </button>
        <button type="button" onClick={onCancel} className="rounded-control border border-border px-4 py-2 text-sm font-semibold text-secondary">Cancelar</button>
      </div>
    </form>
  )
}

function LocationEditor({ parcel, onSaved, onCancel }: { parcel: Parcel; onSaved: (parcel: Parcel) => void; onCancel: () => void }) {
  const [located, setLocated] = useState<LocatorValue>({ location: null, info: null })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    if (!located.location) return
    setBusy(true)
    try {
      onSaved(await accountsApi.updateParcelLocation(parcel.id, located.location))
    } catch (cause) {
      setError(apiErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mt-3 space-y-3 rounded-control border border-border bg-app p-3">
      <ParcelLocator initial={{ lat: parcel.lat, lon: parcel.lon, contorno: parcel.contorno }} onChange={setLocated} />
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={save} disabled={busy || !located.location} className="inline-flex items-center gap-2 rounded-control bg-primary px-3 py-1.5 text-xs font-semibold text-on-primary disabled:opacity-50">
          {busy && <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />}Guardar ubicación
        </button>
        <button type="button" onClick={onCancel} className="rounded-control border border-border px-3 py-1.5 text-xs font-semibold text-secondary">Cancelar</button>
      </div>
    </div>
  )
}

function ParcelsOverview({ parcels }: { parcels: Parcel[] }) {
  const bounds = useMemo(() => {
    const points = parcels.flatMap((p) => (p.contorno ? p.contorno.map(([lon, lat]) => [lat, lon] as [number, number]) : [[p.lat, p.lon] as [number, number]]))
    return points.length ? points : null
  }, [parcels])
  if (!bounds) return null
  return (
    <div className="relative isolate z-0 mb-4 h-64 overflow-hidden rounded-control border border-border" role="img" aria-label={`Mapa con ${parcels.length} ${parcels.length === 1 ? "parcela registrada" : "parcelas registradas"}`}>
      <MapContainer bounds={bounds} boundsOptions={{ padding: [30, 30], maxZoom: 16 }} className="h-full w-full" scrollWheelZoom={false}>
        <TileLayer url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}" attribution="Imágenes &copy; Esri, Maxar, Earthstar Geographics" maxZoom={19} />
        <TileLayer url="https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}" maxZoom={14} />
        {parcels.map((p) => (p.contorno
          ? <Polygon key={p.id} positions={p.contorno.map(([lon, lat]) => [lat, lon] as [number, number])} pathOptions={{ color: '#facc15', weight: 2, fillOpacity: 0.25 }}><Tooltip>{p.nombre}</Tooltip></Polygon>
          : <CircleMarker key={p.id} center={[p.lat, p.lon]} radius={8} pathOptions={{ color: '#ffffff', weight: 2, fillColor: '#16a34a', fillOpacity: 0.95 }}><Tooltip>{p.nombre}</Tooltip></CircleMarker>))}
      </MapContainer>
    </div>
  )
}

function ParcelCard({ parcel, onChange, onDelete }: { parcel: Parcel; onChange: (parcel: Parcel) => void; onDelete: (id: string) => void }) {
  const [status, setStatus] = useState<ParcelStatus | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [sowing, setSowing] = useState(parcel.fecha_siembra ?? '')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [moving, setMoving] = useState(false)

  useEffect(() => {
    let active = true
    accountsApi.parcelStatus(parcel.id)
      .then((result) => { if (active) { setStatus(result); setStatusError(null) } })
      .catch((cause) => { if (active) setStatusError(apiErrorMessage(cause, 'No se pudo calcular el riesgo.')) })
    return () => { active = false }
  }, [parcel.id, parcel.cultivo, parcel.fecha_siembra])

  const save = async () => {
    try {
      onChange(await accountsApi.updateParcel(parcel.id, { fecha_siembra: sowing || null }))
      setEditing(false)
    } catch (cause) {
      setStatusError(apiErrorMessage(cause))
    }
  }

  const toggleActive = async () => onChange(await accountsApi.updateParcel(parcel.id, { activa: !parcel.activa }))
  const frost = status?.eventos.filter((event) => event.peligro === 'helada') ?? []
  const dry = status?.eventos.find((event) => event.peligro === 'sequia_siembra' && event.nivel !== 'BAJO')
  const worstEvent = status?.eventos.find((event) => event.nivel === status.nivel && event.nivel !== 'BAJO')

  return (
    <article className="rounded-panel border border-border bg-surface p-4 shadow-panel" aria-labelledby={`parcela-${parcel.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 id={`parcela-${parcel.id}`} className="text-base font-bold text-content">{parcel.nombre}</h3>
          <p className="text-xs text-secondary">
            {parcel.cultivo_nombre} · {parcel.distrito ? titleCase(parcel.distrito) : '—'} · {Math.round(parcel.altitud_m).toLocaleString('es-PE')} m
            {parcel.area_ha ? ` · ${formatArea(parcel.area_ha)}${parcel.origen_area === 'declarada' ? ' (declarada)' : ''}` : ''}
            {parcel.fecha_siembra ? ` · sembrada el ${formatDay(parcel.fecha_siembra)}` : ' · sin fecha de siembra'}
          </p>
        </div>
        {!parcel.activa ? <StatusBadge status="neutral">Alertas en pausa</StatusBadge> : status && <StatusBadge status={riskTone(status.nivel)}>Riesgo {riskShortLabel(status.nivel).toLowerCase()}</StatusBadge>}
      </div>

      {!status && !statusError && <p className="mt-3 flex items-center gap-2 text-xs text-secondary"><Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />Calculando el pronóstico de esta parcela…</p>}
      {statusError && <p role="alert" className="mt-3 text-xs text-danger">{statusError}</p>}
      {status && (
        <div className="mt-3 space-y-2 text-xs text-content">
          <p>
            <Sprout aria-hidden="true" className="mr-1 inline h-3.5 w-3.5 text-primary" />
            Etapa {status.criterio_etapa === 'etapa_actual' ? 'estimada' : 'más sensible (sin fecha de siembra)'}: <strong>{status.etapa}</strong>.
            {' '}Alerta desde {status.umbral_alerta_c} °C, daño desde {status.umbral_dano_c} °C.
          </p>
          <ul className="grid gap-1.5 sm:grid-cols-3" aria-label="Helada en los próximos días">
            {frost.map((event) => (
              <li key={event.fecha} className="rounded-control border border-border bg-app px-2 py-1.5">
                <p className="flex items-center justify-between gap-1 font-semibold">
                  <span><Snowflake aria-hidden="true" className="mr-1 inline h-3 w-3 text-primary" />{formatDay(event.fecha)}</span>
                  <StatusBadge status={riskTone(event.nivel)}>{riskShortLabel(event.nivel)}</StatusBadge>
                </p>
                <p className="mt-0.5 text-secondary">Mínima probable {event.tmin_p50_c} °C · {event.prob_alerta_pct} % bajo {status.umbral_alerta_c} °C</p>
              </li>
            ))}
          </ul>
          {dry && <p className="rounded-control border border-alert/30 bg-alert-soft px-2 py-1.5">Semana con poca lluvia ({dry.lluvia_semana_mm_p50} mm probables) justo después de sembrar.</p>}
          {worstEvent && worstEvent.acciones.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-5 text-secondary">{worstEvent.acciones.map((action) => <li key={action}>{action}</li>)}</ul>
          )}
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-border pt-3 text-xs">
        {editing ? (
          <>
            <label className="flex items-center gap-2 font-semibold text-secondary">Fecha de siembra
              <input type="date" value={sowing} onChange={(e) => setSowing(e.target.value)} className="rounded-control border border-border bg-app px-2 py-1 text-content" />
            </label>
            <button type="button" onClick={save} className="font-semibold text-primary hover:underline">Guardar</button>
            <button type="button" onClick={() => setEditing(false)} className="text-secondary hover:underline">Cancelar</button>
          </>
        ) : (
          <button type="button" onClick={() => setEditing(true)} className="font-semibold text-primary hover:underline">Cambiar fecha de siembra</button>
        )}
        <button type="button" onClick={() => setMoving((value) => !value)} className="font-semibold text-secondary hover:underline">{moving ? 'Cerrar mapa' : 'Cambiar ubicación'}</button>
        <button type="button" onClick={toggleActive} className="font-semibold text-secondary hover:underline">{parcel.activa ? 'Pausar alertas' : 'Reanudar alertas'}</button>
        <Link to={parcel.ubigeo ? `/pronostico?id=${parcel.ubigeo}` : '/pronostico'} className="font-semibold text-secondary hover:underline">Pronóstico del distrito</Link>
        {confirmDelete ? (
          <span className="flex items-center gap-2">
            ¿Eliminar esta parcela?
            <button type="button" onClick={() => onDelete(parcel.id)} className="font-semibold text-danger hover:underline">Sí, eliminar</button>
            <button type="button" onClick={() => setConfirmDelete(false)} className="text-secondary hover:underline">No</button>
          </span>
        ) : (
          <button type="button" onClick={() => setConfirmDelete(true)} className="ml-auto inline-flex items-center gap-1 text-danger hover:underline"><Trash2 aria-hidden="true" className="h-3.5 w-3.5" />Eliminar</button>
        )}
      </div>
      {moving && <LocationEditor parcel={parcel} onCancel={() => setMoving(false)} onSaved={(updated) => { onChange(updated); setMoving(false) }} />}
      <p className="mt-2 text-xs text-muted">
        {parcel.lat.toFixed(5)}, {parcel.lon.toFixed(5)} · {parcel.origen_ubicacion === 'contorno' ? `contorno de ${parcel.contorno ? parcel.contorno.length - 1 : 0} esquinas` : parcel.origen_ubicacion === 'gps' ? (parcel.precision_m ? `GPS ±${Math.round(parcel.precision_m)} m` : 'GPS') : parcel.origen_ubicacion === 'mapa' ? 'marcada en el mapa' : 'coordenadas escritas'} · altitud: {parcel.origen_altitud}
      </p>
    </article>
  )
}

const HAZARD_LABEL = { helada: 'Helada', sequia_siembra: 'Pocas lluvias tras la siembra' } as const
const STATE_LABEL = { enviado: 'Enviado', simulado: 'Registrado (correo en modo de prueba)', fallido: 'No se pudo enviar' } as const
const sentFormat = new Intl.DateTimeFormat('es-PE', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'America/Lima' })
const eventFormat = new Intl.DateTimeFormat('es-PE', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' })

/** Avisos ya enviados al productor: qué, para qué parcela y cuándo (transparencia del servicio). */
function SentAlerts() {
  const [items, setItems] = useState<SentAlert[] | null>(null)
  useEffect(() => { accountsApi.sentAlerts().then(setItems).catch(() => setItems([])) }, [])
  return (
    <Panel title="Avisos enviados" subtitle="Últimos avisos de helada y de falta de lluvia para tus parcelas">
      {items === null && <p className="flex items-center gap-2 text-sm text-secondary"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />Cargando…</p>}
      {items && items.length === 0 && <p className="text-sm text-secondary">Aún no hubo avisos: tus parcelas no tuvieron riesgo desde que las registraste. Revisamos el pronóstico a las 7:45 y a las 17:00.</p>}
      {items && items.length > 0 && (
        <ul className="divide-y divide-border">
          {items.map((item) => (
            <li key={`${item.enviado_en}-${item.parcela}-${item.peligro}-${item.canal}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
              <span className="min-w-0">
                <span className="font-medium text-content">{HAZARD_LABEL[item.peligro]} · {item.parcela ?? 'Parcela eliminada'}</span>
                <span className="block text-xs text-secondary">Para el {eventFormat.format(new Date(`${item.fecha_evento}T12:00:00Z`))} · {item.canal === 'email' ? 'correo' : 'SMS'} del {sentFormat.format(new Date(item.enviado_en))}</span>
              </span>
              <span className="flex items-center gap-2">
                <StatusBadge status={riskTone(item.nivel)}>{riskShortLabel(item.nivel)}</StatusBadge>
                <span className={`text-xs ${item.estado === 'fallido' ? 'text-danger' : 'text-muted'}`}>{STATE_LABEL[item.estado]}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

function Preferences() {
  const { user, setUser, logout } = useAuth()
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [phone, setPhone] = useState(user?.telefono?.replace('+51', '') ?? '')
  const [confirmText, setConfirmText] = useState('')
  if (!user) return null

  const save = async (body: Parameters<typeof accountsApi.updateMe>[0], done = 'Preferencias guardadas.') => {
    setError(null)
    try {
      setUser(await accountsApi.updateMe(body))
      setMessage(done)
    } catch (cause) {
      setError(apiErrorMessage(cause))
    }
  }

  const download = async () => {
    const data = await accountsApi.exportData()
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'mis-datos-agroalerta.json'
    link.click()
    URL.revokeObjectURL(url)
  }

  const remove = async () => {
    await accountsApi.deleteAccount()
    logout()
  }

  return (
    <Panel title="Mi cuenta y alertas" subtitle={`${user.nombre} · ${user.email}`}>
      <div className="grid gap-4 md:grid-cols-2">
        <fieldset className="space-y-2 text-sm text-content">
          <legend className="text-xs font-semibold text-secondary">Cómo te avisamos</legend>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={user.acepta_alertas} onChange={(e) => save({ acepta_alertas: e.target.checked }, e.target.checked ? 'Alertas activadas.' : 'Alertas desactivadas.')} />
            Recibir alertas de mis parcelas
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={user.notificar_email} disabled={!user.acepta_alertas} onChange={(e) => save({ notificar_email: e.target.checked })} />
            Por correo
          </label>
          {user.sms_disponible && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={user.notificar_sms} disabled={!user.acepta_alertas} onChange={(e) => save({ notificar_sms: e.target.checked })} />
              Por SMS (niveles alto y crítico)
            </label>
          )}
          <label className={`${labelClass} max-w-xs`}>
            Avisarme
            <select value={user.nivel_minimo} onChange={(e) => save({ nivel_minimo: e.target.value as AlertLevel })} className={inputClass}>
              {LEVEL_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          {user.sms_disponible && <div className="flex items-end gap-2">
            <label className={`${labelClass} max-w-[12rem]`}>
              Celular
              <input type="tel" inputMode="tel" placeholder="987654321" value={phone} onChange={(e) => setPhone(e.target.value)} className={inputClass} />
            </label>
            <button type="button" onClick={() => save({ telefono: phone || null })} className="rounded-control border border-border px-3 py-2 text-xs font-semibold text-content">Guardar</button>
          </div>}
          <p className="text-xs text-muted">Revisamos tus parcelas a las 7:45 y a las 17:00 y te avisamos una sola vez por cada evento.</p>
        </fieldset>
        <div className="space-y-3 text-sm">
          <p className="text-xs font-semibold text-secondary">Mis datos</p>
          <button type="button" onClick={download} className="inline-flex items-center gap-2 rounded-control border border-border px-3 py-2 text-xs font-semibold text-content"><Download aria-hidden="true" className="h-4 w-4" />Descargar mis datos</button>
          <button type="button" onClick={logout} className="ml-2 inline-flex items-center gap-2 rounded-control border border-border px-3 py-2 text-xs font-semibold text-content"><LogOut aria-hidden="true" className="h-4 w-4" />Cerrar sesión</button>
          <div className="rounded-control border border-danger/30 p-3">
            <p className="text-xs text-content">Eliminar la cuenta borra tus datos, parcelas e historial de alertas. No se puede deshacer.</p>
            <label className="mt-2 flex flex-col gap-1 text-xs text-secondary">
              Escribe ELIMINAR para confirmar
              <input value={confirmText} onChange={(e) => setConfirmText(e.target.value)} className="rounded-control border border-border bg-app px-2 py-1 text-content" />
            </label>
            <button type="button" disabled={confirmText !== 'ELIMINAR'} onClick={remove} className="mt-2 rounded-control bg-danger px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40">Eliminar mi cuenta</button>
          </div>
          <Link to="/privacidad" className="block text-xs font-semibold text-primary hover:underline">Política de privacidad</Link>
        </div>
      </div>
      {message && <p role="status" className="mt-3 text-xs text-success">{message}</p>}
      {error && <p role="alert" className="mt-3 text-xs text-danger">{error}</p>}
    </Panel>
  )
}

export default function MyParcels() {
  const { user, loading } = useAuth()
  const [parcels, setParcels] = useState<Parcel[] | null>(null)
  const [maxParcels, setMaxParcels] = useState(20)
  const [status, setStatus] = useState<AccountsStatus | null>(null)
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    accountsApi.parcels()
      .then((result) => { setParcels(result.parcelas); setMaxParcels(result.maximo) })
      .catch((cause) => setError(apiErrorMessage(cause)))
  }, [])

  useEffect(() => {
    if (!user) return
    load()
    accountsApi.status().then(setStatus).catch(() => setStatus(null))
  }, [user, load])

  if (loading) return <p className="flex items-center gap-2 text-sm text-secondary"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />Cargando tu cuenta…</p>
  if (!user) {
    return (
      <div className="mx-auto max-w-xl space-y-5">
        <PageHeader title="Mis parcelas" icon={MapPin} description="Registra dónde están tus cultivos y recibe alertas de helada y de falta de lluvia para cada uno." />
        <Panel title="Ingresa para ver tus parcelas">
          <p className="text-sm text-secondary">Necesitas una cuenta gratuita. Solo pedimos tu nombre, tu correo y la ubicación de tus chacras.</p>
          <Link to="/cuenta" className="mt-3 inline-block rounded-control bg-primary px-4 py-2 text-sm font-semibold text-on-primary">Ingresar o crear cuenta</Link>
        </Panel>
      </div>
    )
  }

  const replace = (updated: Parcel) => setParcels((prev) => prev?.map((p) => (p.id === updated.id ? updated : p)) ?? null)
  const removeParcel = async (id: string) => {
    try {
      await accountsApi.deleteParcel(id)
      setParcels((prev) => prev?.filter((p) => p.id !== id) ?? null)
    } catch (cause) {
      setError(apiErrorMessage(cause))
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Mis parcelas"
        icon={MapPin}
        description="El riesgo de cada parcela se calcula en su punto exacto, a su altitud y con el umbral de helada de su cultivo y etapa."
        source="5 modelos (ECMWF, NOAA, ECCC, UKMO) corregidos con SENAMHI · umbrales de daño por cultivo · altitud Copernicus"
      />

      {!user.acepta_alertas && (
        <p role="status" className="flex items-center gap-2 rounded-control border border-alert/30 bg-alert-soft px-3 py-2 text-sm text-content">
          <Bell aria-hidden="true" className="h-4 w-4" />Tienes las alertas desactivadas. Actívalas en “Mi cuenta y alertas”.
        </p>
      )}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}

      <Panel
        title={`Parcelas (${parcels?.length ?? 0} de ${maxParcels})`}
        action={!adding && (parcels?.length ?? 0) < maxParcels ? (
          <button type="button" onClick={() => setAdding(true)} className="inline-flex items-center gap-1 rounded-control bg-primary px-3 py-1.5 text-xs font-semibold text-on-primary"><Plus aria-hidden="true" className="h-4 w-4" />Agregar parcela</button>
        ) : undefined}
      >
        {adding && status && (
          <div className="mb-4 rounded-control border border-border bg-app p-4">
            <ParcelForm crops={status.cultivos} onCancel={() => setAdding(false)} onCreated={(parcel) => { setParcels((prev) => [...(prev ?? []), parcel]); setAdding(false) }} />
          </div>
        )}
        {parcels && parcels.length > 0 && !adding && <ParcelsOverview parcels={parcels} />}
        {parcels === null && <p className="flex items-center gap-2 text-sm text-secondary"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />Cargando parcelas…</p>}
        {parcels?.length === 0 && !adding && (
          <div className="flex flex-col items-start gap-2 text-sm text-secondary">
            <Wheat aria-hidden="true" className="h-6 w-6 text-primary" />
            Todavía no registras parcelas. Agrega la primera estando en la chacra para usar el GPS, o márcala en el mapa.
          </div>
        )}
        <div className="grid gap-3 xl:grid-cols-2">
          {parcels?.map((parcel) => <ParcelCard key={parcel.id} parcel={parcel} onChange={replace} onDelete={removeParcel} />)}
        </div>
      </Panel>

      <SentAlerts />
      <Preferences />
    </div>
  )
}
