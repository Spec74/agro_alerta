import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Command, MapPin, RadioTower, Search } from 'lucide-react'
import { searchDistricts } from '../../lib/districtSearch'
import { titleCase } from '../../lib/text'
import { intelligenceApi } from '../../services/intelligenceApi'

type SearchItem = {
  id: string
  kind: 'Módulo' | 'Distrito' | 'Estación'
  label: string
  detail: string
  href: string
}

const modules: SearchItem[] = [
  { id: 'mi-campo', kind: 'Módulo', label: 'Mi campo', detail: 'Helada, lluvia y qué hacer en tu chacra', href: '/mi-campo' },
  { id: 'mapa', kind: 'Módulo', label: 'Mapa de riesgo', detail: 'Pronóstico y mapa · helada y lluvia por distrito, hoy a 15 días', href: '/mapa' },
  { id: 'pronostico', kind: 'Módulo', label: 'Pronóstico por distrito', detail: 'Pronóstico y mapa · lluvia y helada día a día', href: '/pronostico' },
  { id: 'siembra', kind: 'Módulo', label: 'Siembra y temporada', detail: 'Mejor fecha de siembra, año típico y El Niño', href: '/siembra' },
  { id: 'mis-parcelas', kind: 'Módulo', label: 'Mis parcelas', detail: 'Alertas para la ubicación de tus cultivos', href: '/mis-parcelas' },
  { id: 'dashboard', kind: 'Módulo', label: 'Estado y precisión', detail: 'Datos y métodos · estaciones y precisión de los modelos', href: '/dashboard' },
  { id: 'clima', kind: 'Módulo', label: 'Series por estación', detail: 'Datos y métodos · observaciones SENAMHI', href: '/clima' },
  { id: 'datasets', kind: 'Módulo', label: 'Fuentes y calidad', detail: 'Datos y métodos · procedencia y control de calidad', href: '/datasets' },
  { id: 'agricultura', kind: 'Módulo', label: 'Cultivos y pérdidas', detail: 'Datos y métodos · umbrales y pérdidas DRA', href: '/agricultura' },
  { id: 'reportes', kind: 'Módulo', label: 'Boletín e informes', detail: 'Datos y métodos · boletín, CSV y CAP', href: '/reportes' },
  { id: 'glosario', kind: 'Módulo', label: 'Glosario', detail: 'Datos y métodos · qué significa cada término', href: '/metodos/glosario' },
]

function normalize(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es-PE')
}

function resultIcon(kind: SearchItem['kind']) {
  if (kind === 'Distrito') return MapPin
  if (kind === 'Estación') return RadioTower
  return Command
}

export function CommandSearchModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate()
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [geographicItems, setGeographicItems] = useState<SearchItem[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)

  useEffect(() => {
    if (!open) return
    setQuery('')
    setActiveIndex(0)
    inputRef.current?.focus()
    if (geographicItems.length > 0) return

    let active = true
    setLoading(true)
    setError(null)
    void intelligenceApi.getForecastLocations()
      .then((locations) => {
        if (!active) return
        // Distritos y estaciones llevan al mapa, que los selecciona, acerca y resalta.
        setGeographicItems(locations.map((loc) => ({
          id: `${loc.tipo}-${loc.id}`,
          kind: loc.tipo === 'ESTACION' ? 'Estación' as const : 'Distrito' as const,
          label: loc.tipo === 'ESTACION' ? loc.nombre : titleCase(loc.nombre),
          detail: `${titleCase(loc.provincia ?? '')} · ${loc.id}`,
          href: `/mapa?id=${encodeURIComponent(loc.id)}`,
        })))
      })
      .catch((cause: unknown) => {
        if (!active) return
        console.error('No se pudo cargar el índice del buscador global.', cause)
        setError('No se pudieron consultar distritos y estaciones.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [geographicItems.length, open])

  const results = useMemo(() => {
    const needle = normalize(query.trim())
    if (!needle) return modules
    const moduleHits = modules.filter((item) => normalize(`${item.label} ${item.detail}`).includes(needle))
    // Lugares: misma búsqueda tolerante a tildes y errores de tipeo que el buscador del mapa.
    const byId = new Map(geographicItems.map((item) => [item.id.split('-').slice(1).join('-'), item]))
    const placeHits = searchDistricts(query, geographicItems.map((item) => ({
      id: item.id.split('-').slice(1).join('-'), nombre: item.label, provincia: item.detail.split(' · ')[0],
    })), 12).map((match) => byId.get(match.id)!).filter(Boolean)
    return [...placeHits, ...moduleHits].slice(0, 20)
  }, [geographicItems, query])

  useEffect(() => {
    setActiveIndex((index) => Math.min(index, Math.max(0, results.length - 1)))
  }, [results.length])

  if (!open) return null

  const choose = (item: SearchItem | undefined) => {
    if (!item) return
    onClose()
    navigate(item.href)
  }

  return (
    <div
      className="command-search-backdrop fixed inset-0 z-[1200] flex items-start justify-center px-4 pt-[12vh]"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        className="command-search-dialog w-full max-w-xl overflow-hidden rounded-2xl"
        role="dialog"
        aria-modal="true"
        aria-label="Buscador global"
      >
        <div className="flex items-center gap-3 border-b border-border px-4">
          <Search aria-hidden="true" className="h-4 w-4 shrink-0 text-primary" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                onClose()
              } else if (event.key === 'ArrowDown') {
                event.preventDefault()
                setActiveIndex((index) => results.length === 0 ? 0 : Math.min(index + 1, results.length - 1))
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                setActiveIndex((index) => Math.max(0, index - 1))
              } else if (event.key === 'Enter') {
                event.preventDefault()
                choose(results[activeIndex])
              }
            }}
            placeholder="Buscar módulo, distrito o estación…"
            className="h-14 min-w-0 flex-1 bg-transparent text-sm text-content outline-none placeholder:text-muted"
            aria-label="Buscar módulo, distrito o estación"
            aria-controls="global-search-results"
            aria-activedescendant={results[activeIndex] ? `search-result-${results[activeIndex].id}` : undefined}
          />
          <kbd className="rounded border border-border px-1.5 py-1 text-xs text-muted">ESC</kbd>
        </div>
        <div id="global-search-results" role="listbox" aria-label="Resultados" className="max-h-[min(60vh,28rem)] overflow-y-auto p-2">
          {results.map((item, index) => {
            const Icon = resultIcon(item.kind)
            return (
              <button
                key={item.id}
                id={`search-result-${item.id}`}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => choose(item)}
                className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition ${index === activeIndex ? 'bg-elevated' : 'hover:bg-elevated/70'}`}
              >
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-border bg-app text-primary">
                  <Icon aria-hidden="true" className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-content">{item.label}</span>
                  <span className="block truncate text-xs text-muted">{item.detail}</span>
                </span>
                <span className="text-xs  text-muted">{item.kind}</span>
              </button>
            )
          })}
          {loading && <p className="px-3 py-4 text-xs text-muted">Cargando distritos y estaciones…</p>}
          {error && <p role="alert" className="px-3 py-4 text-xs text-danger">{error}</p>}
          {!loading && !error && query && results.length === 0 && (
            <p className="px-3 py-4 text-xs text-muted">No hay coincidencias.</p>
          )}
        </div>
        <div className="flex items-center justify-between border-t border-border px-4 py-2 text-xs text-muted">
          <span>↑ ↓ para moverse · Enter para abrir</span>
          <span>{results.length} resultados</span>
        </div>
      </section>
    </div>
  )
}
