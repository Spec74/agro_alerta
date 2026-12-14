import { lazy, Suspense, type ComponentType } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AuthProvider } from './lib/auth'
import AppLayout from './layouts/AppLayout'

const Dashboard = lazy(() => import('./pages/Dashboard'))
const Welcome = lazy(() => import('./pages/Welcome'))
const Climate = lazy(() => import('./pages/Climate'))
const ModulePlaceholder = lazy(() => import('./pages/ModulePlaceholder'))
const RiskMap = lazy(() => import('./pages/RiskMap'))
const MyField = lazy(() => import('./pages/MyField'))
const Glossary = lazy(() => import('./pages/Glossary'))
const Forecast15 = lazy(() => import('./pages/Forecast15'))
const Planting = lazy(() => import('./pages/Planting'))
const Account = lazy(() => import('./pages/Account'))
const AccountLink = lazy(() => import('./pages/AccountLink'))
const MyParcels = lazy(() => import('./pages/MyParcels'))
const Privacy = lazy(() => import('./pages/Privacy'))

function PageSkeleton() {
  return (
    <div className="space-y-4 p-1" aria-busy="true" aria-label="Cargando módulo">
      <div className="h-7 w-48 animate-pulse rounded-lg bg-elevated" />
      <div className="h-4 w-72 max-w-full animate-pulse rounded bg-elevated/80" />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="h-28 animate-pulse rounded-xl border border-white/[0.08] bg-surface" />
        ))}
      </div>
    </div>
  )
}

function lazyElement(Page: ComponentType) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Page />
    </Suspense>
  )
}

const modules = [
  ['clima', 'Monitoreo climático'],
  ['mapa', 'Mapa agrícola'],
  ['datasets', 'Gestión de datasets'],
  ['agricultura', 'Gestión agrícola'],
  ['reportes', 'Reportes'],
]

export default function App() {
  return (
    <AuthProvider>
    <BrowserRouter>
      <Routes>
        <Route element={<AppLayout />}>
          <Route path="/" element={lazyElement(Welcome)} />
          <Route path="/dashboard" element={lazyElement(Dashboard)} />
          <Route path="/clima" element={lazyElement(Climate)} />
          <Route path="/mapa" element={lazyElement(RiskMap)} />
          <Route path="/pronostico" element={lazyElement(Forecast15)} />
          <Route path="/siembra" element={lazyElement(Planting)} />
          <Route path="/mis-parcelas" element={lazyElement(MyParcels)} />
          <Route path="/cuenta" element={lazyElement(Account)} />
          <Route path="/privacidad" element={lazyElement(Privacy)} />
          <Route path="/verificar" element={<Suspense fallback={<PageSkeleton />}><AccountLink mode="verificar" /></Suspense>} />
          <Route path="/restablecer" element={<Suspense fallback={<PageSkeleton />}><AccountLink mode="restablecer" /></Suspense>} />
          <Route path="/baja" element={<Suspense fallback={<PageSkeleton />}><AccountLink mode="baja" /></Suspense>} />
          <Route path="/mi-campo" element={lazyElement(MyField)} />
          <Route path="/metodos/glosario" element={lazyElement(Glossary)} />
          <Route path="/metodos" element={<Navigate to="/dashboard" replace />} />
          {/* Módulos reunidos en Mi campo: las direcciones antiguas siguen funcionando. */}
          {['/alertas', '/predictivo', '/prescriptivo', '/prediccion'].map((path) => (
            <Route key={path} path={path} element={<Navigate to="/mi-campo" replace />} />
          ))}
          {modules.filter(([path]) => path !== 'clima' && path !== 'mapa').map(([path, title]) => (
            <Route
              key={path}
              path={`/${path}`}
              element={
                <Suspense fallback={<PageSkeleton />}>
                  <ModulePlaceholder title={title} />
                </Suspense>
              }
            />
          ))}
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
    </AuthProvider>
  )
}
