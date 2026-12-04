import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import {
  Activity, AlertTriangle, BarChart3, Bell, ChevronLeft, ChevronRight,
  Database, FileText, LayoutDashboard, Map, Menu, Sprout, ThermometerSun,
  Wheat, X,
} from 'lucide-react'
import axios from 'axios'

const navigation = [
  {
    section: 'Monitoreo',
    links: [
      { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
      { to: '/clima', label: 'Clima', icon: ThermometerSun },
      { to: '/mapa', label: 'Mapa agrícola', icon: Map },
      { to: '/alertas', label: 'Alertas', icon: AlertTriangle },
    ],
  },
  {
    section: 'Análisis',
    links: [
      { to: '/predictivo', label: 'Modelo predictivo', icon: BarChart3 },
      { to: '/prescriptivo', label: 'Recomendaciones', icon: Sprout },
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
  const [apiStatus, setApiStatus] = useState<'checking' | 'online' | 'offline'>('checking')
  const location = useLocation()
  const pageTitle = routeTitles[location.pathname] ?? 'AgroAlerta'
  const immersiveMap = location.pathname === '/mapa'

  useEffect(() => {
    axios.get('/api/v1/health')
      .then(() => setApiStatus('online'))
      .catch(() => setApiStatus('offline'))
  }, [])

  return (
    <div className="min-h-screen bg-app">
      {open && (
        <button
          className="fixed inset-0 z-30 bg-content/40 lg:hidden"
          onClick={() => setOpen(false)}
          aria-label="Cerrar menú de navegación"
        />
      )}

      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-sidebar flex-col border-r border-white/10 bg-primary text-white shadow-elevated transition-all duration-200 lg:shadow-none ${
          open ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        } ${collapsed ? 'lg:w-sidebar-collapsed' : 'lg:w-sidebar'}`}
      >
        <div className="flex h-header shrink-0 items-center gap-3 border-b border-white/10 px-4">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control bg-white/10 text-primary-soft">
            <Sprout className="h-5 w-5" strokeWidth={1.8} />
          </div>
          <div className={`min-w-0 ${collapsed ? 'lg:hidden' : ''}`}>
            <p className="truncate text-sm font-bold tracking-[0.12em]">AGROALERTA</p>
            <p className="mt-0.5 text-xs text-primary-soft/80">Ayacucho · Perú</p>
          </div>
          <button
            className="ml-auto rounded-control p-2 text-white/80 transition hover:bg-white/10 hover:text-white lg:hidden"
            onClick={() => setOpen(false)}
            aria-label="Cerrar menú"
          >
            <X className="h-4 w-4" />
          </button>
          <button
            className="ml-auto hidden rounded-control p-2 text-white/80 transition hover:bg-white/10 hover:text-white lg:inline-flex"
            onClick={() => setCollapsed(!collapsed)}
            aria-label={collapsed ? 'Expandir menú' : 'Contraer menú'}
            title={collapsed ? 'Expandir menú' : 'Contraer menú'}
          >
            {collapsed
              ? <ChevronRight className="h-4 w-4" />
              : <ChevronLeft className="h-4 w-4" />}
          </button>
        </div>

        <nav aria-label="Navegación principal" className="flex-1 space-y-5 overflow-y-auto px-3 py-5">
          {navigation.map(({ section, links }) => (
            <section key={section}>
              <h2 className={`mb-2 px-3 text-[10px] font-semibold uppercase tracking-[0.16em] text-white/50 ${collapsed ? 'lg:hidden' : ''}`}>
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
                      `relative flex min-h-10 items-center gap-3 rounded-control px-3 py-2 text-sm transition-colors ${
                        collapsed ? 'lg:justify-center lg:px-0' : ''
                      } ${
                        isActive
                          ? 'bg-primary-soft font-semibold text-primary before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-badge before:bg-accent'
                          : 'text-white/75 hover:bg-white/10 hover:text-white'
                      }`
                    }
                  >
                    <Icon aria-hidden="true" className="h-[18px] w-[18px] shrink-0" strokeWidth={1.8} />
                    <span className={collapsed ? 'lg:hidden' : ''}>{label}</span>
                  </NavLink>
                ))}
              </div>
            </section>
          ))}
        </nav>

        <div className={`border-t border-white/10 px-4 py-4 ${collapsed ? 'lg:px-2' : ''}`}>
          <div className={`flex items-center gap-2 text-xs text-white/65 ${collapsed ? 'lg:justify-center' : ''}`}>
            <Activity className="h-4 w-4 shrink-0" strokeWidth={1.8} />
            <span className={collapsed ? 'lg:hidden' : ''}>Plataforma agroclimática</span>
          </div>
        </div>
      </aside>

      <div className={`min-h-screen transition-[padding] duration-200 ${collapsed ? 'lg:pl-sidebar-collapsed' : 'lg:pl-sidebar'}`}>
        <header className="sticky top-0 z-20 border-b border-border bg-surface/95 backdrop-blur">
          <div className="flex min-h-header flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 sm:px-6 xl:px-8">
            <button
              className="rounded-control p-2 text-secondary transition hover:bg-app lg:hidden"
              onClick={() => setOpen(true)}
              aria-label="Abrir menú de navegación"
            >
              <Menu className="h-5 w-5" strokeWidth={1.8} />
            </button>

            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                AgroAlerta <span className="px-1 text-subtle">/</span> {pageTitle}
              </p>
              <h2 className="mt-0.5 truncate text-sm font-semibold text-content">{pageTitle}</h2>
            </div>

            <div className="hidden items-center gap-2 xl:flex">
              <label className="sr-only" htmlFor="region-filter">Zona de consulta</label>
              <select id="region-filter" disabled className="h-9 rounded-control border border-border bg-app px-3 text-xs font-medium text-secondary disabled:cursor-not-allowed disabled:opacity-80" title="El filtro estará disponible al conectar los datos regionales">
                <option>Ayacucho · región</option>
              </select>
              <label className="sr-only" htmlFor="period-filter">Rango de fechas</label>
              <select id="period-filter" disabled className="h-9 rounded-control border border-border bg-app px-3 text-xs font-medium text-secondary disabled:cursor-not-allowed disabled:opacity-80" title="El filtro estará disponible al conectar las series temporales">
                <option>Últimos 7 días</option>
              </select>
            </div>

            <div className="ml-auto flex items-center gap-2 sm:gap-3">
              <div className="flex items-center gap-2 rounded-badge border border-border bg-surface px-3 py-1.5 text-xs text-secondary shadow-panel">
                <span className={`h-2 w-2 rounded-badge ${apiStatus === 'online' ? 'bg-success' : apiStatus === 'offline' ? 'bg-danger' : 'bg-watch'}`} />
                <span className="hidden sm:inline">
                  API {apiStatus === 'online' ? 'conectada' : apiStatus === 'offline' ? 'desconectada' : 'verificando'}
                </span>
                <span className="sm:hidden" aria-label={`API ${apiStatus === 'online' ? 'conectada' : apiStatus === 'offline' ? 'desconectada' : 'verificando'}`}>
                  API
                </span>
              </div>
              <button
                type="button"
                className="relative rounded-control border border-border p-2 text-secondary transition hover:bg-app"
                aria-label="Notificaciones"
                title="Notificaciones"
              >
                <Bell className="h-[18px] w-[18px]" strokeWidth={1.8} />
              </button>
              <div className="flex h-9 w-9 items-center justify-center rounded-badge bg-primary-soft text-xs font-bold text-primary" aria-label="Perfil de AgroAlerta">
                AA
              </div>
            </div>
          </div>
        </header>

        <main className={immersiveMap
          ? 'h-[calc(100vh-4.5rem)] w-full max-w-none overflow-hidden p-0'
          : 'mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:py-8 xl:px-8'}
        >
          <Outlet />
        </main>
      </div>
    </div>
  )
}
