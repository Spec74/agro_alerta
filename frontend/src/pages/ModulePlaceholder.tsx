import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  AlertTriangle,
  ClipboardList,
  Database,
  Download,
  FileText,
  Layers,
  Loader2,
  MapPinned,
  Printer,
  RefreshCw,
  Sprout,
  ThermometerSnowflake,
  Wheat,
} from 'lucide-react'
import { isAxiosError } from 'axios'
import { EmptyState, PageHeader, Panel, StatusBadge } from '../components/ui'
import { SenamhiCsvImport } from '../components/SenamhiCsvImport'
import { useStations } from '../lib/useStations'
import {
  formatObservationSource,
  intelligenceApi,
  type DatasetSummary,
  type DraPeriod,
  type ClimatologyResponse,
  type ForecastLocation,
  type EnsoStatus,
} from '../services/intelligenceApi'

const moduleInfo = {
  'Gestión de datasets': {
    section: 'Datos y métodos',
    heading: 'Fuentes de datos',
    description: 'Procedencia, cobertura, calidad y descarga de las series disponibles.',
    icon: Database,
    tone: 'datasets',
  },
  'Gestión agrícola': {
    section: 'Datos y métodos',
    heading: 'Cultivos y pérdidas',
    description: 'Umbrales de helada por cultivo, pérdidas registradas por la DRA y calendario de la campaña por distrito.',
    icon: Wheat,
    tone: 'agriculture',
  },
  Reportes: {
    section: 'Datos y métodos',
    heading: 'Boletín e informes',
    description: 'Boletín imprimible, series diarias en CSV y avisos en formato OASIS CAP 1.2.',
    icon: FileText,
    tone: 'reports',
  },
} as const

const cropCatalog: Record<string, { name: string; family: string }> = {
  PAPA: { name: 'Papa', family: 'Tubérculo andino' },
  'MAIZ AMILACEO': { name: 'Maíz amiláceo', family: 'Cereal de grano' },
  QUINUA: { name: 'Quinua', family: 'Grano andino' },
  CEBADA: { name: 'Cebada', family: 'Cereal de altura' },
  TRIGO: { name: 'Trigo', family: 'Cereal de altura' },
  HABA: { name: 'Haba', family: 'Leguminosa' },
}

function normalizeSelection(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase()
}

function CropIllustration({ crop }: { crop: string }) {
  return (
    <svg viewBox="0 0 96 96" aria-hidden="true" className="h-20 w-20">
      <circle cx="48" cy="48" r="44" fill="var(--crop-soft)" />
      <path d="M22 75c14-7 38-7 52 0" fill="none" stroke="var(--crop-accent)" strokeOpacity=".22" strokeWidth="2" strokeLinecap="round" />
      {crop === 'PAPA' && (
        <>
          <path d="M48 64c1-11-3-18-10-25m11 26c2-13 8-20 17-26" fill="none" stroke="#438b49" strokeWidth="3" strokeLinecap="round" />
          <path d="M39 42c-10-1-14-7-13-14 9 0 15 4 16 12m13 1c2-10 9-15 17-14-1 9-6 15-16 17" fill="#68ad59" />
          <ellipse cx="39" cy="70" rx="11" ry="7" fill="#bd8a50" transform="rotate(-16 39 70)" />
          <ellipse cx="57" cy="70" rx="12" ry="7.5" fill="#d0a367" transform="rotate(12 57 70)" />
          <circle cx="36" cy="69" r="1" fill="#8f623b" />
          <circle cx="58" cy="68" r="1" fill="#8f623b" />
        </>
      )}
      {crop === 'MAIZ AMILACEO' && (
        <>
          <path d="M49 73c2-16 2-31 1-49" fill="none" stroke="#468b4c" strokeWidth="3" strokeLinecap="round" />
          <path d="M49 54c-12-12-19-13-26-12 5 8 13 14 26 17m2-18c9-12 17-14 24-13-4 9-11 15-24 19" fill="#64aa5a" />
          <ellipse cx="59" cy="49" rx="8" ry="17" fill="#e7bd3d" transform="rotate(-8 59 49)" />
          <path d="M55 34v29m5-30v30m5-28v25" stroke="#f7dc78" strokeWidth="1.5" />
          <path d="M52 65c2-7 5-11 9-14m-8 15c5-4 9-6 13-7" fill="none" stroke="#4f9950" strokeWidth="2.5" strokeLinecap="round" />
        </>
      )}
      {crop === 'QUINUA' && (
        <>
          <path d="M48 74c2-18 2-34 2-53m0 22-12-12m12 22-14-10m14 1 12-14m-12 29 14-13" fill="none" stroke="#668e4d" strokeWidth="2.5" strokeLinecap="round" />
          {[[37,29],[43,34],[49,27],[56,30],[63,25],[37,42],[44,46],[57,41],[64,37],[42,53],[60,51],[51,21]].map(([cx, cy], index) => (
            <circle key={index} cx={cx} cy={cy} r="3.3" fill={index % 2 ? '#c97950' : '#d8a34d'} />
          ))}
        </>
      )}
      {(crop === 'CEBADA' || crop === 'TRIGO') && (
        <>
          <path d="M47 75c2-18 2-36 2-57m0 32-13-12m13 21-14-12m14 2 13-13m-13 31 14-14" fill="none" stroke="#8b8b3f" strokeWidth="2.5" strokeLinecap="round" />
          {[[35,35],[41,41],[35,49],[42,56],[61,34],[56,42],[63,49],[56,57],[49,23],[49,32]].map(([cx, cy], index) => (
            <ellipse key={index} cx={cx} cy={cy} rx="3.4" ry="5.3" fill={crop === 'TRIGO' ? '#e5b343' : '#cbb457'} transform={`rotate(${index % 2 ? 35 : -35} ${cx} ${cy})`} />
          ))}
          <path d="M49 22 42 13m8 13 7-14m-9 24-8-10m10 11 9-11" stroke="#a99a4b" strokeWidth="1.5" strokeLinecap="round" />
        </>
      )}
      {crop === 'HABA' && (
        <>
          <path d="M29 57c5-16 16-23 32-19 10 2 14 9 10 17-6 13-19 18-33 14-9-2-12-6-9-12Z" fill="#64a95a" />
          <path d="M33 59c13-9 25-11 36-8" fill="none" stroke="#367d45" strokeWidth="2" strokeLinecap="round" />
          <ellipse cx="42" cy="58" rx="4" ry="5" fill="#c6df8a" transform="rotate(25 42 58)" />
          <ellipse cx="52" cy="54" rx="4" ry="5" fill="#c6df8a" transform="rotate(25 52 54)" />
          <ellipse cx="61" cy="52" rx="4" ry="5" fill="#c6df8a" transform="rotate(25 61 52)" />
          <path d="M32 54c-2-9 2-15 9-17" fill="none" stroke="#4b9651" strokeWidth="2.5" strokeLinecap="round" />
        </>
      )}
    </svg>
  )
}

