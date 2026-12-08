import axios from "axios";

const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || "http://localhost:8000/api/v1",
  timeout: 20000,
});

export interface HealthResponse {
  status: "ok";
  service: string;
  ml_engine_loaded: boolean;
  estaciones_activas: number;
  registros_diarios_bd: number;
  scheduler_diario: string;
}

export interface HorizonteHelada {
  probabilidad_helada_pct: number;
  tmin_estimada_c: number;
  nivel_riesgo: "BAJO" | "MODERADO" | "ALTO";
  modelo: string;
}

export interface PrediccionIntegralResponse {
  ubicacion: {
    provincia: string;
    distrito: string;
    estacion_referencia: string;
    estacion_id: string;
    altitud_msnm: number;
    fecha_base: string;
    modo_simulacion?: boolean;
  };
  pronostico_heladas: {
    "+1d": HorizonteHelada;
    "+2d": HorizonteHelada;
    "+3d": HorizonteHelada;
  };
  riesgo_campana: {
    campana_evaluada: string;
    probabilidad_perdida_pct: number;
    nivel_riesgo: "BAJO" | "MODERADO" | "ALTO";
    indicadores_fenologicos: {
      dias_helada_sep_abr: number;
      tmin_absoluta_c: number;
      dias_secos_consecutivos: number;
      spi3_minimo: number;
    };
  };
  recomendaciones: {
    cultivo: string;
    etapas_criticas: string[];
    umbral_helada_c: number;
    acciones: Array<{ amenaza: string; recomendacion: string }>;
  };
}

export interface MapTimelineStep {
  index: number;
  fecha: string;
  etiqueta: string;
  es_pronostico: boolean;
  mae_c: number | null;
}

export interface MapTimeSeriesPoint {
  tmin_c: number | null;
  tmax_c: number | null;
  pp_mm: number | null;
  hr_pct: number | null;
  prob_helada_pct: number | null;
}

export interface MapStation {
  estacion_id: string;
  nombre: string;
  provincia: string;
  distrito: string;
  lat: number;
  lon: number;
  altitud: number;
  altitud_msnm: number;
  fecha_obs: string | null;
  tmin_actual_c: number | null;
  tmax_actual_c: number | null;
  amplitud_termica_c: number | null;
  pp_24h_mm: number | null;
  hr_actual_pct: number | null;
  vpd_actual_kpa: number | null;
  spi3: number | null;
  dias_secos_consecutivos: number;
  dias_helada_mes: number;
  nivel_riesgo_actual: "BAJO" | "MODERADO" | "ALTO";
  probabilidad_helada_24h_pct: number;
  tmin_pronosticada_24h_c: number | null;
  serie_10d: MapTimeSeriesPoint[];
  pronostico: Record<"+1d" | "+2d" | "+3d", Omit<HorizonteHelada, "modelo" | "tmin_estimada_c"> & {
    tmin_estimada_c: number | null;
  }>;
}

export interface MapDistrict {
  ubigeo: string | null;
  provincia_norm: string;
  distrito_norm: string;
  centroide_lat: number | null;
  centroide_lon: number | null;
  estacion_id: string | null;
  estacion_nombre: string | null;
  estacion_altitud_msnm: number | null;
  altitud_referencia_msnm: number | null;
  distancia_estacion_km: number | null;
  delta_termico_c: number;
  temperatura_ajustada_por_altitud: boolean;
  fecha_obs: string | null;
  tmin_actual_c: number | null;
  tmax_actual_c: number | null;
  amplitud_termica_c: number | null;
  pp_24h_mm: number | null;
  hr_actual_pct: number | null;
  vpd_actual_kpa: number | null;
  spi3: number | null;
  dias_secos_consecutivos: number;
  nivel_estres_hidrico: "NORMAL" | "LEVE" | "MODERADO" | "SEVERO";
  riesgo_radiativo: "BAJO" | "MODERADO" | "ALTO";
  riesgo_radiativo_explicacion: string;
  probabilidad_helada_24h_pct: number;
  tmin_pronosticada_24h_c: number | null;
  probabilidad_helada_48h_pct: number;
  tmin_pronosticada_48h_c: number | null;
  probabilidad_helada_72h_pct: number;
  tmin_pronosticada_72h_c: number | null;
  nivel_riesgo_actual: "BAJO" | "MODERADO" | "ALTO";
  sup_sembrada_prom_ha: number;
  pct_perdida_prom: number;
  prob_riesgo_campana: number;
  sup_en_riesgo_ha: number;
  datos_dra_disponibles: boolean;
  cap_evento: string;
  cap_severidad: "Extreme" | "Severe" | "Moderate" | "Minor";
  cap_urgencia: "Immediate" | "Expected" | "Future";
  cap_certeza: "Observed" | "Likely" | "Possible";
  etapa_fenologica_actual: string;
  alerta_fogasa_sac: boolean;
  cultivos_vulnerables: string[];
  cultivos_vulnerables_detalle: Array<{
    cultivo: string;
    umbral_critico_c: number;
  }>;
  accion_recomendada: string;
  protocolo_finca: Array<{
    ventana: "24-48h antes" | "6-12h antes (noche)" | "Post-evento / Manejo de humedad";
    accion: string;
  }>;
}

