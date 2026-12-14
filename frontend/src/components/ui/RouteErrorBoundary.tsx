import { Component, type ErrorInfo, type ReactNode } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'

type Props = {
  children: ReactNode
  resetKey: string
}

type State = {
  error: Error | null
}

export class RouteErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Falló el renderizado de la ruta.', error, errorInfo)
  }

  componentDidUpdate(previousProps: Props) {
    if (this.state.error && previousProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null })
    }
  }

  render() {
    if (this.state.error) {
      return (
        <section className="mx-auto flex min-h-64 max-w-xl flex-col justify-center rounded-2xl border border-white/[0.08] bg-surface p-6 text-content shadow-elevated" role="alert">
          <span className="mb-4 grid h-10 w-10 place-items-center rounded-xl bg-danger-soft text-danger">
            <AlertTriangle aria-hidden="true" className="h-5 w-5" />
          </span>
          <h1 className="font-display text-lg font-semibold">No se pudo mostrar esta vista</h1>
          <p className="mt-1 text-sm text-muted">La ruta encontró un error. Puedes volver a intentarlo o ir al resumen.</p>
          <div className="mt-5 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => this.setState({ error: null })}
              className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-primary px-3.5 py-2 text-sm font-semibold text-on-primary transition hover:bg-primary-hover"
            >
              <RefreshCw aria-hidden="true" className="h-4 w-4" />
              Reintentar
            </button>
            <a href="/dashboard" className="inline-flex min-h-10 items-center rounded-lg border border-white/10 px-3.5 py-2 text-sm font-medium text-secondary hover:bg-elevated">
              Ir al resumen
            </a>
          </div>
        </section>
      )
    }
    return this.props.children
  }
}
