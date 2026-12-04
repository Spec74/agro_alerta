import type { ReactNode } from 'react'
import { Clock3, Download, Info, type LucideIcon } from 'lucide-react'

type PageHeaderProps = {
  eyebrow?: string
  title: string
  description?: string
  action?: ReactNode
  updatedAt?: string
}

export function PageHeader({ eyebrow, title, description, action, updatedAt }: PageHeaderProps) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        {eyebrow && <p className="text-sm font-semibold text-primary">{eyebrow}</p>}
        <h1 className="mt-1 text-page font-bold text-content">{title}</h1>
        {description && <p className="mt-2 max-w-3xl text-sm leading-6 text-secondary">{description}</p>}
      </div>
      {(action || updatedAt) && (
        <div className="flex shrink-0 flex-wrap items-center gap-3">
          {updatedAt && (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted">
              <Clock3 aria-hidden="true" className="h-3.5 w-3.5" />
              Actualización: {updatedAt}
            </span>
          )}
          {action && <div className="flex items-center gap-2">{action}</div>}
        </div>
      )}
    </div>
  )
}

export function DemoNotice({ children }: { children: ReactNode }) {
  return (
    <div role="note" className="flex items-start gap-2.5 rounded-control border border-primary-soft bg-primary-soft/70 px-4 py-3 text-sm text-primary shadow-panel">
      <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
      <p><span className="font-semibold">Datos demostrativos.</span> {children}</p>
    </div>
  )
}

type PanelProps = {
  title: ReactNode
  subtitle?: string
  action?: ReactNode
  children: ReactNode
  className?: string
}

export function Panel({ title, subtitle, action, children, className = '' }: PanelProps) {
  return (
    <section className={`min-w-0 rounded-panel border border-border bg-surface p-5 shadow-panel sm:p-6 ${className}`}>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold text-content">{title}</h2>
          {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  )
}

export function ChartActions() {
  return (
    <div className="flex items-center gap-2">
      <select
        aria-label="Periodo del gráfico"
        disabled
        title="El periodo se podrá elegir al conectar una fuente de datos"
        className="h-10 rounded-control border border-border bg-surface px-3 text-sm font-semibold text-content shadow-sm disabled:cursor-not-allowed disabled:opacity-90"
      >
        <option>7 días</option>
      </select>
      <button
        type="button"
        disabled
        aria-label="Exportar gráfico"
        title="La exportación estará disponible con datos conectados"
        className="rounded-control border border-border bg-surface p-2.5 text-primary shadow-sm transition hover:bg-app disabled:cursor-not-allowed disabled:text-muted disabled:opacity-90"
      >
        <Download aria-hidden="true" className="h-4 w-4" />
      </button>
    </div>
  )
}

type MetricCardProps = {
  label: string
  labelClassName?: string
  value: string
  detail: string
  icon: LucideIcon
  variable?: 'temperature' | 'precipitation' | 'humidity' | 'wind' | 'frost' | 'primary' | 'watch'
}

const variableStyles = {
  temperature: 'bg-temperature/10 text-temperature',
  precipitation: 'bg-precipitation/10 text-precipitation',
  humidity: 'bg-humidity/10 text-humidity',
  wind: 'bg-wind/10 text-wind',
  frost: 'bg-frost/10 text-frost',
  primary: 'bg-primary-soft text-primary',
  watch: 'bg-watch-soft text-watch',
}

const metricAccentStyles = {
  temperature: 'before:bg-temperature',
  precipitation: 'before:bg-precipitation',
  humidity: 'before:bg-humidity',
  wind: 'before:bg-wind',
  frost: 'before:bg-frost',
  primary: 'before:bg-primary',
  watch: 'before:bg-watch',
}

export function MetricCard({
  label,
  labelClassName = 'font-medium',
  value,
  detail,
  icon: Icon,
  variable = 'primary',
}: MetricCardProps) {
  const [, numericValue, unit] = value.match(/^([\d.,]+)\s*(.*)$/) ?? []

  return (
    <article className={`metric-card relative min-w-0 overflow-hidden rounded-panel border border-border bg-surface p-5 shadow-panel before:absolute before:inset-x-0 before:top-0 before:h-1 ${metricAccentStyles[variable]}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className={`text-sm ${labelClassName} text-secondary`}>{label}</p>
          <p className="mt-2 flex items-baseline gap-1.5 text-metric font-bold tabular-nums text-content">
            {numericValue ?? value}
            {unit && <span className="text-sm font-medium text-muted">{unit}</span>}
          </p>
        </div>
        <span className={`rounded-control p-4 ${variableStyles[variable]}`}>
          <Icon aria-hidden="true" className="h-8 w-8" strokeWidth={1.8} />
        </span>
      </div>
      <p className="mt-3 text-xs leading-5 text-muted">{detail}</p>
    </article>
  )
}

type EmptyStateProps = {
  icon: LucideIcon
  title: string
  description: string
  className?: string
}

export function EmptyState({ icon: Icon, title, description, className = '' }: EmptyStateProps) {
  return (
    <div className={`flex min-h-48 flex-col items-center justify-center rounded-control border border-dashed border-border bg-app px-5 py-8 text-center ${className}`}>
      <span className="mb-3 rounded-control bg-primary-soft p-2.5 text-primary">
        <Icon aria-hidden="true" className="h-5 w-5" strokeWidth={1.8} />
      </span>
      <h3 className="text-sm font-semibold text-content">{title}</h3>
      <p className="mt-1.5 max-w-lg text-sm leading-6 text-secondary">{description}</p>
    </div>
  )
}

type StatusBadgeProps = {
  children: ReactNode
  status: 'success' | 'watch' | 'alert' | 'danger' | 'neutral'
}

const statusStyles = {
  success: 'bg-success-soft text-primary',
  watch: 'bg-watch-soft text-content',
  alert: 'bg-alert-soft text-content',
  danger: 'bg-danger-soft text-danger',
  neutral: 'bg-app text-secondary',
}

export function StatusBadge({ children, status }: StatusBadgeProps) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-badge px-2.5 py-1 text-xs font-semibold ${statusStyles[status]}`}>
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-badge ${status === 'success' ? 'bg-success' : status === 'watch' ? 'bg-watch' : status === 'alert' ? 'bg-alert' : status === 'danger' ? 'bg-danger' : 'bg-muted'}`} />
      {children}
    </span>
  )
}
