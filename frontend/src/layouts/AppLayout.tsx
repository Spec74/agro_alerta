import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bell,
  ChevronLeft,
  ChevronRight,
  Command,
  Database,
  FileText,
  LayoutDashboard,
  Map,
  Menu,
  Search,
  Sprout,
  ThermometerSun,
  Wheat,
  X,
} from 'lucide-react'
import { CommandSearchModal } from '../components/ui/CommandSearchModal'
import { RouteErrorBoundary } from '../components/ui/RouteErrorBoundary'
import { intelligenceApi } from '../services/intelligenceApi'

const navigation = [
  {
    section: 'Monitoreo',
    links: [
      { to: '/dashboard', label: 'Resumen', icon: LayoutDashboard },
      { to: '/clima', label: 'Clima', icon: ThermometerSun },
      { to: '/mapa', label: 'Mapa vivo', icon: Map },
      { to: '/alertas', label: 'Alertas', icon: AlertTriangle },
    ],
  },
  {
    section: 'Análisis IA',
    links: [
      { to: '/predictivo', label: 'Predicción IA', icon: BarChart3 },
      { to: '/prescriptivo', label: 'Prescripción', icon: Sprout },
    ],
  },
  {
    section: 'Gestión',
    links: [
      { to: '/datasets', label: 'Datasets', icon: Database },
      { to: '/agricultura', label: 'Agricultura', icon: Wheat },
      { to: '/reportes', label: 'Reportes', icon: FileText },
    ],
  },
]

const routeTitles: Record<string, string> = Object.fromEntries(
  navigation.flatMap(({ links }) => links.map(({ to, label }) => [to, label])),
)

