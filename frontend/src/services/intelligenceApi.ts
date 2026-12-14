import type { RiskLevel } from "../lib/riskScale";
import { API_BASE_URL } from "../lib/apiBase";
import axios from "axios";

const api = axios.create({
  baseURL: API_BASE_URL,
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
  tmin_p10_c?: number | null;
  tmin_p90_c?: number | null;
  nivel_riesgo: RiskLevel;
  modelo: string;
}

export interface PhenologyRisk {
  cultivo: string;
  fecha_siembra: string;
  gdd_acumulado: number;
  etapa_fenologica: string;
  umbral_alerta_lt10_c: number;
  umbral_severo_lt50_c: number;
  temp_bulbo_humedo_c: number;
  tipo_helada: "SIN_HELADA" | "HELADA_BLANCA" | "HELADA_NEGRA";
  nivel_riesgo_fenologico: RiskLevel;
  perdida_potencial_sin_accion_pct: number;
  perdida_indicativa?: boolean;
  cobertura_datos_pct?: number;
  gdd_confiable?: boolean;
  dias_desde_siembra?: number;
  aviso?: string | null;
}

export interface TopographicHorizonForecast {
  tmin_estimada_c: number | null;
  tmin_idw_altitudinal_c: number | null;
  anomalia_topografica_cad_c: number | null;
  estaciones_idw_utilizadas: number;
  temp_bulbo_humedo_c: number | null;
  tipo_helada: "SIN_HELADA" | "HELADA_BLANCA" | "HELADA_NEGRA" | null;
  fenologia: PhenologyRisk | null;
  humedad_relativa_pronosticada_pct: number | null;
  nubosidad_pronosticada_pct: number | null;
  viento_pronosticado_ms: number | null;
  fuente_variables_fisicas: string | null;
}

export interface TopographicProfile {
  altitud_valle_p10_m?: number | null;
  altitud_ladera_p85_m?: number | null;
  tpi_valle_p10_m?: number | null;
  tpi_2500_m?: number | null;
  cad_valle_p90?: number | null;
  cad_index?: number | null;
  pronostico: Record<"+1d" | "+2d" | "+3d", TopographicHorizonForecast>;
}

export interface PrediccionIntegralResponse {
  modelo_version?: string;
  intervalos_conformales_disponibles?: boolean;
  ubicacion: {
    provincia: string;
    distrito: string;
    estacion_referencia: string;
    estacion_id: string;
    altitud_msnm: number;
    fecha_base: string | null;
    ubigeo?: string | null;
    fecha_siembra?: string | null;
    origen_fecha_siembra?: 'declarada' | 'inicio_lluvias_tipico' | null;
  };
  pronostico_heladas: {
    "+1d": HorizonteHelada;
    "+2d": HorizonteHelada;
    "+3d": HorizonteHelada;
  };
  fisica_andina?: {
    temp_bulbo_humedo_24h_c: number | null;
    hr_referencia_pct: number | null;
    tipo_helada_24h: "SIN_HELADA" | "HELADA_BLANCA" | "HELADA_NEGRA" | null;
    fenologia_gdd: PhenologyRisk | null;
  };
  riesgo_campana: {
    campana_evaluada: string;
    probabilidad_perdida_pct: number | null;
    nivel_riesgo: RiskLevel | null;
    datos_dra_disponibles?: boolean;
    indicadores_fenologicos: {
      dias_helada_sep_abr: number | null;
      tmin_absoluta_c: number | null;
      dias_secos_consecutivos: number | null;
      spi3_minimo: number | null;
    };
  };
  recomendaciones: {
    cultivo: string;
    etapas_criticas: string[];
    umbral_helada_c: number;
    /** Umbral de daño severo de la misma etapa (Tabla 4); null si el cultivo no tiene GDD. */
    umbral_dano_c?: number | null;
    criterio_umbral?: "etapa_actual" | "etapa_mas_sensible" | "referencial";
    etapa_referencia?: string | null;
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
  /** Fuente de la última observación (SENAMHI_REAL, OPEN_METEO_CALIBRATED…). */
  fuente_obs?: string | null;
  /** Fecha del último dato oficial de SENAMHI (real o histórico). */
  fecha_ultimo_dato_senamhi?: string | null;
  tmin_actual_c: number | null;
  tmax_actual_c: number | null;
  amplitud_termica_c: number | null;
  pp_24h_mm: number | null;
  hr_actual_pct: number | null;
  vpd_actual_kpa: number | null;
  spi3: number | null;
  dias_secos_consecutivos: number;
  dias_helada_mes: number;
  nivel_riesgo_actual: RiskLevel;
  probabilidad_helada_24h_pct: number;
  tmin_pronosticada_24h_c: number | null;
  serie_10d: MapTimeSeriesPoint[];
  tpi_500_m?: number | null;
  tpi_2500_m?: number | null;
  cad_index?: number | null;
  modelo_version?: string;
  pronostico: Record<"+1d" | "+2d" | "+3d", Omit<HorizonteHelada, "modelo" | "tmin_estimada_c"> & {
    tmin_estimada_c: number | null;
    temp_bulbo_humedo_c?: number | null;
    tipo_helada?: "SIN_HELADA" | "HELADA_BLANCA" | "HELADA_NEGRA" | null;
    anomalia_topografica_cad_c?: number | null;
    fenologia?: PhenologyRisk | null;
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
  temperatura_ajustada_por_topografia?: boolean;
  tpi_2500_m?: number | null;
  cad_index?: number | null;
  pronostico_topografico?: Record<"+1d" | "+2d" | "+3d", TopographicHorizonForecast>;
  fondo_valle?: TopographicProfile;
  ladera_media?: TopographicProfile;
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
  nivel_riesgo_actual: RiskLevel;
  sup_sembrada_prom_ha: number;
  pct_perdida_prom: number;
  prob_riesgo_campana: number;
  sup_en_riesgo_ha: number;
  datos_dra_disponibles: boolean;
  /** Última campaña con registro DRA para el distrito (p. ej. "2022-23"). */
  ultima_campana_dra?: string | null;
  cap_evento: string;
  cap_severidad: "Extreme" | "Severe" | "Moderate" | "Minor";
  cap_urgencia: "Immediate" | "Expected" | "Future";
  cap_certeza: "Observed" | "Likely" | "Possible";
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
  modelo_version?: string;
  intervalos_conformales_disponibles?: boolean;
  topografia_disponible?: boolean;
  nwp_diagnostico?: string | null;
  estaciones: MapStation[];
  distritos_riesgo: MapDistrict[];
  timeline_steps: MapTimelineStep[];
  resumen_regional: {
    distritos_critico?: number;
    distritos_alto: number;
    distritos_moderado: number;
    distritos_bajo: number;
    total_distritos: number;
    distritos_con_datos_dra: number;
    periodo_dra?: DraPeriod;
    distritos_sin_datos_dra: number;
    sup_sembrada_total_ha: number;
    sup_en_riesgo_total_ha: number;
    sup_sembrada_expuesta_ha: number;
    emitido_en: string;
  };
}

export interface ModelMetricsResponse {
  modelo_heladas: {
    modelo_version?: string;
    intervalos_conformales_disponibles?: boolean;
    estandar_verificacion: string;
    horizontes: Record<"h1" | "h2" | "h3", {
      ganador: string;
      mae_tmin_c: number;
      rmse_tmin_c: number;
      bias_tmin_c?: number | null;
      roc_auc_helada?: number | null;
      cobertura_conformal_80_pct?: number | null;
    }>;
  };
  modelo_riesgo_campana: {
    estandar_verificacion: string;
    ganador: string;
    roc_auc_loco: number | null;
    pod_recall: number | null;
    brier_score: number | null;
    tasa_base_siniestro?: number | null;
    campanas_evaluadas?: string[];
    generado_utc?: string | null;
    disponible?: boolean;
  };
}

export interface AlertItem {
  estacion_id: string;
  estacion_nombre: string;
  provincia: string;
  distrito: string;
  altitud_msnm: number;
  fecha_emision: string;
  fenomeno: string;
  probabilidad_24h_pct: number;
  tmin_pronosticada_24h_c: number;
  tmin_p10_c?: number | null;
  tmin_p90_c?: number | null;
  temp_bulbo_humedo_c?: number | null;
  tipo_helada?: "SIN_HELADA" | "HELADA_BLANCA" | "HELADA_NEGRA" | null;
  nivel_riesgo: RiskLevel;
  cap_severidad?: "Extreme" | "Severe" | "Moderate" | "Minor";
  cap_urgencia?: "Immediate" | "Expected" | "Future";
  cap_certeza?: "Observed" | "Likely" | "Possible" | "Unlikely";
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
    SENAMHI_REAL: 'SENAMHI (observado)',
    SENAMHI_HISTORICO: 'SENAMHI (histórico)',
    OPEN_METEO_CALIBRATED: 'Open-Meteo corregido con SENAMHI',
    OPEN_METEO_FALLBACK: 'Open-Meteo (sin corregir)',
  }
  return labels[source] ?? source
}

export const intelligenceApi = {
  getHealth: () => api.get<HealthResponse>("/health", { timeout: 5000 }).then((r) => r.data),
  getDashboard: () => api.get("/dashboard").then((r) => r.data),
  getMonitoreo: (estacionId: string, dias = 30) =>
    api.get(`/monitoreo/${estacionId}`, { params: { dias } }).then((r) => r.data),
  getAlertas: () => api.get<{ alertas: AlertItem[] }>("/alertas").then((r) => r.data.alertas),
  getAlertasCap: () => api.get("/alertas/cap").then((r) => r.data),
  getUrlExportarCapXml: () => `${api.defaults.baseURL}/alertas/cap?formato=xml`,
  getMapa: () => api.get<MapResponse>("/mapa", { timeout: 60000 }).then((r) => r.data),
  getPrediccionHeladas: (params: {
    cultivo: "papa" | "maiz" | "quinua" | "cebada" | "haba";
    fecha_siembra?: string;
    estacion_id?: string;
  }) => api.get<MapResponse>("/prediccion/heladas", { params, timeout: 60000 }).then((r) => r.data),
  getPrediccionIntegral: (params: {
    distrito?: string;
    ubigeo?: string;
    cultivo: string;
    fecha_siembra?: string | null;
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
  triggerSync: (operatorKey: string) =>
    api.post("/sync", null, { headers: { "X-Sync-Key": operatorKey }, timeout: 600000 }).then((r) => r.data),
  getForecastLocations: () =>
    api.get<{ ubicaciones: ForecastLocation[] }>("/pronostico/15dias/ubicaciones").then((r) => r.data.ubicaciones),
  getForecast15Days: (id: string, escenario: ForecastScenario) =>
    api
      .get<Forecast15DaysResponse>("/pronostico/15dias", { params: { id, escenario }, timeout: 45000 })
      .then((r) => r.data),
  getRegionalForecast: () =>
    api
      .get<RegionalForecast | { estado: "CALCULANDO"; progreso?: { hechos: number; total: number } }>("/pronostico/regional", { timeout: 30000 })
      .then((r) => r.data),
  getSeasonalOutlook: (id: string) =>
    api.get<SeasonalOutlookResponse>("/perspectiva-estacional", { params: { id } }).then((r) => r.data),
  getPlantingAdvice: (id: string, cultivo: string, altitudM?: number | null) =>
    api
      .get<PlantingAdviceResponse>("/asesor-siembra", {
        params: { id, cultivo, ...(altitudM ? { altitud_m: Math.round(altitudM) } : {}) },
      })
      .then((r) => r.data),
  getClimatology: (id: string) =>
    api.get<ClimatologyResponse>("/climatologia", { params: { id } }).then((r) => r.data),
  /** Vista previa (no guarda) de un CSV exportado del portal de estaciones de SENAMHI. */
  previewSenamhiCsv: (csvText: string) =>
    api
      .post<SenamhiCsvImportResponse>("/ingest/senamhi-csv", csvText, {
        params: { confirmar: false },
        headers: { "Content-Type": "text/csv" },
      })
      .then((r) => r.data),
  /** Guarda como SENAMHI_REAL las filas válidas del CSV (requiere la clave de operador). */
  importSenamhiCsv: (csvText: string, operatorKey: string) =>
    api
      .post<SenamhiCsvImportResponse>("/ingest/senamhi-csv", csvText, {
        params: { confirmar: true },
        headers: { "Content-Type": "text/csv", "X-Sync-Key": operatorKey },
      })
      .then((r) => r.data),
};

export interface SenamhiCsvImportResponse {
  modo: "VISTA_PREVIA" | "IMPORTADO";
  formato: "CONVENCIONAL_DIARIA" | "EMA_HORARIA";
  estacion_csv: { nombre?: string; codigo?: string; provincia?: string; distrito?: string; tipo?: string };
  estacion_id: string;
  regla_emparejamiento: string;
  registros_validos: Array<{
    fecha: string;
    tmin_c: number;
    tmax_c: number;
    pp_mm: number;
    hr_pct: number | null;
  }>;
  rechazados: Array<{ fecha: string; motivo: string }>;
  resultado_ingesta: { registros_insertados: number; registros_actualizados: number } | null;
}
/** Periodo y cobertura reales del registro de campañas de la DRA Ayacucho. */
export interface DraPeriod {
  disponible: boolean;
  primera_campana?: string;
  ultima_campana?: string;
  campanas?: number;
  distritos_ultima_campana?: number;
  fuente?: string;
  nota?: string;
}

export type ForecastScenario = "mediana" | "fondo_valle" | "ladera_media";

export interface ForecastLocation {
  tipo: "DISTRITO" | "ESTACION";
  id: string;
  nombre: string;
  provincia: string;
  lat: number | null;
  lon: number | null;
  altitudes_m: Record<ForecastScenario, number | null>;
}

export interface ForecastDay {
  fecha: string;
  miembros: number;
  modelos?: number;
  lluvia: {
    prob_ge_1mm_pct: number | null;
    prob_ge_1mm_sin_calibrar_pct?: number | null;
    prob_ge_10mm_pct: number | null;
    mm_p10: number | null;
    mm_p50: number | null;
    mm_p90: number | null;
  };
  helada: {
    prob_tmin_le_0_pct: number | null;
    prob_tmin_le_m2_pct: number | null;
    tmin_p10_c: number | null;
    tmin_p50_c: number | null;
    tmin_p90_c: number | null;
    nivel_riesgo: RiskLevel;
  };
}

export interface Forecast15DaysResponse {
  ubicacion: ForecastLocation & { escenario: ForecastScenario; altitud_usada_m: number | null };
  dias: ForecastDay[];
  acumulados: Array<{
    desde: string;
    hasta: string;
    mm_p10: number | null;
    mm_p50: number | null;
    mm_p90: number | null;
    prob_ge_20mm_pct: number;
  }>;
  fuente: string;
  modelos: string[];
  generado_utc: string;
  calibracion_local: boolean;
  ajuste_topografico?: boolean;
  nota: string;
}

export interface ClimatologyResponse {
  id: string;
  fuentes: Record<string, string>;
  mensual: Array<{
    mes: number;
    lluvia_mm_p50: number;
    lluvia_mm_p20: number;
    lluvia_mm_p80: number;
    prob_helada_dia_pct: number | null;
    tmin_media_c: number | null;
  }>;
  inicio_lluvias: {
    temporadas: number;
    fecha_p20?: string;
    fecha_p50?: string;
    fecha_p80?: string;
    falso_inicio_pct?: number;
    sin_inicio_pct?: number | null;
    criterio?: string;
  };
  heladas: {
    anios: number;
    ultima_helada_jul_dic_p50: string | null;
    ultima_helada_jul_dic_p80: string | null;
    anios_con_helada_jul_dic_pct: number;
    primera_helada_feb_jun_p20: string | null;
    primera_helada_feb_jun_p50: string | null;
    anios_con_helada_feb_jun_pct: number;
    /** Las heladas son de la estación SENAMHI de referencia, no del distrito (no se extrapolan). */
    referencia?: { id: string; nombre: string; altitud_m: number; es_propia: boolean; altitud_ubicacion_m: number };
  };
}

export type EnsoPhase = "nino" | "nina" | "neutro";

export interface EnsoStatus {
  temporada: string;
  anio: number;
  anomalia_c: number;
  fase: EnsoPhase;
  fase_nombre: string;
  ultimos: Array<{ temporada: string; anio: number; anomalia_c: number }>;
  fuente: string;
}

export interface EnsoRainHistory {
  fase: EnsoPhase;
  fase_nombre: string;
  anios: number;
  mensual: Array<{ mes: number; anios: number; seco_pct: number; normal_pct: number; lluvioso_pct: number }>;
}

export interface Seas5Month {
  anio: number;
  mes: number;
  plazo_meses: number;
  prob_seco_pct: number;
  prob_normal_pct: number;
  prob_lluvioso_pct: number;
  aciertos_pct: number | null;
  rpss: number | null;
  anios_verificados: number;
  util: boolean;
}

export interface Seas5Outlook {
  inicio: string;
  generado_utc: string;
  fuente: string;
  verificacion: string;
  criterio_util: string;
  meses: Seas5Month[];
}

export interface SeasonalOutlookResponse {
  id: string;
  enso: EnsoStatus | null;
  historico: EnsoRainHistory | null;
  modelo: Seas5Outlook | null;
  todas_las_fases: Record<EnsoPhase, EnsoRainHistory | null>;
  terciles: string;
  fuente: string;
}

export interface PlantingDate {
  fecha_siembra: string;
  pasada: boolean;
  lluvias_establecidas_pct: number;
  seco_10d_pct: number;
  lluvia_30d_mm_p50: number;
  anios: number;
  riesgo_agua: string;
  etapa_sensible: string;
  etapa_sensible_inicio: string | null;
  etapa_sensible_fin: string | null;
  madurez: string | null;
  alcanza_madurez: boolean;
  helada_etapa_sensible_pct: number | null;
  riesgo_helada: string | null;
  riesgo: string;
  color: string;
}

export interface PlantingAdviceResponse {
  id: string;
  cultivo: string;
  cultivo_clave: string;
  t_base_c: number;
  altitud_m: number;
  altitud_mediana_distrito_m: number;
  diferencia_altitud_estacion_m: number;
  estacion_referencia: { id: string; nombre: string | null; altitud_m: number };
  temporada: string;
  base_agua: EnsoPhase | "todos";
  fase_enso: EnsoPhase | null;
  fechas: PlantingDate[];
  mejor_ventana: { nivel: string | null; desde: string | null; hasta: string | null; fechas: string[] };
  metodo: string;
  enso: EnsoStatus | null;
}

export interface RegionalDay {
  fecha: string;
  modelos: number | null;
  helada_nivel: string;
  helada_prob: number | null;
  tmin_p50: number | null;
  tmin_p10: number | null;
  lluvia_prob: number | null;
  lluvia_mm: number | null;
  lluvia_fuerte_prob: number | null;
}

export interface RegionalLocation {
  id: string;
  tipo: "DISTRITO" | "ESTACION";
  nombre: string;
  provincia: string | null;
  lat: number | null;
  lon: number | null;
  altitud_m: number | null;
  estacion_referencia: string | null;
  dias: RegionalDay[];
  acumulados: Array<{ desde: string; hasta: string; mm_p10: number | null; mm_p50: number | null; mm_p90: number | null; prob_ge_20mm_pct: number | null }>;
}

export interface RegionalForecast {
  generado_utc: string;
  fechas: string[];
  ubicaciones: Record<string, RegionalLocation>;
  sin_datos: string[];
  fuente: string;
  segundos_calculo?: number;
}
