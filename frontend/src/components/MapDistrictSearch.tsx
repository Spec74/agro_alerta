import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Search, X } from 'lucide-react'
import { searchDistricts, type SearchableDistrict } from '../lib/districtSearch'

const titleCase = (text: string) => text.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase())

/**
 * Buscador de distritos del mapa (patrón combobox de WAI-ARIA 1.2): se escribe, se elige con
 * flechas y Enter o con el puntero, y el mapa selecciona, acerca y resalta el distrito.
 */
export function MapDistrictSearch({ districts, onSelect, describe }: {
  districts: SearchableDistrict[]
  onSelect: (district: SearchableDistrict) => void
  /** Texto corto con el estado del distrito (p. ej. el riesgo del día), opcional. */
  describe?: (id: string) => string | null
}) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listId = useId()
  const results = useMemo(() => searchDistricts(query, districts), [query, districts])
  const expanded = open && query.trim().length > 0

  const choose = (index: number) => {
    const item = results[index]
    if (!item) return
    onSelect(item)
    setQuery(titleCase(item.nombre))
    setOpen(false)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); setActive((i) => Math.min(i + 1, results.length - 1)) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive((i) => Math.max(i - 1, 0)) }
    else if (event.key === 'Enter') { event.preventDefault(); choose(active) }
    else if (event.key === 'Escape') { if (open) setOpen(false); else setQuery('') }
  }

  return (
    <div className="relative">
      <label htmlFor={`${listId}-input`} className="sr-only">Buscar distrito en el mapa</label>
      <div className="flex h-12 items-center gap-2 rounded-full border border-border-strong bg-surface px-4 focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/30">
        <Search aria-hidden="true" className="h-5 w-5 shrink-0 text-secondary" />
        <input
          ref={inputRef}
          id={`${listId}-input`}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={`${listId}-list`}
          aria-activedescendant={expanded && results[active] ? `${listId}-opt-${active}` : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder="Buscar distrito, provincia o UBIGEO"
          value={query}
          onChange={(event) => { setQuery(event.target.value); setActive(0); setOpen(true) }}
          onFocus={() => setOpen(true)}
          onBlur={() => window.setTimeout(() => setOpen(false), 150)}
          onKeyDown={onKeyDown}
          className="min-w-0 flex-1 bg-transparent text-base text-content placeholder:text-muted focus:outline-none focus-visible:!ring-0 focus-visible:!ring-offset-0"
        />
        {query && (
          <button type="button" aria-label="Borrar búsqueda" onClick={() => { setQuery(''); setOpen(false); inputRef.current?.focus() }}
            className="grid h-8 w-8 place-items-center rounded-full text-secondary hover:bg-elevated">
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        )}
      </div>
      {expanded && (
        <ul id={`${listId}-list`} role="listbox" aria-label="Distritos encontrados"
          className="absolute left-0 right-0 top-[3.25rem] z-[700] max-h-80 overflow-y-auto rounded-2xl border border-border bg-surface py-1 shadow-elevated">
          {results.length === 0 && <li role="presentation" className="px-4 py-3 text-sm text-secondary">No hay un distrito con ese nombre en Ayacucho.</li>}
          {results.map((item, index) => {
            const status = describe?.(item.id)
            return (
              <li key={item.id} id={`${listId}-opt-${index}`} role="option" aria-selected={index === active}
                onMouseDown={(event) => { event.preventDefault(); choose(index) }}
                onMouseEnter={() => setActive(index)}
                className={`flex cursor-pointer items-center justify-between gap-3 px-4 py-2.5 ${index === active ? 'bg-elevated' : ''}`}>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium text-content">{titleCase(item.nombre)}</span>
                  <span className="block text-xs text-muted">{titleCase(item.provincia)} · {item.id}</span>
                </span>
                {status && <span className="shrink-0 text-xs text-secondary">{status}</span>}
              </li>
            )
          })}
        </ul>
      )}
      <p className="sr-only" role="status" aria-live="polite">
        {expanded ? (results.length ? `${results.length} distritos encontrados` : 'Sin resultados') : ''}
      </p>
    </div>
  )
}
