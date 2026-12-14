import { useId, type ReactNode } from 'react'
import { Table2 } from 'lucide-react'

export type ChartTable = { caption: string; columns: string[]; rows: Array<Array<string | number | null>> }

/**
 * Figura accesible: el título dice la conclusión, una frase explica cómo leerla
 * y la tabla equivalente queda a un clic (WCAG 1.1.1 y 1.4.1; ISO 9241-112).
 */
export function ChartFigure({ title, description, table, height = 'h-56', children }: {
  title: string
  description: string
  table: ChartTable
  height?: string
  children: ReactNode
}) {
  const id = useId()
  return (
    <figure aria-labelledby={`${id}-t`} className="min-w-0">
      <h3 id={`${id}-t`} className="text-sm font-bold text-content">{title}</h3>
      <p id={`${id}-d`} className="mt-0.5 text-xs leading-5 text-secondary">{description}</p>
      <div role="img" aria-labelledby={`${id}-t`} aria-describedby={`${id}-d`} className={`mt-2 ${height}`}>
        {children}
      </div>
      <details className="mt-1 text-xs text-secondary">
        <summary className="inline-flex cursor-pointer items-center gap-1 font-semibold text-primary">
          <Table2 aria-hidden="true" className="h-3.5 w-3.5" />Ver los datos en tabla
        </summary>
        <div className="mt-2 max-h-72 overflow-auto">
          <table className="w-full text-left">
            <caption className="sr-only">{table.caption}</caption>
            <thead>
              <tr className="border-b border-border">
                {table.columns.map((column, index) => (
                  <th key={column} scope="col" className={`px-2 py-1 ${index ? 'text-right' : ''}`}>{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row) => (
                <tr key={String(row[0])} className="border-b border-border/50">
                  {row.map((cell, index) => index === 0
                    ? <th key={index} scope="row" className="px-2 py-1 font-semibold">{cell}</th>
                    : <td key={index} className="px-2 py-1 text-right tabular-nums">{cell ?? '—'}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  )
}
