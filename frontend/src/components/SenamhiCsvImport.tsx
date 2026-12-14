import { useState } from 'react'
import { CheckCircle2, ExternalLink, FileUp, Loader2, TriangleAlert } from 'lucide-react'
import { isAxiosError } from 'axios'
import { intelligenceApi, type SenamhiCsvImportResponse } from '../services/intelligenceApi'

type FileState = {
  name: string
  text: string
  preview: SenamhiCsvImportResponse | null
  error: string | null
  imported: SenamhiCsvImportResponse['resultado_ingesta'] | null
}

const PORTAL_URL = 'https://www.senamhi.gob.pe/mapas/mapa-estaciones-2/'

function apiMessage(cause: unknown, fallback: string) {
  if (isAxiosError(cause)) {
    if (cause.response?.status === 401) return 'Clave de operador incorrecta.'
    if (cause.response?.status === 503) return 'El servidor no tiene configurada la clave de sincronización.'
    const detail = cause.response?.data?.detail
    if (typeof detail === 'string') return detail
  }
  return fallback
}

function matchLabel(rule: string) {
  if (rule === 'codigo') return 'mismo código'
  if (rule === 'alias_verificado') return 'código equivalente verificado'
  if (rule.startsWith('cercania_')) return `estación a ${rule.replace('cercania_', '').replace('km', ' km')}`
  return rule
}

/**
 * Importa los CSV que una persona descarga del portal de SENAMHI ("Exportar a CSV").
 * El portal exige una verificación humana (Cloudflare Turnstile), por eso no se automatiza.
 */
export function SenamhiCsvImport({
  operatorKey,
  onOperatorKeyChange,
  onImported,
}: {
  operatorKey: string
  onOperatorKeyChange: (value: string) => void
  onImported: () => void
}) {
  const [files, setFiles] = useState<FileState[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const handleFiles = async (list: FileList | null) => {
    if (!list?.length) return
    setBusy(true)
    setMessage(null)
    const next: FileState[] = []
    for (const file of Array.from(list)) {
      const text = await file.text()
      try {
        next.push({ name: file.name, text, preview: await intelligenceApi.previewSenamhiCsv(text), error: null, imported: null })
      } catch (cause) {
        next.push({ name: file.name, text, preview: null, error: apiMessage(cause, 'No se pudo leer el archivo.'), imported: null })
      }
    }
    setFiles(next)
    setBusy(false)
  }

  const importable = files.filter((file) => file.preview && file.preview.registros_validos.length > 0 && !file.imported)
  const totalDays = importable.reduce((sum, file) => sum + (file.preview?.registros_validos.length ?? 0), 0)

  const handleImport = async () => {
    if (!operatorKey.trim()) {
      setMessage('Escribe la clave de operador para importar.')
      return
    }
    setBusy(true)
    setMessage(null)
    const next = [...files]
    let saved = 0
    for (const [index, file] of next.entries()) {
      if (!file.preview || file.imported || file.preview.registros_validos.length === 0) continue
      try {
        const result = await intelligenceApi.importSenamhiCsv(file.text, operatorKey)
        next[index] = { ...file, imported: result.resultado_ingesta, error: null }
        saved += (result.resultado_ingesta?.registros_insertados ?? 0) + (result.resultado_ingesta?.registros_actualizados ?? 0)
      } catch (cause) {
        next[index] = { ...file, error: apiMessage(cause, 'No se pudo importar el archivo.') }
      }
    }
    setFiles(next)
    setBusy(false)
    if (saved > 0) {
      setMessage(`${saved} días guardados como observación oficial de SENAMHI.`)
      onImported()
    }
  }

  return (
    <div className="space-y-4">
      <ol className="list-decimal space-y-1 pl-5 text-sm text-secondary">
        <li>
          Abre el{' '}
          <a href={PORTAL_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-primary hover:underline">
            mapa de estaciones de SENAMHI <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
          </a>
          , elige la estación y el mes y pulsa <strong>Exportar a CSV</strong>.
        </li>
        <li>Selecciona aquí uno o varios archivos descargados para revisarlos.</li>
        <li>Si todo está correcto, escribe la clave de operador y pulsa <strong>Importar</strong>.</li>
      </ol>

      <label className="flex cursor-pointer items-center justify-center gap-2 rounded-control border border-dashed border-border bg-app px-4 py-5 text-sm font-semibold text-content hover:border-primary">
        <FileUp aria-hidden="true" className="h-5 w-5 text-primary" />
        Seleccionar archivos CSV de SENAMHI
        <input
          type="file"
          accept=".csv,text/csv"
          multiple
          className="sr-only"
          onChange={(event) => { void handleFiles(event.target.files); event.target.value = '' }}
        />
      </label>

      {files.length > 0 && (
        <ul className="space-y-2" aria-live="polite">
          {files.map((file) => {
            const preview = file.preview
            const dates = preview?.registros_validos.map((row) => row.fecha) ?? []
            return (
              <li key={file.name} className="rounded-control border border-border bg-surface p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="text-content">
                    {preview ? `${preview.estacion_csv.nombre ?? file.name} → estación ${preview.estacion_id}` : file.name}
                  </strong>
                  {file.imported ? (
                    <span className="inline-flex items-center gap-1 text-xs font-bold text-success"><CheckCircle2 aria-hidden="true" className="h-4 w-4" />Importado</span>
                  ) : preview ? (
                    <span className="text-xs font-semibold text-secondary">{preview.formato === 'EMA_HORARIA' ? 'Automática (horaria → diaria)' : 'Convencional (diaria)'}</span>
                  ) : null}
                </div>
                {preview && (
                  <p className="mt-1 text-xs text-secondary">
                    Código {preview.estacion_csv.codigo ?? '—'} ({matchLabel(preview.regla_emparejamiento)}) ·{' '}
                    <strong className="text-content">{preview.registros_validos.length} días válidos</strong>
                    {dates.length > 0 && ` (${dates[0]} → ${dates[dates.length - 1]})`}
                    {preview.rechazados.length > 0 && ` · ${preview.rechazados.length} descartados`}
                  </p>
                )}
                {preview && preview.rechazados.length > 0 && (
                  <details className="mt-1 text-xs text-secondary">
                    <summary className="cursor-pointer">Ver días descartados</summary>
                    <ul className="mt-1 space-y-0.5 pl-4">
                      {preview.rechazados.map((row) => <li key={row.fecha}>{row.fecha}: {row.motivo}</li>)}
                    </ul>
                  </details>
                )}
                {file.error && (
                  <p role="alert" className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-danger">
                    <TriangleAlert aria-hidden="true" className="h-4 w-4" />{file.error}
                  </p>
                )}
              </li>
            )
          })}
        </ul>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-56 flex-1 flex-col gap-1 text-xs font-semibold text-secondary">
          Clave de operador
          <input
            type="password"
            autoComplete="off"
            value={operatorKey}
            onChange={(event) => onOperatorKeyChange(event.target.value)}
            className="rounded-control border border-border bg-app px-3 py-2 text-sm text-content"
            placeholder="SYNC_API_KEY del servidor"
          />
        </label>
        <button
          type="button"
          disabled={busy || importable.length === 0}
          onClick={() => void handleImport()}
          className="inline-flex min-h-10 items-center gap-2 rounded-control bg-primary px-4 text-sm font-semibold text-on-primary disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <FileUp aria-hidden="true" className="h-4 w-4" />}
          {importable.length ? `Importar ${totalDays} días` : 'Importar'}
        </button>
      </div>
      {message && <p role="status" className="text-sm font-semibold text-content">{message}</p>}
    </div>
  )
}
