/**
 * URL base de la API. Acepta VITE_API_URL con o sin "/api/v1" y con o sin barra final
 * (p. ej. "https://backend.up.railway.app/" o ".../api/v1") y siempre devuelve ".../api/v1".
 */
export function normalizeApiBase(raw: string | undefined | null): string {
  const value = (raw ?? '').trim() || 'http://localhost:8000/api/v1'
  const trimmed = value.replace(/\/+$/, '')
  return /\/api\/v1$/.test(trimmed) ? trimmed : `${trimmed}/api/v1`
}

export const API_BASE_URL = normalizeApiBase(import.meta.env.VITE_API_URL)
