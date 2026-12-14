import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Loader2, MapPin } from 'lucide-react'
import { Panel, StatusBadge } from './ui'
import { useAuth } from '../lib/auth'
import { riskShortLabel, riskTone } from '../lib/riskScale'
import { accountsApi, type Parcel, type ParcelStatus } from '../services/accountsApi'

const dayFormat = new Intl.DateTimeFormat('es-PE', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })

/** Riesgo de los próximos días en cada parcela del productor (o invitación a registrarlas). */
export function ParcelAlertsPanel({ className = '' }: { className?: string }) {
  const { user, loading: authLoading } = useAuth()
  const [parcels, setParcels] = useState<Parcel[] | null>(null)
  const [statuses, setStatuses] = useState<Record<string, ParcelStatus | 'error'>>({})

  useEffect(() => {
    if (!user) return
    let active = true
    accountsApi.parcels()
      .then(async (data) => {
        if (!active) return
        const activeParcels = data.parcelas.filter((parcel) => parcel.activa)
        setParcels(activeParcels)
        for (const parcel of activeParcels) {
          accountsApi.parcelStatus(parcel.id)
            .then((status) => { if (active) setStatuses((prev) => ({ ...prev, [parcel.id]: status })) })
            .catch(() => { if (active) setStatuses((prev) => ({ ...prev, [parcel.id]: 'error' })) })
        }
      })
      .catch(() => { if (active) setParcels([]) })
    return () => { active = false }
  }, [user])

  if (authLoading) return null
  if (!user) {
    return (
      <Panel title="Alertas de tus parcelas" className={className}>
        <p className="text-sm text-secondary">
          Registra la ubicación de tus chacras y recibe por correo la alerta de helada calculada para cada cultivo, en su punto y altitud.
        </p>
        <Link to="/cuenta" className="mt-3 inline-block rounded-control bg-primary px-3 py-1.5 text-xs font-semibold text-on-primary">Ingresar o crear cuenta</Link>
      </Panel>
    )
  }

  return (
    <Panel title="Alertas de tus parcelas" subtitle="Próximos 3 días, con el umbral de cada cultivo" className={className}>
      {parcels === null && <p className="flex items-center gap-2 text-sm text-secondary"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />Cargando parcelas…</p>}
      {parcels?.length === 0 && (
        <p className="text-sm text-secondary">
          Aún no registras parcelas. <Link to="/mis-parcelas" className="font-semibold text-primary hover:underline">Agregar una parcela</Link>
        </p>
      )}
      <ul className="space-y-2">
        {parcels?.map((parcel) => {
          const status = statuses[parcel.id]
          const worst = status && status !== 'error'
            ? status.eventos.filter((event) => event.nivel === status.nivel)[0]
            : null
          return (
            <li key={parcel.id} className="rounded-control border border-border bg-app p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-content"><MapPin aria-hidden="true" className="mr-1 inline h-3.5 w-3.5 text-primary" />{parcel.nombre}</p>
                  <p className="text-xs text-secondary">{parcel.cultivo_nombre} · {parcel.distrito}</p>
                </div>
                {status === undefined && <Loader2 aria-label="Calculando" className="h-4 w-4 animate-spin text-secondary" />}
                {status && status !== 'error' && <StatusBadge status={riskTone(status.nivel)}>{riskShortLabel(status.nivel)}</StatusBadge>}
              </div>
              {status === 'error' && <p className="mt-1 text-xs text-danger">No se pudo calcular el pronóstico.</p>}
              {status && status !== 'error' && worst && worst.nivel !== 'BAJO' && (
                <p className="mt-1 text-xs text-content">
                  {worst.peligro === 'helada'
                    ? `Helada el ${dayFormat.format(new Date(`${worst.fecha}T12:00:00Z`))}: ${worst.prob_alerta_pct} % de bajar de ${status.umbral_alerta_c} °C.`
                    : `Poca lluvia tras la siembra: ${worst.lluvia_semana_mm_p50} mm probables en la semana.`}
                </p>
              )}
              {status && status !== 'error' && status.nivel === 'BAJO' && (
                <p className="mt-1 text-xs text-secondary">Sin riesgo de helada para {parcel.cultivo_nombre.toLowerCase()} en {status.etapa.toLowerCase()}.</p>
              )}
            </li>
          )
        })}
      </ul>
      {parcels && parcels.length > 0 && <Link to="/mis-parcelas" className="mt-3 inline-block text-xs font-semibold text-primary hover:underline">Ver detalle y acciones</Link>}
    </Panel>
  )
}
