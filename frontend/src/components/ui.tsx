import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Clock3, Download, Info, type LucideIcon } from 'lucide-react'

type PageHeaderProps = {
  eyebrow?: string
  title: string
  description?: string
  icon?: LucideIcon
  action?: ReactNode
  updatedAt?: string
  source?: string
}

export function PageHeader({ eyebrow, title, description, icon: Icon, action, updatedAt, source }: PageHeaderProps) {
  return (
    <div className="page-header flex flex-wrap items-end justify-between gap-4">
      <div className="page-header-copy flex min-w-0 items-start gap-3">
        {Icon && (
          <span className="page-header-icon mt-0.5">
            <Icon aria-hidden="true" className="h-5 w-5" strokeWidth={1.9} />
          </span>
        )}
        <div className="min-w-0">
          {eyebrow && <p className="page-header-eyebrow">{eyebrow}</p>}
          <h1 className="mt-1 font-display text-page font-semibold text-content">{title}</h1>
          {description && <p className="mt-1.5 max-w-3xl text-xs leading-5 text-muted">{description}</p>}
        </div>
      </div>
      {(action || updatedAt || source) && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          {(updatedAt || source) && (
            <span className="text-[10px] leading-4 text-muted">
              {updatedAt && <span className="inline-flex items-center gap-1.5"><Clock3 aria-hidden="true" className="h-3 w-3" />{updatedAt}</span>}
              {updatedAt && source && <span className="px-1">·</span>}
              {source && <span>Fuente: {source}</span>}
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

export function SurfacePanel({ title, subtitle, action, children, className = '' }: PanelProps) {
  return (
    <section className={`surface-panel min-w-0 rounded-panel border border-border bg-surface p-4 shadow-glass sm:p-5 ${className}`}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-sm font-semibold text-content">{title}</h2>
          {subtitle && <p className="mt-1 text-xs text-muted">{subtitle}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  )
}

export const Panel = SurfacePanel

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

export function MetricCard({
  label,
  labelClassName = 'font-medium',
  value,
  detail,
  icon: Icon,
  variable = 'primary',
}: MetricCardProps) {
  const [, numericValue, unit] = value.match(/^(-?[\d.,]+)\s*(.*)$/) ?? []

  return (
    <article className={`metric-card metric-card-${variable} relative min-w-0 overflow-hidden rounded-panel border border-white/40 bg-surface/70 p-3.5 shadow-glass backdrop-blur-xl`}>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <p className={`truncate text-[11px] uppercase tracking-wider ${labelClassName} text-muted`}>{label}</p>
        <span className={`metric-card-icon shrink-0 rounded-xl border p-2 ${variableStyles[variable]}`}>
          <Icon aria-hidden="true" className="h-6 w-6" strokeWidth={1.8} />
        </span>
      </div>
      <p className="mt-1.5 flex items-baseline gap-1.5 truncate font-mono text-[28px] font-semibold leading-9 tabular-nums text-content" title={value}>
        {numericValue ?? value}
        {unit && <span className="font-sans text-xs font-medium text-muted">{unit}</span>}
      </p>
      <p className="mt-1 truncate text-[11px] leading-4 text-secondary" title={detail}>{detail}</p>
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
  success: 'bg-success-soft text-success',
  watch: 'bg-watch-soft text-watch',
  alert: 'bg-alert-soft text-alert',
  danger: 'bg-danger-soft text-danger',
  neutral: 'bg-app text-secondary',
}

export function StatusPill({ children, status }: StatusBadgeProps) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border border-white/[0.08] px-2 py-1 text-[10px] font-semibold tracking-wide ${statusStyles[status]}`}>
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full shadow-[0_0_8px_currentColor] ${status === 'success' ? 'bg-success' : status === 'watch' ? 'bg-watch' : status === 'alert' ? 'bg-alert' : status === 'danger' ? 'bg-danger' : 'bg-muted'}`} />
      {children}
    </span>
  )
}

export const StatusBadge = StatusPill

export const Badge = StatusPill

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger'
}

export function Button({ variant = 'primary', className = '', type = 'button', ...props }: ButtonProps) {
  const variants = {
    primary: 'bg-primary text-white hover:bg-primary-hover',
    secondary: 'border border-border bg-surface text-content hover:bg-elevated',
    ghost: 'text-secondary hover:bg-elevated hover:text-content',
    danger: 'bg-danger text-white hover:opacity-90',
  }

  return (
    <button
      type={type}
      className={`inline-flex min-h-9 items-center justify-center gap-2 rounded-control px-3.5 text-sm font-semibold transition duration-150 disabled:pointer-events-none disabled:opacity-50 ${variants[variant]} ${className}`}
      {...props}
    />
  )
}