export interface MapResponse {
  estaciones: MapStation[];
  distritos_riesgo: MapDistrict[];
  timeline_steps: MapTimelineStep[];
  resumen_regional: {
    distritos_alto: number;
    distritos_moderado: number;
    distritos_bajo: number;
    total_distritos: number;
    distritos_con_datos_dra: number;
    distritos_sin_datos_dra: number;
    sup_sembrada_total_ha: number;
    sup_en_riesgo_total_ha: number;
    sup_sembrada_expuesta_ha: number;
    emitido_en: string;
  };
}

export interface ModelMetricsResponse {
  modelo_heladas: {
    estandar_verificacion: string;
    horizontes: Record<"h1" | "h2" | "h3", {
      ganador: string;
      mae_tmin_c: number;
      rmse_tmin_c: number;
    }>;
  };
  modelo_riesgo_campana: {
    estandar_verificacion: string;
    ganador: string;
    roc_auc_loco: number;
    pod_recall: number;
    brier_score: number;
  };
}

export interface DatasetSummary {
  fuente: string
  fuentes_por_estacion: Record<string, number>
  origen_datos: string
  estacion_id: string
  nombre: string
  altitud_msnm: number
  fecha_inicio: string
  fecha_fin: string
  total_dias_calendario: number
  dias_validos_omm: number
  completitud_pct: number
  estandar_qc: string
}

export function formatObservationSource(source: string): string {
  const labels: Record<string, string> = {
    SENAMHI_REAL: 'SENAMHI · observado',
    SENAMHI_HISTORICO: 'SENAMHI · histórico',
    OPEN_METEO_FALLBACK: 'Open-Meteo · respaldo',
  }
  return labels[source] ?? source
}

export const intelligenceApi = {
  getHealth: () => api.get<HealthResponse>("/health", { timeout: 5000 }).then((r) => r.data),
  getDashboard: () => api.get("/dashboard").then((r) => r.data),
  getMonitoreo: (estacionId: string, dias = 30) =>
    api.get(`/monitoreo/${estacionId}`, { params: { dias } }).then((r) => r.data),
  getAlertas: () => api.get("/alertas").then((r) => r.data.alertas),
  getMapa: () => api.get<MapResponse>("/mapa", { timeout: 60000 }).then((r) => r.data),
  getPrediccionIntegral: (params: {
    distrito: string;
    cultivo: string;
    tmin_simulada?: number;
    hr_simulada?: number;
  }) =>
    api
      .get<PrediccionIntegralResponse>("/prediccion/integral", { params })
      .then((r) => r.data),
  getMetricasModelos: () =>
    api.get<ModelMetricsResponse>("/prediccion/metricas").then((r) => r.data),
  getGestionAgricola: (provincia?: string) =>
    api.get("/gestion-agricola", { params: { provincia } }).then((r) => r.data),
  getDatasets: () => api.get<{ datasets: DatasetSummary[] }>("/datasets").then((r) => r.data.datasets),
  getUrlExportarCsv: (estacionId: string) =>
    `${api.defaults.baseURL}/reportes/exportar?estacion_id=${estacionId}`,
  getSyncStatus: () => api.get("/sync-status").then((r) => r.data),
  triggerSync: () => api.post("/sync").then((r) => r.data),
};