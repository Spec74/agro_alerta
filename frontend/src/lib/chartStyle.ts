/**
 * Convenciones comunes de los gráficos (propuesta, sección 5.3).
 * Colores con significado fijo, validados para daltonismo y contraste en modo claro y oscuro:
 * lluvia = --chart-precipitation (azul), mínima = --chart-frost (violeta), máxima = --chart-temperature (magenta),
 * humedad = --chart-humidity, días secos = --chart-dry. Verde, amarillo, naranja y rojo quedan solo para riesgo.
 */
export const CHART_COLORS = {
  rain: 'var(--chart-precipitation)',
  tmin: 'var(--chart-frost)',
  tmax: 'var(--chart-temperature)',
  humidity: 'var(--chart-humidity)',
  dry: 'var(--chart-dry)',
  reference: 'var(--text-muted)',
} as const

export const axisTick = { fontSize: 12, fill: 'var(--text-muted)' }

export const tooltipStyle = {
  background: 'var(--bg-surface)',
  border: '1px solid var(--border-color)',
  borderRadius: 10,
  color: 'var(--text-content)',
  fontSize: 12,
}

const longDay = new Intl.DateTimeFormat('es-PE', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const tickDay = new Intl.DateTimeFormat('es-PE', { weekday: 'short', day: 'numeric', timeZone: 'UTC' })

/** "2026-12-17" -> "jue 17 dic" (rótulo y tabla) */
export const chartDay = (iso: string) => longDay.format(new Date(`${iso}T12:00:00Z`)).replace(/[.,]/g, '')
/** "2026-12-17" -> "jue 17" (eje) */
export const chartTick = (iso: string) => tickDay.format(new Date(`${iso}T12:00:00Z`)).replace(/[.,]/g, '')
