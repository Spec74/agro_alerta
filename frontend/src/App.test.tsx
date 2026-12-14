import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { AuthProvider } from './lib/auth'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Dashboard from './pages/Dashboard'
import Welcome from './pages/Welcome'
import MyField from './pages/MyField'
import Glossary from './pages/Glossary'
import { SectionTabs, sectionFor } from './components/SectionTabs'
import Climate from './pages/Climate'
import ModulePlaceholder from './pages/ModulePlaceholder'
import { intelligenceApi } from './services/intelligenceApi'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const dashboardResponse = {
  fecha_actualizacion: '2026-11-29',
  kpis: {
    estaciones_monitoreadas: 5,
    distritos_cubiertos: 115,
    registros_observados_omm: 17925,
    completitud_global_pct: 89.95,
    alertas_activas_count: 0,
    precision_modelo_24h_auc: 0.956,
  },
  serie_regional_14d: [],
  ultimas_alertas: [
    {
      estacion_id: '000664',
      estacion_nombre: 'Wayllapampa',
      provincia: 'HUAMANGA',
      distrito: 'PACAYCASA',
      altitud_msnm: 2470,
      fecha_emision: '2026-11-29',
      fenomeno: 'HELADA',
      probabilidad_24h_pct: 5,
      tmin_pronosticada_24h_c: 8.7,
      nivel_riesgo: 'BAJO' as const,
    },
  ],
}

const modelMetricsResponse = {
  modelo_heladas: {
    estandar_verificacion: 'Validación temporal ciega (2024-2026)',
    horizontes: {
      h1: { ganador: 'Extra Trees Calibrado', mae_tmin_c: 1.18, rmse_tmin_c: 1.54, roc_auc_helada: 0.948 },
      h2: { ganador: 'Extra Trees Calibrado', mae_tmin_c: 1.42, rmse_tmin_c: 1.85 },
      h3: { ganador: 'Extra Trees Calibrado', mae_tmin_c: 1.61, rmse_tmin_c: 2.09 },
    },
  },
  modelo_riesgo_campana: {
    estandar_verificacion: 'Leave-One-Campaign-Out (LOCO)',
    ganador: 'Random Forest Calibrado',
    roc_auc_loco: 0.842,
    pod_recall: 0.815,
    brier_score: 0.148,
  },
}