function CropIconBadge({ crop }: { crop: string }) {
  const cropKey = normalizeSelection(crop)
  const classCrop = cropKey.toLocaleLowerCase('es-PE').replace(/\s+/g, '-')

  return (
    <span className={`crop-icon-badge crop-icon-badge-${classCrop}`} aria-hidden="true">
      <CropIllustration crop={cropKey} />
    </span>
  )
}

function DatasetsWorkspace() {
  const [datasets, setDatasets] = useState<DatasetSummary[]>([])
  const [syncInfo, setSyncInfo] = useState<{
    hora_programada: string
    proxima_ejecucion: string
  } | null>(null)
  const [syncMsg, setSyncMsg] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [syncError, setSyncError] = useState(false)
  // Clave de operador: solo en memoria durante la sesión; nunca se guarda.
  const [operatorKey, setOperatorKey] = useState('')

  const cargarTodo = async () => {
    setLoading(true)
    setLoadError(false)
    try {
      // Cada consulta se muestra aunque la otra falle (p. ej. estado de sincronización sin BD).
      const [ds, st] = await Promise.allSettled([intelligenceApi.getDatasets(), intelligenceApi.getSyncStatus()])
      if (ds.status === 'fulfilled') setDatasets(ds.value)
      else {
        console.error('No se pudo cargar el catálogo de datasets.', ds.reason)
        setLoadError(true)
      }
      if (st.status === 'fulfilled') setSyncInfo(st.value)
      else console.error('No se pudo consultar el estado de sincronización.', st.reason)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    cargarTodo()
  }, [])

  const handleSyncNow = async () => {
    if (!operatorKey.trim()) {
      setSyncError(true)
      setSyncMsg('Escribe la clave de operador (panel de importación) para sincronizar.')
      return
    }
    setSyncing(true)
    setSyncMsg(null)
    setSyncError(false)
    try {
      const res = await intelligenceApi.triggerSync(operatorKey)
      setSyncMsg(
        `Sincronización completada hasta ${res.fecha_cierre_sinoptico}: ${res.registros_procesados} registros validados (${(res.fuentes_utilizadas || []).join(', ') || 'al día'}).`,
      )
      await cargarTodo()
    } catch (cause) {
      console.error('Falló la sincronización de datasets.', cause)
      setSyncError(true)
      setSyncMsg(
        isAxiosError(cause) && cause.response?.status === 401
          ? 'Clave de operador incorrecta.'
          : 'No se pudo completar la sincronización en este momento.',
      )
    } finally {
      setSyncing(false)
    }
  }

  const totalValidos = datasets.reduce((acc, d) => acc + d.dias_validos_omm, 0)
  const totalCalendario = datasets.reduce((acc, d) => acc + d.total_dias_calendario, 0)

  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="dataset-stat-card dataset-stat-card-0 rounded-panel border border-border bg-surface p-4 shadow-panel">
          <div className="flex items-start justify-between gap-3">
            <p className="text-xs font-bold text-secondary">Registros diarios validados</p>
            <span className="dataset-stat-icon"><Database aria-hidden="true" className="h-5 w-5" /></span>
          </div>
          <p className="mt-1 text-2xl font-bold tabular-nums text-content">
            {totalValidos.toLocaleString('es-PE')}
          </p>
          <p className="mt-1 text-xs text-muted">De {totalCalendario.toLocaleString('es-PE')} días calendario</p>
        </div>
        <div className="dataset-stat-card dataset-stat-card-1 rounded-panel border border-border bg-surface p-4 shadow-panel">
          <div className="flex items-start justify-between gap-3">
            <p className="text-xs font-bold text-secondary">Ingesta automática diaria</p>
            <span className="dataset-stat-icon"><RefreshCw aria-hidden="true" className="h-5 w-5" /></span>
          </div>
          <p className="mt-1 text-lg font-bold text-primary">
            {syncInfo?.hora_programada ?? '—'}
          </p>
          <p className="mt-1 text-xs text-muted">
            Próxima ejecución: {syncInfo?.proxima_ejecucion ?? '—'}
          </p>
        </div>
        <div className="dataset-stat-card dataset-stat-card-2 rounded-panel border border-border bg-surface p-4 shadow-panel">
          <div className="flex items-start justify-between gap-3">
            <p className="text-xs font-bold text-secondary">Fuentes de datos</p>
            <span className="dataset-stat-icon"><Layers aria-hidden="true" className="h-5 w-5" /></span>
          </div>
          <p className="mt-1 text-lg font-bold text-content">
            {Array.from(new Set(datasets.flatMap((dataset) => Object.keys(dataset.fuentes_por_estacion ?? {}))))
              .map(formatObservationSource)
              .join(' · ') || 'Fuente por verificar'}
          </p>
          <p className="mt-1 text-xs text-muted">Procedencia por estación en la tabla. Open-Meteo calibrado solo cubre días sin dato oficial.</p>
        </div>
      </div>

      {syncMsg && (
        <div role={syncError ? 'alert' : 'status'} className={`rounded-control border px-4 py-3 text-xs font-medium text-content ${syncError ? 'border-danger/30 bg-danger-soft' : 'border-primary/30 bg-primary-soft'}`}>
          {syncMsg}
        </div>
      )}

      <Panel
        title="Importar datos oficiales de SENAMHI"
        subtitle="El portal de SENAMHI exige verificación humana: descarga el CSV y súbelo aquí"
      >
        <SenamhiCsvImport operatorKey={operatorKey} onOperatorKeyChange={setOperatorKey} onImported={() => void cargarTodo()} />
      </Panel>

      <Panel
        title="Catálogo de datasets validados"
        subtitle="Series diarias validadas con el control OMM-488; descargables en CSV"
        action={
          <button
            type="button"
            onClick={handleSyncNow}
            disabled={syncing}
            className="inline-flex items-center gap-2 rounded-control bg-primary px-3.5 py-2 text-xs font-semibold text-on-primary transition hover:opacity-90 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {syncing ? 'Sincronizando…' : 'Sincronizar ahora'}
          </button>
        }
      >
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead className="border-b border-border bg-app text-xs uppercase tracking-wide text-secondary">
              <tr>
                {['Dataset / Estación', 'Fuente', 'Cobertura Temporal', 'Días Válidos OMM', 'Calidad', 'Descarga'].map(
                  (heading) => (
                    <th scope="col" key={heading} className="px-3 py-3 font-semibold">
                      {heading}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-3 py-10 text-center text-secondary">
                    <Loader2 className="mr-2 inline h-5 w-5 animate-spin text-primary" />
                    Cargando auditoría de datasets...
                  </td>
                </tr>
              ) : loadError ? (
                <tr>
                  <td colSpan={6} className="px-3 py-10 text-center">
                    <p className="mb-3 text-sm text-danger">No se pudo cargar el catálogo.</p>
                    <button type="button" onClick={() => void cargarTodo()} className="min-h-9 rounded-control bg-primary px-3 text-xs font-semibold text-on-primary">Reintentar</button>
                  </td>
                </tr>
              ) : datasets.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-12">
                    <EmptyState
                      icon={Database}
                      title="Catálogo vacío"
                      description="No se encontraron registros de auditoría en el servidor."
                      className="min-h-40"
                    />
                  </td>
                </tr>
              ) : (
                datasets.map((ds) => (
                  <tr key={ds.estacion_id} className="hover:bg-app/60">
                    <td className="px-3 py-3.5">
                      <p className="font-semibold text-content">
                        {ds.nombre} ({ds.estacion_id})
                      </p>
                      <p className="text-xs text-muted">{ds.altitud_msnm} m s. n. m.</p>
                    </td>
                    <td className="px-3 py-3.5 text-secondary">
                      <div className="space-y-1">
                        {Object.entries(ds.fuentes_por_estacion ?? {}).length > 0
                          ? Object.entries(ds.fuentes_por_estacion).map(([source, count]) => (
                            <p key={source} className="whitespace-nowrap text-xs">
                              {formatObservationSource(source)} · {count.toLocaleString('es-PE')}
                            </p>
                          ))
                          : <p className="text-xs">{formatObservationSource(ds.fuente)}</p>}
                      </div>
                    </td>
                    <td className="px-3 py-3.5 tabular-nums text-secondary">
                      {ds.fecha_inicio} &rarr; {ds.fecha_fin}
                    </td>
                    <td className="px-3 py-3.5 tabular-nums text-content">
                      {ds.dias_validos_omm.toLocaleString('es-PE')} / {ds.total_dias_calendario.toLocaleString('es-PE')} d
                    </td>
                    <td className="px-3 py-3.5">
                      <StatusBadge status="neutral">
                        {ds.completitud_pct}% OMM
                      </StatusBadge>
                    </td>
                    <td className="px-3 py-3.5">
                      <a
                        href={intelligenceApi.getUrlExportarCsv(ds.estacion_id)}
                        download
                        className="inline-flex items-center gap-1.5 rounded-control border border-border bg-surface px-2.5 py-1.5 text-xs font-semibold text-primary transition hover:bg-app"
                      >
                        <Download className="h-3.5 w-3.5" />
                        CSV
                      </a>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  )
}

/* ============================================================================
 * 6. GESTIÓN AGRÍCOLA (Cultivos, Calendario Regional y Estadísticas DRA)
 * ========================================================================== */
function AgricultureWorkspace() {
  const [data, setData] = useState<{
    cultivos_priorizados: Record<
      string,
      {
        umbral_helada_c: number
        umbral_dano_c?: number
        etapas_criticas: string[]
        acciones: Record<string, string>
        fenologia_gdd?: boolean
        fuente_umbral?: string
        etapa_mas_sensible?: { etapa: string }
        etapas?: Array<{
          etapa: string
          gdd_min: number
          gdd_max: number | null
          umbral_alerta_c: number
          umbral_dano_c: number
        }>
      }
    >
    estadisticas_provinciales_dra: Array<{
      provincia_norm: string
      distritos: number
      sup_sembrada_total_ha: number
      sup_perdida_total_ha: number
      pct_perdida_media: number
    }>
    periodo_dra?: DraPeriod
  } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [sortDescending, setSortDescending] = useState(true)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(false)
    intelligenceApi
      .getGestionAgricola()
      .then((res) => {
        if (active) setData(res)
      })
      .catch((cause) => {
        console.error('No se pudo cargar la gestión agrícola.', cause)
        if (active) setError(true)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [reload])

  if (loading || !data) {
    return (
      <Panel title={error ? 'No se pudo cargar la gestión agrícola' : 'Cargando gestión agrícola...'} subtitle={error ? 'Comprueba la conexión e inténtalo nuevamente.' : 'Consultando estadísticas de DRA Ayacucho'}>
        <div className="flex items-center justify-center py-10 text-secondary">
          {error
            ? <button type="button" onClick={() => setReload((value) => value + 1)} className="min-h-10 rounded-control bg-primary px-4 py-2 text-sm font-semibold text-on-primary">Reintentar</button>
            : <><Loader2 className="mr-2 h-5 w-5 animate-spin text-primary" />Cargando fichas de cultivo...</>}
        </div>
      </Panel>
    )
  }

  const provinciasOrdenadas = [...data.estadisticas_provinciales_dra].sort((a, b) =>
    sortDescending
      ? b.pct_perdida_media - a.pct_perdida_media
      : a.pct_perdida_media - b.pct_perdida_media,
  )
  const maxLoss = Math.max(1, ...provinciasOrdenadas.map((provincia) => provincia.pct_perdida_media))

  return (
    <div className="space-y-5">
      {data.periodo_dra?.disponible && (
        <div role="note" className="rounded-control border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-sm text-content">
          <strong>Última campaña DRA disponible: {data.periodo_dra.ultima_campana}</strong>
          {' '}({data.periodo_dra.distritos_ultima_campana} distritos). Las superficies son historial, no la campaña vigente.
          Para datos de la campaña actual se requiere la base de siembras por distrito de la DRA o MIDAGRI.
        </div>
      )}
      <div className="grid gap-5 xl:grid-cols-12">
        <Panel
          title="Cultivos priorizados en Ayacucho"
          subtitle="Umbrales críticos de helada y ventanas de sensibilidad fenológica"
          className="xl:col-span-6"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            {Object.entries(data.cultivos_priorizados).map(([nombre, info], index) => {
              const cropKey = normalizeSelection(nombre)
              const crop = cropCatalog[cropKey] ?? { name: nombre, family: 'Cultivo priorizado' }

              return (
                <article key={nombre} className={`crop-priority-card crop-priority-card-${index % 4} crop-selection-preview-${cropKey.toLocaleLowerCase('es-PE').replace(/\s+/g, '-')} rounded-control border border-border bg-app p-4 shadow-panel`}>
                  <div className="crop-priority-heading">
                    <CropIconBadge crop={cropKey} />
                    <div className="min-w-0">
                      <h3>{crop.name}</h3>
                      <p>{crop.family}</p>
                    </div>
                  </div>
                  <div className="crop-priority-threshold">
                    <ThermometerSnowflake aria-hidden="true" />
                    <span>
                      {info.fenologia_gdd
                        ? `Umbral de alerta · ${info.etapa_mas_sensible?.etapa ?? 'etapa más sensible'}`
                        : 'Umbral referencial (sin GDD)'}
                    </span>
                    <strong>{info.umbral_helada_c} °C</strong>
                  </div>
                  {info.etapas && info.etapas.length > 0 && (
                    <table className="crop-stage-table">
                      <caption className="sr-only">Umbrales de helada por etapa fenológica de {crop.name}</caption>
                      <thead>
                        <tr>
                          <th scope="col">Etapa (GDD)</th>
                          <th scope="col">Alerta</th>
                          <th scope="col">Daño</th>
                        </tr>
                      </thead>
                      <tbody>
                        {info.etapas.map((stage) => (
                          <tr key={stage.etapa} className={stage.etapa === info.etapa_mas_sensible?.etapa ? 'crop-stage-critical' : undefined}>
                            <th scope="row">
                              {stage.etapa}
                              <small>{stage.gdd_max === null ? `≥ ${stage.gdd_min}` : `${stage.gdd_min}–${stage.gdd_max}`}</small>
                            </th>
                            <td>{stage.umbral_alerta_c} °C</td>
                            <td>{stage.umbral_dano_c} °C</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  <p className="crop-priority-stages-label">Etapas críticas</p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {info.etapas_criticas.map((et) => (
                      <span key={et} className="crop-priority-stage">{et}</span>
                    ))}
                  </div>
                </article>
              )
            })}
          </div>
        </Panel>

        <Panel
          title="Balance provincial de campañas (DRA Ayacucho)"
          subtitle={
            data.periodo_dra?.disponible
              ? `Promedio por campaña ${data.periodo_dra.primera_campana}–${data.periodo_dra.ultima_campana} (${data.periodo_dra.campanas} campañas). Superficie total, sin desglose por cultivo.`
              : 'Sin registro de campañas DRA disponible'
          }
          className="xl:col-span-6"
        >
          <div className="agriculture-balance-table-wrap overflow-x-auto">
            <table className="agriculture-balance-table w-full text-left text-sm">
              <thead className="border-b border-border bg-app text-xs uppercase text-secondary">
                <tr>
                  <th scope="col" className="px-3 py-2.5 font-semibold">Provincia</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">Distritos</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">Sembrado prom. (ha)</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">Perdido prom. (ha)</th>
                  <th scope="col" className="px-3 py-2.5 text-right">
                    <button type="button" onClick={() => setSortDescending((value) => !value)} className="font-semibold hover:text-primary" aria-label="Ordenar por porcentaje de pérdida">
                      % Pérdida {sortDescending ? '↓' : '↑'}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {provinciasOrdenadas.map((prov) => (
                  <tr key={prov.provincia_norm} className="hover:bg-app/60">
                    <td className="px-3 py-2.5 font-semibold text-content">{prov.provincia_norm}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-secondary">
                      <span className="agriculture-table-value agriculture-table-value-district">{prov.distritos}</span>
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-secondary">
                      <span className="agriculture-table-value agriculture-table-value-planted">
                        <Sprout aria-hidden="true" />
                        {prov.sup_sembrada_total_ha.toLocaleString('es-PE')}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-danger">
                      <span className="agriculture-table-value agriculture-table-value-lost">
                        <AlertTriangle aria-hidden="true" />
                        {prov.sup_perdida_total_ha.toLocaleString('es-PE')}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums font-semibold text-content">
                      <div className="agriculture-loss-metric">
                        <span>{prov.pct_perdida_media}%</span>
                        <div
                          className="agriculture-loss-progress"
                          role="meter"
                          aria-label={`Pérdida relativa para ${prov.provincia_norm}`}
                          aria-valuemin={0}
                          aria-valuemax={maxLoss}
                          aria-valuenow={prov.pct_perdida_media}
                        >
                          <div style={{ width: `${Math.min(100, (prov.pct_perdida_media / maxLoss) * 100)}%` }} />
                        </div>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>

      <DistrictSeasonPanel />
    </div>
  )
}

const MONTHS_SHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic']
const SEASON_ORDER = [8, 9, 10, 11, 12, 1, 2, 3, 4, 5, 6, 7]

function formatMonthDayShort(value?: string | null) {
  if (!value) return '—'
  const [month, day] = value.split('-').map(Number)
  return `${day} ${MONTHS_SHORT[month - 1]}`
}

/** Calendario de la campaña calculado para el distrito elegido (CHIRPS 1991-2025 y heladas SENAMHI). */
function DistrictSeasonPanel() {
  const [locations, setLocations] = useState<ForecastLocation[]>([])
  const [locationId, setLocationId] = useState('050101')
  const [climate, setClimate] = useState<ClimatologyResponse | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    intelligenceApi.getForecastLocations()
      .then((items) => setLocations(items.filter((item) => item.tipo === 'DISTRITO').sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))))
      .catch((cause) => console.error('No se pudo cargar el catálogo de distritos.', cause))
  }, [])

  useEffect(() => {
    let active = true
    setError(false)
    intelligenceApi.getClimatology(locationId)
      .then((data) => { if (active) setClimate(data) })
      .catch(() => { if (active) { setClimate(null); setError(true) } })
    return () => { active = false }
  }, [locationId])

  const currentMonth = Number(new Intl.DateTimeFormat('en-US', { month: 'numeric', timeZone: 'America/Lima' }).format(new Date()))
  const byMonth = new Map((climate?.mensual ?? []).map((month) => [month.mes, month]))
  const maxRain = Math.max(1, ...(climate?.mensual ?? []).map((month) => month.lluvia_mm_p50))
  const reference = climate?.heladas.referencia
  const location = locations.find((item) => item.id === locationId)

  return (
    <Panel
      title="Calendario de la campaña por distrito"
      subtitle="Lluvia típica del distrito (CHIRPS 1991–2025) y noches con helada medidas por SENAMHI"
      action={
        <select aria-label="Distrito" value={locationId} onChange={(e) => setLocationId(e.target.value)} className="predictive-select max-w-[16rem]">
          {locations.length === 0 && <option value={locationId}>AYACUCHO</option>}
          {locations.map((item) => <option key={item.id} value={item.id}>{item.nombre} ({item.provincia})</option>)}
        </select>
      }
    >
      {error && <p role="alert" className="text-sm text-danger">No hay clima típico para este distrito.</p>}
      {!climate && !error && <p className="flex items-center gap-2 text-sm text-secondary"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />Cargando…</p>}
      {climate && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3 text-sm">
            <div className="rounded-control border border-border bg-app p-3">
              <p className="text-xs text-secondary">Inicio de lluvias</p>
              <p className="mt-1 text-lg font-bold text-content">{formatMonthDayShort(climate.inicio_lluvias.fecha_p50)}</p>
              <p className="text-xs text-muted">Normalmente entre {formatMonthDayShort(climate.inicio_lluvias.fecha_p20)} y {formatMonthDayShort(climate.inicio_lluvias.fecha_p80)}</p>
            </div>
            <div className="rounded-control border border-border bg-app p-3">
              <p className="text-xs text-secondary">Falso inicio</p>
              <p className="mt-1 text-lg font-bold text-content">{climate.inicio_lluvias.falso_inicio_pct ?? '—'} % de los años</p>
              <p className="text-xs text-muted">Llueve y luego vienen 10 días secos</p>
            </div>
            <div className="rounded-control border border-border bg-app p-3">
              <p className="text-xs text-secondary">Última helada de la temporada seca</p>
              <p className="mt-1 text-lg font-bold text-content">{formatMonthDayShort(climate.heladas.ultima_helada_jul_dic_p50)}</p>
              <p className="text-xs text-muted">{reference ? `Medida en ${reference.nombre} (${reference.altitud_m.toLocaleString('es-PE')} m)` : 'Estación de referencia'}</p>
            </div>
          </div>
          <ol className="grid grid-cols-6 gap-1.5 sm:grid-cols-12" aria-label="Meses de la campaña, de agosto a julio">
            {SEASON_ORDER.map((month) => {
              const data = byMonth.get(month)
              const frost = data?.prob_helada_dia_pct ?? 0
              return (
                <li key={month} aria-current={month === currentMonth ? 'date' : undefined}
                  className={`rounded-control border p-1.5 text-center text-[11px] ${month === currentMonth ? 'border-primary ring-2 ring-primary/40' : 'border-border'} bg-app`}>
                  <p className="font-semibold text-content">{MONTHS_SHORT[month - 1]}</p>
                  <div className="mx-auto mt-1 flex h-12 w-3 items-end rounded-sm bg-border/40" aria-hidden="true">
                    <div className="w-3 rounded-sm bg-primary" style={{ height: `${Math.round(((data?.lluvia_mm_p50 ?? 0) / maxRain) * 100)}%` }} />
                  </div>
                  <p className="mt-1 tabular-nums text-secondary">{Math.round(data?.lluvia_mm_p50 ?? 0)} mm</p>
                  <p className={`tabular-nums ${frost >= 10 ? 'font-semibold text-alert' : 'text-muted'}`}>{frost >= 1 ? `${Math.round(frost)} % hel.` : '—'}</p>
                </li>
              )
            })}
          </ol>
          <p className="text-xs text-secondary">
            Barras: lluvia típica del mes en {location?.nombre ?? 'el distrito'}. “% hel.”: noches con helada en la estación de referencia (resaltado desde 10 %).{' '}
            <Link to="/siembra" className="font-semibold text-primary hover:underline">Ver la mejor fecha de siembra por cultivo</Link>
          </p>
        </div>
      )}
    </Panel>
  )
}

/* ============================================================================
 * 7. REPORTES (Boletín Institucional + Impresión PDF + Exportación CSV OMM)
 * ========================================================================== */
function ReportsWorkspace() {
  const [estacionId, setEstacionId] = useState('000665')
  const [datasets, setDatasets] = useState<DatasetSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [reload, setReload] = useState(0)
  const [dashboard, setDashboard] = useState<{
    fecha_actualizacion: string
    kpis: {
      estaciones_monitoreadas: number
      distritos_cubiertos: number
      registros_observados_omm: number
      completitud_global_pct: number
      alertas_activas_count: number
      precision_modelo_24h_auc: number
    }
    ultimas_alertas: Array<{
      estacion_nombre: string
      provincia: string
      probabilidad_24h_pct: number
      tmin_pronosticada_24h_c: number
      nivel_riesgo: string
    }>
  } | null>(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(false)
    intelligenceApi.getDashboard()
      .then((res) => {
        if (active) setDashboard(res)
      })
      .catch((cause) => {
        console.error('No se pudo cargar el resumen del reporte.', cause)
        if (active) setError(true)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    intelligenceApi.getDatasets()
      .then((res) => {
        if (active) setDatasets(res)
      })
      .catch((cause) => console.error('No se pudo consultar la procedencia del reporte.', cause))
    return () => {
      active = false
    }
  }, [reload])

  const estaciones = useStations()
  const [enso, setEnso] = useState<EnsoStatus | null>(null)

  useEffect(() => {
    intelligenceApi.getSeasonalOutlook('050101').then((outlook) => setEnso(outlook.enso)).catch(() => setEnso(null))
  }, [])

  return (
    <div className="grid gap-5 xl:grid-cols-12">
      <Panel
        title="Boletín agroclimático"
        subtitle="Imprime el boletín o descarga la serie diaria validada de la estación elegida"
        className="xl:col-span-12"
        action={
          <div className="report-toolbar">
            <select
              aria-label="Seleccionar estación a exportar"
              value={estacionId}
              onChange={(e) => setEstacionId(e.target.value)}
              className="report-select"
            >
              {estaciones.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => window.print()}
              className="report-button"
            >
              <Printer className="h-4 w-4 text-primary" />
              Imprimir / PDF
            </button>
            <a href={intelligenceApi.getUrlExportarCapXml()} download className="report-button">
              <Download className="h-4 w-4" />
              Avisos CAP 1.2 (XML)
            </a>
            <a
              href={intelligenceApi.getUrlExportarCsv(estacionId)}
              download
              className="report-button report-button-primary"
            >
              <Download className="h-4 w-4" />
              Exportar CSV (OMM)
            </a>
          </div>
        }
      >
        <div className="report-sheet mx-auto max-w-2xl border border-border bg-surface p-6 sm:p-8">
          <div className="report-sheet-header border-b border-border pb-5">
            <span className="report-sheet-icon">
              <FileText className="h-5 w-5" />
            </span>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-primary">AgroAlerta · Ayacucho</p>
              <h3 className="mt-1 text-lg font-bold text-content">Boletín Técnico Agroclimático Regional</h3>
              <p className="mt-1 text-xs text-muted">
                Fuente meteorológica: {Array.from(new Set(datasets.flatMap((dataset) => Object.keys(dataset.fuentes_por_estacion ?? {}))))
                  .map(formatObservationSource)
                  .join(' · ') || 'No disponible'}
              </p>
              {dashboard && <p className="mt-1 text-xs text-muted">Fecha de los datos: {dashboard.fecha_actualizacion}</p>}
            </div>
          </div>

          {dashboard ? (
            <div className="report-content space-y-5 py-6 text-sm">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div className="report-metric report-metric-0 rounded-control bg-app p-3">
                  <p className="text-xs text-muted">Estaciones activas</p>
                  <p className="mt-1 text-lg font-bold text-content">{dashboard.kpis.estaciones_monitoreadas}</p>
                </div>
                <div className="report-metric report-metric-1 rounded-control bg-app p-3">
                  <p className="text-xs text-muted">Distritos cubiertos</p>
                  <p className="mt-1 text-lg font-bold text-content">{dashboard.kpis.distritos_cubiertos}</p>
                </div>
                <div className="report-metric report-metric-2 rounded-control bg-app p-3">
                  <p className="text-xs text-muted">Completitud OMM</p>
                  <p className="mt-1 text-lg font-bold text-primary">{dashboard.kpis.completitud_global_pct}%</p>
                </div>
              </div>

              {enso && (
                <p className="rounded-control bg-app p-3 text-xs text-content">
                  <strong>El Niño – La Niña:</strong> {enso.fase_nombre} (ONI {enso.anomalia_c > 0 ? '+' : ''}{enso.anomalia_c.toFixed(2)} °C, {enso.temporada} {enso.anio}).
                </p>
              )}
              <div>
                <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-secondary">
                  Helada en las próximas 24 horas por estación
                </h4>
                <div className="report-alert-list">
                  {dashboard.ultimas_alertas.map((al) => (
                    <div key={al.estacion_nombre} className="report-alert-row">
                      <span className="report-alert-station">
                        <MapPinned aria-hidden="true" />
                        {al.estacion_nombre} ({al.provincia})
                      </span>
                      <span className="report-alert-data">
                        <span>Tmin <strong>{al.tmin_pronosticada_24h_c} °C</strong></span>
                        <span>Helada <strong>{al.probabilidad_24h_pct}%</strong></span>
                        <span className={`report-risk-badge report-risk-badge-${al.nivel_riesgo.toLowerCase()}`}>{al.nivel_riesgo}</span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3 py-8 text-center text-sm text-secondary" aria-busy={loading}>
              {error
                ? <><p role="alert">No se pudo cargar el boletín.</p><button type="button" onClick={() => setReload((value) => value + 1)} className="min-h-9 rounded-control bg-primary px-3 text-xs font-semibold text-on-primary">Reintentar</button></>
                : <><Loader2 className="h-5 w-5 animate-spin text-primary" />Cargando datos del boletín...</>}
            </div>
          )}

          <div className="border-t border-border pt-4 text-xs text-muted">
            Nota: apoyo a la decisión agrícola; no sustituye los avisos meteorológicos oficiales de SENAMHI.
          </div>
        </div>
      </Panel>

    </div>
  )
}

/* ============================================================================
 * COMPONENTE PRINCIPAL
 * ========================================================================== */
export default function ModulePlaceholder({ title }: { title: string }) {
  const module = moduleInfo[title as keyof typeof moduleInfo]
  if (!module) {
    return (
      <div className="space-y-6">
        <PageHeader eyebrow="Módulo" title={title} description="Esta sección todavía no tiene una vista configurada." />
        <EmptyState icon={ClipboardList} title="Vista no configurada" description="No se encontró una configuración para este módulo." />
      </div>
    )
  }

  const content = {
    'Gestión de datasets': <DatasetsWorkspace />,
    'Gestión agrícola': <AgricultureWorkspace />,
    Reportes: <ReportsWorkspace />,
  }[title]

  return (
    <div className={`module-page module-page-${module.tone} space-y-6`}>
      <PageHeader
        eyebrow={module.section}
        title={module.heading}
        description={module.description}
        icon={module.icon}
        source={title === 'Gestión agrícola'
          ? 'Dirección Regional Agraria de Ayacucho'
          : title === 'Gestión de datasets'
            ? 'Fuentes y conteos por estación en la tabla'
            : title === 'Reportes'
              ? 'Procedencia meteorológica indicada por estación'
              : 'Estaciones SENAMHI, modelo Hybrid-MOS y DRA Ayacucho'}
      />
      {content}
    </div>
  )
}