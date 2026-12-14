import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { AuthProvider } from './lib/auth'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Dashboard from './pages/Dashboard'
import Welcome from './pages/Welcome'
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
    expect(screen.getByRole('link', { name: 'Lluvia y helada a 15 días' })).toHaveAttribute('href', '/pronostico')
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
    expect(screen.getByRole('heading', { name: 'Comportamiento térmico regional (últimos 14 días)' })).toBeInTheDocument()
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

describe('Módulos', () => {
  it('permite identificar y activar un nivel de riesgo de alertas', async () => {
    vi.spyOn(intelligenceApi, 'getAlertas').mockResolvedValueOnce([{
      estacion_id: '000665',
      estacion_nombre: 'Los Morochucos',
      provincia: 'CANGALLO',
      distrito: 'LOS MOROCHUCOS',
      altitud_msnm: 3330,
      fecha_emision: '2026-11-29',
      fenomeno: 'HELADA',
      probabilidad_24h_pct: 68,
      tmin_pronosticada_24h_c: 0.8,
      nivel_riesgo: 'ALTO',
    }])

    render(
      <MemoryRouter>
        <AuthProvider><ModulePlaceholder title="Alertas agroclimáticas" /></AuthProvider>
      </MemoryRouter>,
    )

    const dangerFilter = await screen.findByRole('button', { name: 'Alerta / Alto (1)' })
    expect(screen.getByRole('button', { name: 'Peligro / Crítico (0)' })).toBeInTheDocument()
    expect(dangerFilter).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(dangerFilter)
    expect(dangerFilter).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Estación Los Morochucos (000665)')).toBeInTheDocument()
  })

  it('renderiza una vista para cada módulo configurado', () => {
    const pending = () => new Promise<never>(() => {})
    vi.spyOn(intelligenceApi, 'getGestionAgricola').mockImplementation(pending)
    vi.spyOn(intelligenceApi, 'getMetricasModelos').mockResolvedValue(modelMetricsResponse)
    vi.spyOn(intelligenceApi, 'getPrediccionIntegral')
      .mockImplementation(pending)
    vi.spyOn(intelligenceApi, 'getMapa').mockImplementation(pending)
    vi.spyOn(intelligenceApi, 'getAlertas').mockImplementation(pending)
    vi.spyOn(intelligenceApi, 'getDatasets').mockImplementation(pending)
    vi.spyOn(intelligenceApi, 'getSyncStatus').mockImplementation(pending)
    vi.spyOn(intelligenceApi, 'getDashboard').mockImplementation(pending)
    vi.spyOn(intelligenceApi, 'getForecastLocations').mockImplementation(pending)
    vi.spyOn(intelligenceApi, 'getSeasonalOutlook').mockImplementation(pending)
    vi.spyOn(intelligenceApi, 'getClimatology').mockImplementation(pending)

    const titles: Array<[string, string]> = [
      ['Alertas agroclimáticas', 'Alertas agroclimáticas'],
      ['Modelo predictivo', 'Predicción de heladas'],
      ['Modelo prescriptivo', 'Recomendaciones'],
      ['Gestión de datasets', 'Gestión de datasets'],
      ['Gestión agrícola', 'Gestión agrícola'],
      ['Reportes', 'Reportes'],
    ]

    for (const [title, heading] of titles) {
      render(
        <MemoryRouter>
          <AuthProvider><ModulePlaceholder title={title} /></AuthProvider>
        </MemoryRouter>,
      )

      expect(screen.getByRole('heading', { level: 1, name: heading })).toBeInTheDocument()
      cleanup()
    }
  })

  it('preselecciona el distrito indicado en la URL del módulo predictivo', async () => {
    vi.spyOn(intelligenceApi, 'getGestionAgricola').mockResolvedValue({
      catalogo_distritos: [{ provincia_norm: 'HUAMANGA', distrito_norm: 'QUINUA' }],
    })
    vi.spyOn(intelligenceApi, 'getMetricasModelos').mockResolvedValue(modelMetricsResponse)
    const predictionRequest = vi.spyOn(intelligenceApi, 'getPrediccionIntegral')
      .mockImplementation(() => new Promise<never>(() => {}))

    render(
      <MemoryRouter initialEntries={['/prediccion?distrito=QUINUA']}>
        <AuthProvider><ModulePlaceholder title="Modelo predictivo" /></AuthProvider>
      </MemoryRouter>,
    )

    await waitFor(() => {
      expect(predictionRequest).toHaveBeenCalledWith(
        expect.objectContaining({ distrito: 'QUINUA' }),
      )
    })

    fireEvent.change(screen.getByRole('combobox', { name: 'Cultivo' }), {
      target: { value: 'QUINUA' },
    })

    expect(screen.getByRole('region', { name: 'Ficha del cultivo Quinua' })).toBeInTheDocument()
    expect(screen.getByText('Grano andino · Ayacucho')).toBeInTheDocument()
    await waitFor(() => {
      expect(predictionRequest).toHaveBeenLastCalledWith(
        expect.objectContaining({ distrito: 'QUINUA', cultivo: 'QUINUA' }),
      )
    })
  })

  it('Prescripción conserva el distrito de la URL y consulta el cultivo elegido', async () => {
    vi.spyOn(intelligenceApi, 'getGestionAgricola').mockResolvedValue({
      catalogo_distritos: [{ provincia_norm: 'HUAMANGA', distrito_norm: 'CHIARA' }],
    })
    const request = vi.spyOn(intelligenceApi, 'getPrediccionIntegral').mockImplementation(() => new Promise<never>(() => {}))

    const { getByRole } = render(
      <MemoryRouter initialEntries={['/prescriptivo?distrito=CHIARA']}>
        <AuthProvider><ModulePlaceholder title="Modelo prescriptivo" /></AuthProvider>
      </MemoryRouter>,
    )

    expect(getByRole('heading', { name: 'Distrito y cultivo' })).toBeInTheDocument()
    fireEvent.change(getByRole('combobox', { name: 'Cultivo' }), { target: { value: 'HABA' } })
    await waitFor(() => {
      expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ distrito: 'CHIARA', cultivo: 'HABA' }))
    })
  })
})
