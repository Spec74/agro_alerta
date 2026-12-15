import { API_BASE_URL } from "../lib/apiBase";
import axios, { AxiosError } from "axios";

const SESSION_KEY = "agroalerta.sesion";

export interface SessionData {
  token: string;
  expiresAt: number;
}

export function readSession(): SessionData | null {
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as SessionData;
    if (!value.token || value.expiresAt < Date.now()) {
      window.localStorage.removeItem(SESSION_KEY);
      return null;
    }
    return value;
  } catch {
    return null;
  }
}

export function saveSession(token: string, hours: number) {
  window.localStorage.setItem(SESSION_KEY, JSON.stringify({ token, expiresAt: Date.now() + hours * 3_600_000 }));
}

export function clearSession() {
  window.localStorage.removeItem(SESSION_KEY);
}

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 30000,
});

api.interceptors.request.use((config) => {
  const session = readSession();
  if (session) config.headers.Authorization = `Bearer ${session.token}`;
  return config;
});

/** Mensaje legible de un error de la API (detail de FastAPI o validación 422). */
export function apiErrorMessage(error: unknown, fallback = "No se pudo completar la operación.") {
  const err = error as AxiosError<{ detail?: unknown }>;
  const detail = err.response?.data?.detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail) && detail.length) {
    const first = detail[0] as { msg?: string };
    return (first.msg || fallback).replace(/^Value error, /, "");
  }
  if (err.code === "ECONNABORTED" || !err.response) return "Sin conexión con el servidor. Inténtalo de nuevo.";
  return fallback;
}

export type AlertLevel = "MODERADO" | "ALTO" | "CRITICO";

export interface AccountUser {
  id: string;
  email: string;
  nombre: string;
  telefono: string | null;
  email_verificado: boolean;
  acepta_alertas: boolean;
  notificar_email: boolean;
  notificar_sms: boolean;
  nivel_minimo: AlertLevel;
  creado_en: string;
  sms_disponible: boolean;
}

export interface SessionResponse {
  token: string;
  expira_en_horas: number;
  usuario: AccountUser;
}

export interface AccountsStatus {
  registro_disponible: boolean;
  correo_disponible: boolean;
  sms_disponible: boolean;
  version_consentimiento: string;
  cultivos: Array<{ id: string; nombre: string }>;
}

export interface Parcel {
  id: string;
  nombre: string;
  cultivo: string;
  cultivo_nombre: string;
  fecha_siembra: string | null;
  lat: number;
  lon: number;
  precision_m: number | null;
  origen_ubicacion: "gps" | "mapa" | "manual" | "contorno";
  altitud_m: number;
  origen_altitud: string;
  ubigeo: string | null;
  distrito: string | null;
  area_ha: number | null;
  origen_area: "contorno" | "declarada" | null;
  contorno: Array<[number, number]> | null;
  activa: boolean;
  actualizado_en: string;
}

export interface LocationInput {
  lat: number;
  lon: number;
  precision_m: number | null;
  origen_ubicacion: "gps" | "mapa" | "manual" | "contorno";
  contorno: Array<[number, number]> | null;
  altitud_m: number | null;
  area_ha: number | null;
}

export interface ParcelInput extends LocationInput {
  nombre: string;
  cultivo: string;
  fecha_siembra: string | null;
}

export interface PlaceResult {
  nombre: string;
  detalle: string;
  tipo: string;
  lat: number;
  lon: number;
  bbox: [number, number, number, number] | null;
  dentro_ayacucho: boolean;
}

export interface PointInfo {
  dentro_ayacucho: boolean;
  ubigeo?: string;
  distrito?: string;
  altitud_m?: number | null;
  fuente_altitud?: string;
}

export interface ParcelEvent {
  peligro: "helada" | "sequia_siembra";
  fecha: string;
  nivel: "BAJO" | AlertLevel;
  prob_alerta_pct?: number | null;
  prob_dano_pct?: number | null;
  tmin_p50_c?: number | null;
  tmin_p10_c?: number | null;
  lluvia_semana_mm_p50?: number;
  lluvia_semana_mm_p90?: number;
  acciones: string[];
}