export default function AppLayout() {
  const [open, setOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [apiStatus, setApiStatus] = useState<'checking' | 'online' | 'offline'>('checking')
  const location = useLocation()
  const pageTitle = location.pathname === '/prediccion'
    ? 'Predicción IA'
    : routeTitles[location.pathname] ?? 'AgroAlerta'
  const immersiveMap = location.pathname === '/mapa'

  useEffect(() => {
    let active = true
    void intelligenceApi.getHealth()
      .then((health) => {
        if (active) setApiStatus(health.status === 'ok' ? 'online' : 'offline')
      })
      .catch(() => {
        if (active) setApiStatus('offline')
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    setOpen(false)
  }, [location.pathname])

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
      {open && (
        <button
          className="fixed inset-0 z-30 bg-black/70 backdrop-blur-sm lg:hidden"
          onClick={() => setOpen(false)}
          aria-label="Cerrar menú de navegación"
        />
      )}

      <aside
        className={`app-sidebar fixed inset-y-0 left-0 z-40 flex w-sidebar flex-col border-r border-white/[0.08] bg-[#0B0F19] text-content shadow-elevated transition-all duration-200 lg:shadow-none ${
          open ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        } ${collapsed ? 'lg:w-sidebar-collapsed' : 'lg:w-sidebar'}`}
      >
        <div className="flex h-14 shrink-0 items-center gap-3 border-b border-white/[0.08] px-3.5">
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-primary/20 bg-primary/10 text-primary">
            <Sprout className="h-4.5 w-4.5" strokeWidth={1.8} />
          </div>
          <div className={`min-w-0 ${collapsed ? 'lg:hidden' : ''}`}>
            <p className="truncate font-display text-xs font-bold tracking-[0.14em]">AGROALERTA</p>
            <p className="mt-0.5 text-[10px] text-muted">Ayacucho · Perú</p>
          </div>
          <button
            className="ml-auto rounded-lg p-2 text-muted transition hover:bg-white/10 hover:text-content lg:hidden"
            onClick={() => setOpen(false)}
            aria-label="Cerrar menú"
          >
            <X className="h-4 w-4" />
          </button>
          <button
            className="ml-auto hidden rounded-lg p-2 text-muted transition hover:bg-white/10 hover:text-content lg:inline-flex"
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
              <h2 className={`mb-2 px-2.5 text-[9px] font-semibold uppercase tracking-[0.17em] text-slate-500 ${collapsed ? 'lg:hidden' : ''}`}>
                {section}
              </h2>
              <div className="space-y-1">
                {links.map(({ to, label, icon: Icon }) => (
                  <NavLink
                    key={to}
                    to={to}
                    onClick={() => setOpen(false)}
                    title={collapsed ? label : undefined}
                    aria-label={collapsed ? label : undefined}
                    className={({ isActive }) =>
                      `relative flex min-h-10 items-center gap-3 rounded-xl px-2.5 py-2 text-xs transition-colors ${
                        collapsed ? 'lg:justify-center lg:px-0' : ''
                      } ${
                        isActive
                          ? 'bg-primary/10 font-semibold text-primary before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-primary'
                          : 'text-slate-400 hover:bg-white/[0.06] hover:text-content'
                      }`
                    }
                  >
                    <Icon aria-hidden="true" className="h-[17px] w-[17px] shrink-0" strokeWidth={1.8} />
                    <span className={collapsed ? 'lg:hidden' : ''}>{label}</span>
                  </NavLink>
                ))}
              </div>
            </section>
          ))}
        </nav>

        <div className={`border-t border-white/[0.08] px-3.5 py-3.5 ${collapsed ? 'lg:px-2' : ''}`}>
          <div className={`flex items-center gap-2 text-[10px] text-muted ${collapsed ? 'lg:justify-center' : ''}`} title={collapsed ? 'Telemetría agrometeorológica' : undefined}>
            <Activity className="h-3.5 w-3.5 shrink-0 text-emerald-400" strokeWidth={1.8} />
            <span className={collapsed ? 'lg:hidden' : ''}>Monitoreo regional activo</span>
          </div>
        </div>
      </aside>

      <div className={`min-h-screen transition-[padding] duration-200 ${collapsed ? 'lg:pl-sidebar-collapsed' : 'lg:pl-sidebar'}`}>
        <header className="app-topbar sticky top-0 z-20 h-14 border-b border-white/[0.08] bg-app/95 backdrop-blur-xl">
          <div className="flex h-full items-center gap-3 px-3.5 sm:px-5 xl:px-6">
            <button
              className="rounded-lg p-2 text-secondary transition hover:bg-elevated lg:hidden"
              onClick={() => setOpen(true)}
              aria-label="Abrir menú de navegación"
            >
              <Menu className="h-4.5 w-4.5" strokeWidth={1.8} />
            </button>

            <p className="min-w-0 truncate text-[11px] font-medium text-muted">
              <span className="text-secondary">AgroAlerta</span>
              <span className="px-1.5 text-slate-600">/</span>
              <span className="text-content">{pageTitle}</span>
            </p>

            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="ml-auto flex h-9 min-w-0 max-w-[25rem] flex-1 items-center gap-2 rounded-xl border border-white/[0.08] bg-surface px-3 text-left text-xs text-muted transition hover:border-white/15 hover:bg-elevated sm:ml-4"
              aria-label="Buscar distrito o estación (Ctrl+K)"
            >
              <Search aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-primary" />
              <span className="hidden truncate sm:inline">Buscar distrito o estación…</span>
              <span className="truncate sm:hidden">Buscar…</span>
              <kbd className="ml-auto hidden shrink-0 items-center gap-0.5 rounded border border-white/10 px-1.5 py-0.5 font-mono text-[9px] text-muted md:inline-flex">
                <Command className="h-2.5 w-2.5" /> K
              </kbd>
            </button>

            <div className="flex shrink-0 items-center gap-2 rounded-full border border-white/[0.08] bg-surface px-2.5 py-1.5 text-[9px] text-secondary sm:px-3 sm:text-[10px]" aria-live="polite">
              <span className={`h-1.5 w-1.5 rounded-full ${apiStatus === 'online' ? 'bg-emerald-400 shadow-[0_0_8px_#34D399]' : apiStatus === 'offline' ? 'bg-red-400' : 'animate-pulse bg-amber-400'}`} />
              <span className="hidden sm:inline">{apiStatus === 'online' ? 'API' : apiStatus === 'offline' ? 'API sin conexión' : 'API verificando'}</span>
              <span className="hidden text-slate-600 md:inline">·</span>
              <span className="hidden md:inline">116 distritos · OMM</span>
            </div>

            <button
              type="button"
              className="hidden rounded-xl border border-white/[0.08] p-2 text-secondary transition hover:bg-elevated sm:inline-flex"
              aria-label="Notificaciones"
              title="Notificaciones"
            >
              <Bell className="h-4 w-4" strokeWidth={1.8} />
            </button>
            <div className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-primary/20 bg-primary/10 text-[10px] font-semibold text-primary" aria-label="Perfil de AgroAlerta">
              AA
            </div>
          </div>
        </header>

        <main className={immersiveMap
          ? 'h-[calc(100vh-3.5rem)] w-full max-w-none overflow-hidden p-0'
          : 'mx-auto w-full max-w-[1440px] px-3 py-5 sm:px-5 lg:px-6 lg:py-6'}
        >
          <RouteErrorBoundary resetKey={location.pathname}>
            <Outlet />
          </RouteErrorBoundary>
        </main>
      </div>
      <CommandSearchModal open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  )
}