describe('Bienvenida', () => {
  it('presenta el proyecto y enlaza a los módulos principales', () => {
    render(
      <MemoryRouter>
        <AuthProvider><Welcome /></AuthProvider>
      </MemoryRouter>,
    )

    expect(screen.getByRole('heading', { name: /El clima cambia/ })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Registrar mis parcelas' })).toHaveAttribute('href', '/cuenta')
    expect(screen.getByRole('link', { name: 'Helada y lluvia en mi chacra' })).toHaveAttribute('href', '/mi-campo')
    expect(screen.getByRole('link', { name: 'Alertas para mis parcelas' })).toHaveAttribute('href', '/mis-parcelas')
    expect(screen.getByRole('link', { name: 'Cuándo sembrar' })).toHaveAttribute('href', '/siembra')
  })
})

describe('Dashboard', () => {
  it('muestra KPIs respaldados por la respuesta del backend', async () => {
    vi.spyOn(intelligenceApi, 'getDashboard').mockResolvedValueOnce(dashboardResponse)
    vi.spyOn(intelligenceApi, 'getMetricasModelos').mockResolvedValueOnce(modelMetricsResponse)
    vi.spyOn(intelligenceApi, 'getSyncStatus').mockResolvedValueOnce({
      fecha_maxima_bd: '2026-11-29',
      ultima_sincronizacion_exitosa: '2026-11-29 07:30:00',
      proxima_ejecucion: '2026-11-30 07:30:00',
      total_registros_bd: 17925,
      error_bd: null,
    })
    vi.spyOn(intelligenceApi, 'getDatasets').mockResolvedValueOnce([{
      fuente: 'OPEN_METEO_FALLBACK',
      fuentes_por_estacion: { SENAMHI_HISTORICO: 10, OPEN_METEO_FALLBACK: 2 },
      origen_datos: 'DB',
      estacion_id: '000664',
      nombre: 'Wayllapampa',
      altitud_msnm: 2470,
      fecha_inicio: '2026-01-01',
      fecha_fin: '2026-11-29',
      total_dias_calendario: 333,
      dias_validos_omm: 332,
      completitud_pct: 99.7,
      estandar_qc: 'WMO-No. 488',
    }])

    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    )

    expect(await screen.findByText('Completitud OMM')).toBeInTheDocument()
    expect(screen.getByText('Cobertura en 115 distritos agrícolas')).toBeInTheDocument()
    expect(screen.getByText('89.95')).toBeInTheDocument()
    expect(screen.getByText('17,925 registros diarios válidos')).toBeInTheDocument()
    expect(screen.getByText('ROC-AUC modelo +24h')).toBeInTheDocument()
    expect(screen.getByText('95.6')).toBeInTheDocument()
    expect(screen.getByText('Fuente: SENAMHI · histórico · Open-Meteo · respaldo')).toBeInTheDocument()
    // El panel de estado refleja datos consultados, no etiquetas fijas.
    expect(screen.getByText('Error del modelo (validación out-of-time)')).toBeInTheDocument()
    expect(await screen.findByText('Medido')).toBeInTheDocument()
    expect(screen.getByText('MAE +24 h: ±1.18 °C · ROC-AUC heladas: 0.948')).toBeInTheDocument()
    expect(await screen.findByText(/Última observación: 2026-11-29/)).toBeInTheDocument()
    expect(screen.queryByText('Operativo')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Temperatura regional, últimos 14 días' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 3, name: 'Sin datos regionales recientes' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Vigilancia de heladas (+24h)' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Estado de modelos y canalizaciones' })).toBeInTheDocument()
    expect(screen.getAllByText('Wayllapampa')).toHaveLength(1)
    expect(screen.getByText('Tmin estimada: 8.7 °C')).toBeInTheDocument()
    expect(screen.getAllByText('PACAYCASA · HUAMANGA')).toHaveLength(1)
    const stationAlert = screen.getByText('Wayllapampa').closest('.alert-station-card')
    expect(stationAlert?.textContent).toContain('BAJO')
    expect(stationAlert?.textContent).toContain('8.7 °C')
    expect(stationAlert?.textContent).toContain('5%')
    expect(screen.queryByRole('img', {
      name: 'Gráfico comparativo de probabilidad de helada a 24 horas por estación',
    })).not.toBeInTheDocument()
    expect(screen.queryByText('Observaciones válidas')).not.toBeInTheDocument()
  })

  it('muestra un error recuperable si la API no responde', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(intelligenceApi, 'getDashboard')
      .mockRejectedValueOnce(new Error('API unavailable'))
      .mockResolvedValueOnce(dashboardResponse)
    vi.spyOn(intelligenceApi, 'getMetricasModelos').mockResolvedValue(modelMetricsResponse)
    vi.spyOn(intelligenceApi, 'getDatasets').mockResolvedValue([])

    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByText('Completitud OMM')).toBeInTheDocument()
  })
})

describe('Climate', () => {
  it('muestra observaciones recibidas de la API', async () => {
    vi.spyOn(intelligenceApi, 'getMonitoreo').mockResolvedValueOnce({
      estacion: {
        estacion_id: '000665',
        nombre: 'Los Morochucos',
        provincia: 'CANGALLO',
        distrito: 'LOS MOROCHUCOS',
        altitud: 3330,
        lat: -13.551,
        lon: -74.195,
      },
      resumen_periodo: {
        tmin_minima_c: 4.2,
        tmax_maxima_c: 21.3,
        pp_acumulada_mm: 12.5,
        dias_helada_0c: 0,
        dias_helada_agro_2c: 0,
      },
      serie_diaria: [
        { fecha: '2026-11-29', tmin_c: 4.2, tmax_c: 21.3, pp_mm: 0, hr_pct: 55 },
      ],
      indices_mensuales: [],
    })

    render(
      <MemoryRouter>
        <Climate />
      </MemoryRouter>,
    )

    expect(await screen.findByText('Tmin Mínima del Periodo')).toBeInTheDocument()
    expect(screen.getByRole('row', { name: /2026-11-29/ })).toHaveTextContent('4.2')
    expect(screen.getByRole('meter', { name: 'Humedad relativa 2026-11-29' })).toHaveAttribute('aria-valuenow', '55')
    expect(screen.getByRole('meter', { name: 'Precipitación diaria 2026-11-29' })).toHaveAttribute('aria-valuenow', '0')
  })
})

