import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import Dashboard from './pages/Dashboard'
import Climate from './pages/Climate'
import ModulePlaceholder from './pages/ModulePlaceholder'
import AppLayout from './layouts/AppLayout'

const Mapa = lazy(() => import('./pages/Mapa'))

const modules = [
  ['clima', 'Monitoreo climático'],
  ['mapa', 'Mapa agrícola'],
  ['alertas', 'Alertas agroclimáticas'],
  ['predictivo', 'Modelo predictivo'],
  ['prescriptivo', 'Modelo prescriptivo'],
  ['datasets', 'Gestión de datasets'],
  ['agricultura', 'Gestión agrícola'],
  ['reportes', 'Reportes'],
]

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<AppLayout />}>
          <Route path="/" element={<Navigate to="/dashboard" replace />} />
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/clima" element={<Climate />} />
          <Route
            path="/mapa"
            element={
              <Suspense fallback={<div className="p-6 text-sm text-secondary">Cargando visor geoespacial...</div>}>
                <Mapa />
              </Suspense>
            }
          />
          <Route path="/prediccion" element={<ModulePlaceholder title="Modelo predictivo" />} />
          {modules.filter(([path]) => path !== 'clima' && path !== 'mapa').map(([path, title]) => (
            <Route
              key={path}
              path={`/${path}`}
              element={<ModulePlaceholder title={title} />}
            />
          ))}
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  )
}
