import { useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import { SECTION_GROUPS, SectionTabs, sectionFor } from '../components/SectionTabs'
import {
  Activity,
  Bell,
  ChevronLeft,
  ChevronRight,
  Command,
  Database,
  MapPin,
  Menu,
  Moon,
  Search,
  Sprout,
  Home,
  Sun,
  CloudRain,
  X,
} from 'lucide-react'
import { CommandSearchModal } from '../components/ui/CommandSearchModal'
import { RouteErrorBoundary } from '../components/ui/RouteErrorBoundary'
import { intelligenceApi, type AlertItem } from '../services/intelligenceApi'
import { riskTone } from '../lib/riskScale'
import { useAuth } from '../lib/auth'

const RISK_BADGE_CLASS = {
  success: 'bg-success-soft text-success',
  watch: 'bg-watch-soft text-watch',
  alert: 'bg-alert-soft text-alert',
  danger: 'bg-danger-soft text-danger',
} as const

const navigation = [
  {
    section: 'Para tu campo',
    links: [
      { to: '/mi-campo', label: 'Mi campo', icon: Home, match: ['/mi-campo'] },
      { to: '/mapa', label: 'Pronóstico y mapa', icon: CloudRain, match: ['/mapa', '/pronostico'] },
      { to: '/siembra', label: 'Siembra y temporada', icon: Sprout, match: ['/siembra'] },
      { to: '/mis-parcelas', label: 'Mis parcelas', icon: MapPin, match: ['/mis-parcelas'] },
    ],
  },
  {
    section: 'Para técnicos',
    links: [
      { to: '/dashboard', label: 'Datos y métodos', icon: Database, match: ['/dashboard', '/clima', '/datasets', '/agricultura', '/reportes', '/metodos'] },
    ],
  },
]

const routeTitles: Record<string, string> = Object.fromEntries([
  ...navigation.flatMap(({ links }) => links.map(({ to, label }) => [to, label])),
  ...SECTION_GROUPS.flatMap(({ tabs }) => tabs.map(({ to, label }) => [to, label])),
  ['/cuenta', 'Cuenta'], ['/privacidad', 'Privacidad'], ['/verificar', 'Cuenta'], ['/restablecer', 'Cuenta'], ['/baja', 'Cuenta'],
])

export default function AppLayout() {
  const { user } = useAuth()
  const [open, setOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [alertsOpen, setAlertsOpen] = useState(false)
  const [recentAlerts, setRecentAlerts] = useState<AlertItem[]>([])
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  )
  const [apiStatus, setApiStatus] = useState<'checking' | 'online' | 'offline'>('checking')
  const location = useLocation()
  const pageTitle = routeTitles[location.pathname] ?? null
  const immersiveMap = location.pathname === '/mapa'
  const section = sectionFor(location.pathname)

  useEffect(() => {
    let active = true
    void intelligenceApi.getHealth()
      .then((health) => {
        if (active) setApiStatus(health.status === 'ok' ? 'online' : 'offline')
      })
      .catch(() => {
        if (active) setApiStatus('offline')
      })
    void intelligenceApi.getAlertas()
      .then((items) => {
        if (active) setRecentAlerts(items)
      })
      .catch(() => {
        // Silencioso si el backend no está disponible
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    setOpen(false)
    setAlertsOpen(false)
  }, [location.pathname])

  const toggleTheme = () => {
    const nextTheme = theme === 'light' ? 'dark' : 'light'
    document.documentElement.dataset.theme = nextTheme
    setTheme(nextTheme)
    try {
      localStorage.setItem('agroalerta-theme', nextTheme)
    } catch (cause) {
      console.warn('No se pudo guardar la preferencia de tema.', cause)
    }
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLocaleLowerCase() === 'k') {
        event.preventDefault()
        setSearchOpen(true)
      } else if (event.key === 'Escape') {
        setSearchOpen(false)
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <div className="min-h-screen bg-app">
      <a href="#contenido-principal" className="skip-link">Saltar al contenido principal</a>
      {open && (
        <button
          className="fixed inset-0 z-30 bg-content/20 lg:hidden"
          onClick={() => setOpen(false)}
          aria-label="Cerrar menú de navegación"
        />
      )}

      <aside
        className={`app-sidebar fixed inset-y-0 left-0 z-40 flex w-sidebar flex-col border-r border-border bg-surface text-content transition-all duration-200 ${
          open ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        } ${collapsed ? 'lg:w-sidebar-collapsed' : 'lg:w-sidebar'}`}
      >
        <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-3.5">
          <Link
            to="/"
            aria-label="Ir a la página principal de AgroAlerta"
            className="flex min-w-0 items-center gap-3 text-content transition-opacity hover:opacity-80"
          >
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary-soft text-on-primary-soft">
              <Sprout className="h-4.5 w-4.5" strokeWidth={1.8} />
            </span>
            <span className={`min-w-0 ${collapsed ? 'lg:hidden' : ''}`}>
              <span className="block truncate font-display text-xs font-bold">AGROALERTA</span>
              <span className="mt-0.5 block text-xs text-muted">Ayacucho · Perú</span>
            </span>
          </Link>
          <button
          className="ml-auto rounded-lg p-2 text-muted transition hover:bg-elevated hover:text-content lg:hidden"
            onClick={() => setOpen(false)}
            aria-label="Cerrar menú"
          >
            <X className="h-4 w-4" />
          </button>
          <button
            className="ml-auto hidden rounded-lg p-2 text-muted transition hover:bg-elevated hover:text-content lg:inline-flex"
            onClick={() => setCollapsed((value) => !value)}
            aria-label={collapsed ? 'Expandir menú' : 'Contraer menú'}
            title={collapsed ? 'Expandir menú' : 'Contraer menú'}
          >
            {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          </button>
        </div>

        <nav aria-label="Navegación principal" className="flex-1 space-y-6 overflow-y-auto px-2.5 py-5">
          {navigation.map(({ section, links }) => (
            <section key={section}>
              <h2 className={`mb-2 px-2.5 text-xs font-semibold  text-muted ${collapsed ? 'lg:hidden' : ''}`}>
                {section}
              </h2>
              <div className="space-y-1">
                {links.map(({ to, label, icon: Icon, match }) => (
                  <NavLink
                    key={to}
                    to={to}
                    onClick={() => setOpen(false)}
                    title={collapsed ? label : undefined}
                    aria-label={collapsed ? label : undefined}
                    className={() => {
                      const isActive = match.some((path) => location.pathname === path || location.pathname.startsWith(`${path}/`))
                      return `relative flex min-h-11 items-center gap-3 rounded-full px-4 py-2 text-sm transition-colors ${
                        collapsed ? 'lg:justify-center lg:px-0' : ''
                      } ${
                        isActive
                          ? 'bg-primary-soft font-semibold text-on-primary-soft'
                          : 'text-secondary hover:bg-elevated hover:text-content'
                      }`
                    }}
                  >
                    <Icon aria-hidden="true" className="h-5 w-5 shrink-0" strokeWidth={1.8} />
                    <span className={collapsed ? 'lg:hidden' : ''}>{label}</span>
                  </NavLink>
                ))}
              </div>
            </section>
          ))}
        </nav>

        <div className={`border-t border-border px-3.5 py-3.5 ${collapsed ? 'lg:px-2' : ''}`}>
          <div className={`flex items-center gap-2 text-xs text-muted ${collapsed ? 'lg:justify-center' : ''}`} title={collapsed ? 'Telemetría agrometeorológica' : undefined}>
            <Activity className="h-3.5 w-3.5 shrink-0 text-primary" strokeWidth={1.8} />
            <span className={collapsed ? 'lg:hidden' : ''} role="status">
              {apiStatus === 'online' ? 'Servicio en línea' : apiStatus === 'offline' ? 'Servicio sin conexión' : 'Verificando servicio…'}
            </span>
          </div>
        </div>
      </aside>

      <div className={`min-h-screen transition-[padding] duration-200 ${collapsed ? 'lg:pl-sidebar-collapsed' : 'lg:pl-sidebar'}`}>
        <header className="app-topbar sticky top-0 z-20 h-14 border-b-0 bg-app">
          <div className="flex h-full items-center gap-3 px-3.5 sm:px-5 xl:px-6">
            <button
              className="rounded-lg p-2 text-secondary transition hover:bg-elevated lg:hidden"
              onClick={() => setOpen(true)}
              aria-label="Abrir menú de navegación"
            >
              <Menu className="h-4.5 w-4.5" strokeWidth={1.8} />
            </button>

            <p className="min-w-0 truncate text-xs font-medium text-muted">
              <span className={pageTitle ? 'text-secondary' : 'text-content'}>AgroAlerta</span>
              {pageTitle && <><span className="px-1.5 text-muted">/</span><span className="text-content">{pageTitle}</span></>}
            </p>

            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="ml-auto flex h-10 min-w-0 max-w-[28rem] flex-1 items-center gap-2 rounded-full bg-elevated px-4 text-left text-sm text-muted transition hover:bg-elevated-2 sm:ml-4"
              aria-label="Buscar distrito o estación (Ctrl+K)"
            >
              <Search aria-hidden="true" className="h-4 w-4 shrink-0 text-secondary" />
              <span className="hidden truncate sm:inline">Buscar distrito o estación…</span>
              <span className="truncate sm:hidden">Buscar…</span>
              <kbd className="ml-auto hidden shrink-0 items-center gap-0.5 rounded border border-border px-1.5 py-0.5 font-mono text-xs text-muted md:inline-flex">
                <Command className="h-2.5 w-2.5" /> K
              </kbd>
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-secondary transition hover:bg-elevated hover:text-content"
              aria-label={theme === 'light' ? 'Activar tema oscuro' : 'Activar tema claro'}
              title={theme === 'light' ? 'Tema oscuro' : 'Tema claro'}
            >
              {theme === 'light'
                ? <Moon aria-hidden="true" className="h-5 w-5" strokeWidth={1.8} />
                : <Sun aria-hidden="true" className="h-5 w-5" strokeWidth={1.8} />}
            </button>

            <div className="relative hidden sm:block">
              <button
                type="button"
                onClick={() => setAlertsOpen((v) => !v)}
                className="relative grid h-10 w-10 place-items-center rounded-full text-secondary transition hover:bg-elevated hover:text-content"
                aria-label="Notificaciones de alertas activas"
                aria-expanded={alertsOpen}
                title="Notificaciones"
              >
                <Bell className="h-5 w-5" strokeWidth={1.8} />
                {recentAlerts.some((a) => a.nivel_riesgo !== 'BAJO') && (
                  <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-danger" />
                )}
              </button>
              {alertsOpen && (
                <div className="absolute right-0 top-11 z-50 w-80 rounded-2xl border border-border bg-surface p-3 shadow-elevated">
                  <div className="mb-2 flex items-center justify-between border-b border-border pb-2">
                    <span className="text-xs font-bold text-content">Avisos térmicos (+24h)</span>
                    <Link
                      to="/mi-campo"
                      onClick={() => setAlertsOpen(false)}
                      className="text-xs font-semibold text-primary hover:underline"
                    >
                      Ver todos
                    </Link>
                  </div>
                  {recentAlerts.length === 0 ? (
                    <p className="py-3 text-center text-xs text-muted">Sin avisos cargados.</p>
                  ) : (
                    <ul className="max-h-64 space-y-1.5 overflow-y-auto">
                      {recentAlerts.slice(0, 5).map((al) => (
                        <li key={al.estacion_id}>
                          <Link
                            to={`/mapa?estacion=${al.estacion_id}`}
                            onClick={() => setAlertsOpen(false)}
                            className="flex items-center justify-between rounded-lg px-2 py-1.5 text-xs transition hover:bg-elevated"
                          >
                            <span className="min-w-0 truncate">
                              <strong className="block truncate text-content">{al.estacion_nombre}</strong>
                              <span className="text-xs text-muted">
                                Tmin {al.tmin_pronosticada_24h_c} °C · {al.probabilidad_24h_pct}%
                              </span>
                            </span>
                            <span
                              className={`ml-2 shrink-0 rounded-full px-2 py-0.5 text-xs font-bold ${
                                RISK_BADGE_CLASS[riskTone(al.nivel_riesgo)]
                              }`}
                            >
                              {al.nivel_riesgo}
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
            <Link
              to={user ? '/mis-parcelas' : '/cuenta'}
              className="grid h-8 min-w-8 shrink-0 place-items-center rounded-full bg-primary-soft px-2 text-xs font-medium text-on-primary-soft"
              aria-label={user ? `Mi cuenta: ${user.nombre}` : 'Ingresar o crear cuenta'}
              title={user ? user.nombre : 'Ingresar'}
            >
              {user ? user.nombre.split(' ').map((part) => part[0]).slice(0, 2).join('').toUpperCase() : 'Ingresar'}
            </Link>
          </div>
        </header>

        <main id="contenido-principal" tabIndex={-1} className={immersiveMap
          ? 'flex h-[calc(100vh-3.5rem)] w-full max-w-none flex-col overflow-hidden p-0'
          : 'mx-auto w-full max-w-[1440px] px-3 py-5 sm:px-5 lg:px-6 lg:py-6'}
        >
          {section && <SectionTabs group={section} compact={immersiveMap} />}
          <div className={immersiveMap ? 'min-h-0 flex-1' : undefined}>
            <RouteErrorBoundary resetKey={location.pathname}>
              <Outlet />
            </RouteErrorBoundary>
          </div>
        </main>
      </div>
      <CommandSearchModal open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  )
}