describe('Módulos técnicos', () => {
  it('renderiza Fuentes y calidad, Cultivos y pérdidas y Boletín', () => {
    const pending = () => new Promise<never>(() => {})
    vi.spyOn(intelligenceApi, 'getGestionAgricola').mockImplementation(pending)
    vi.spyOn(intelligenceApi, 'getDatasets').mockImplementation(pending)
    vi.spyOn(intelligenceApi, 'getSyncStatus').mockImplementation(pending)
    vi.spyOn(intelligenceApi, 'getDashboard').mockImplementation(pending)
    vi.spyOn(intelligenceApi, 'getForecastLocations').mockImplementation(pending)
    vi.spyOn(intelligenceApi, 'getSeasonalOutlook').mockImplementation(pending)
    vi.spyOn(intelligenceApi, 'getClimatology').mockImplementation(pending)

    const titles: Array<[string, string]> = [
      ['Gestión de datasets', 'Fuentes y calidad'],
      ['Gestión agrícola', 'Cultivos y pérdidas'],
      ['Reportes', 'Boletín e informes'],
    ]
    for (const [title, heading] of titles) {
      render(<MemoryRouter><AuthProvider><ModulePlaceholder title={title} /></AuthProvider></MemoryRouter>)
      expect(screen.getByRole('heading', { level: 1, name: heading })).toBeInTheDocument()
      cleanup()
    }
  })
})

describe('Secciones con pestañas', () => {
  it('agrupa las páginas técnicas bajo Datos y métodos con pestañas y glosario', () => {
    expect(sectionFor('/clima')?.name).toBe('Datos y métodos')
    expect(sectionFor('/metodos/glosario')?.name).toBe('Datos y métodos')
    expect(sectionFor('/pronostico')?.name).toBe('Pronóstico y mapa')
    expect(sectionFor('/mi-campo')).toBeUndefined()

    render(<MemoryRouter initialEntries={['/metodos/glosario']}><SectionTabs group={sectionFor('/metodos/glosario')!} /><Glossary /></MemoryRouter>)
    expect(screen.getByRole('navigation', { name: 'Datos y métodos' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Glosario' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('heading', { level: 1, name: 'Glosario' })).toBeInTheDocument()
    expect(screen.getByText('ROC-AUC')).toBeInTheDocument()
  })
})

describe('Mi campo', () => {
  it('resume helada y lluvia de la semana con palabra y número', async () => {
    const day = (fecha: string, nivel: string, prob: number) => ({
      fecha, modelos: 5, helada_nivel: nivel, helada_prob: prob, tmin_p50: -1.5, tmin_p10: -3,
      lluvia_prob: 70, lluvia_mm: 3, lluvia_fuerte_prob: 5,
    })
    vi.spyOn(intelligenceApi, 'getForecastLocations').mockResolvedValue([
      { tipo: 'DISTRITO', id: '050108', nombre: 'QUINUA', provincia: 'HUAMANGA', lat: -13.05, lon: -74.14, altitudes_m: { mediana: 3300, fondo_valle: 3000, ladera_media: 3600 } },
    ])
    vi.spyOn(intelligenceApi, 'getRegionalForecast').mockResolvedValue({
      generado_utc: 'x', fechas: ['2026-07-10'], sin_datos: [], fuente: 'prueba',
      ubicaciones: { '050108': {
        id: '050108', tipo: 'DISTRITO', nombre: 'QUINUA', provincia: 'HUAMANGA', lat: -13.05, lon: -74.14, altitud_m: 3300,
        estacion_referencia: '000664',
        dias: [day('2026-07-10', 'BAJO', 5), day('2026-07-11', 'ALTO', 72)],
        acumulados: [{ desde: '2026-07-10', hasta: '2026-07-16', mm_p10: 1, mm_p50: 4, mm_p90: 9, prob_ge_20mm_pct: 0 }],
      } },
    })
    vi.spyOn(intelligenceApi, 'getPrediccionIntegral').mockImplementation(() => new Promise<never>(() => {}))
    vi.spyOn(intelligenceApi, 'getClimatology').mockImplementation(() => new Promise<never>(() => {}))
    window.localStorage.setItem('agroalerta.micampo', JSON.stringify({ tipo: 'distrito', id: '050108', cultivo: 'PAPA', siembra: null }))

    render(<MemoryRouter><AuthProvider><MyField /></AuthProvider></MemoryRouter>)

    expect(await screen.findByText(/Helada el sábado, 11 jul.*probable \(72 %\)/)).toBeInTheDocument()
    expect(screen.getByText(/Lluvia esperada esta semana: 4 mm/)).toBeInTheDocument()
    window.localStorage.removeItem('agroalerta.micampo')
  })
})