export interface ParcelStatus {
  parcela_id: string;
  fecha_evaluacion: string;
  cultivo: string;
  gdd_acumulado: number | null;
  etapa: string;
  criterio_etapa: "etapa_actual" | "etapa_mas_sensible";
  umbral_alerta_c: number;
  umbral_dano_c: number;
  estacion_referencia: string | null;
  nivel: "BAJO" | AlertLevel;
  color: string;
  eventos: ParcelEvent[];
  fuente: string;
  generado_utc: string;
}

export type SentAlert = {
  parcela: string | null
  fecha_evento: string
  peligro: 'helada' | 'sequia_siembra'
  nivel: AlertLevel
  canal: 'email' | 'sms'
  estado: 'enviado' | 'fallido' | 'simulado'
  enviado_en: string
}

export const accountsApi = {
  status: () => api.get<AccountsStatus>("/cuenta/estado").then((r) => r.data),
  register: (body: {
    email: string;
    password: string;
    nombre: string;
    telefono: string | null;
    acepta_terminos: boolean;
    acepta_alertas: boolean;
  }) => api.post<{ mensaje: string; espera: string }>("/cuenta/registro", body).then((r) => r.data),
  waitForVerification: (token: string) =>
    api
      .get<{ verificado: boolean } & Partial<SessionResponse>>("/cuenta/espera", { params: { token } })
      .then((r) => r.data),
  login: (email: string, password: string) =>
    api.post<SessionResponse>("/cuenta/ingresar", { email, password }).then((r) => r.data),
  verify: (token: string) =>
    api.post<{ mensaje: string } & SessionResponse>("/cuenta/verificar", { token }).then((r) => r.data),
  resendVerification: (email: string) =>
    api.post<{ mensaje: string }>("/cuenta/reenviar-verificacion", { email }).then((r) => r.data),
  requestReset: (email: string) => api.post<{ mensaje: string }>("/cuenta/recuperar", { email }).then((r) => r.data),
  resetPassword: (token: string, password: string) =>
    api.post<{ mensaje: string }>("/cuenta/restablecer", { token, password }).then((r) => r.data),
  unsubscribe: (token: string) =>
    api.post<{ mensaje: string }>("/cuenta/baja", null, { params: { token } }).then((r) => r.data),
  me: () => api.get<AccountUser>("/cuenta/yo").then((r) => r.data),
  updateMe: (body: Partial<Pick<AccountUser, "nombre" | "telefono" | "notificar_email" | "notificar_sms" | "nivel_minimo">> & { acepta_alertas?: boolean }) =>
    api.patch<AccountUser>("/cuenta/yo", body).then((r) => r.data),
  exportData: () => api.get<unknown>("/cuenta/yo/datos").then((r) => r.data),
  sentAlerts: () => api.get<{ avisos: SentAlert[] }>("/cuenta/yo/avisos").then((r) => r.data.avisos),
  deleteAccount: () => api.delete("/cuenta/yo"),
  parcels: () => api.get<{ parcelas: Parcel[]; maximo: number }>("/parcelas").then((r) => r.data),
  createParcel: (body: ParcelInput) => api.post<Parcel>("/parcelas", body).then((r) => r.data),
  searchPlaces: (q: string) => api.get<{ resultados: PlaceResult[] }>("/geo/buscar", { params: { q } }).then((r) => r.data.resultados),
  locatePoint: (lat: number, lon: number) => api.get<PointInfo>("/geo/ubicar", { params: { lat, lon } }).then((r) => r.data),
  updateParcelLocation: (id: string, body: LocationInput) => api.put<Parcel>(`/parcelas/${id}/ubicacion`, body).then((r) => r.data),
  updateParcel: (id: string, body: Partial<Pick<Parcel, "nombre" | "cultivo" | "fecha_siembra" | "activa">>) =>
    api.patch<Parcel>(`/parcelas/${id}`, body).then((r) => r.data),
  deleteParcel: (id: string) => api.delete(`/parcelas/${id}`),
  parcelStatus: (id: string) => api.get<ParcelStatus>(`/parcelas/${id}/estado`).then((r) => r.data),
};
