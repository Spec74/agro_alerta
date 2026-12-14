import { chartDay } from './chartStyle'
import { likelihoodText } from './likelihood'

/** Títulos-conclusión de los gráficos (propuesta 5.3, regla 1): dicen qué pasa, no qué variable es. */

export type RainDay = { fecha: string; prob: number | null }
export type TminDay = { fecha: string; p50: number | null; frostProb: number | null }

const PROBABLE = 60
const POSSIBLE = 30

export function rainHeadline(days: RainDay[]): string {
  if (days.length === 0) return 'Sin pronóstico de lluvia'
  const prob = (day: RainDay) => day.prob ?? 0
  const probable = days.filter((day) => prob(day) >= PROBABLE)
  const possible = days.filter((day) => prob(day) >= POSSIBLE && prob(day) < PROBABLE)
  if (probable.length === 0) {
    return possible.length >= Math.ceil(days.length / 2)
      ? `Lluvia posible en ${possible.length} de ${days.length} días, ninguno con lluvia probable`
      : `Días mayormente secos: ningún día con lluvia probable en ${days.length} días`
  }
  const firstIndex = days.findIndex((day) => prob(day) >= PROBABLE)
  if (firstIndex >= 3) {
    const before = days.slice(0, firstIndex).filter((day) => prob(day) >= POSSIBLE).length
    return before >= 2
      ? `Lluvia posible en ${before} de los primeros ${firstIndex} días; probable desde el ${chartDay(days[firstIndex].fecha)}`
      : `La lluvia vuelve desde el ${chartDay(days[firstIndex].fecha)}`
  }
  if (probable.length >= Math.ceil(days.length * 0.6)) return `Lluvia frecuente: probable en ${probable.length} de ${days.length} días`
  return `Lluvia probable en ${probable.length} de ${days.length} días`
}

export function tminHeadline(days: TminDay[]): string {
  const valid = days.filter((day) => day.p50 !== null)
  if (valid.length === 0) return 'Sin pronóstico de temperatura mínima'
  const belowZero = valid.filter((day) => (day.p50 as number) <= 0)
  if (belowZero.length > 0) {
    return `Mínimas bajo 0 °C desde el ${chartDay(belowZero[0].fecha)} (${belowZero.length} ${belowZero.length === 1 ? 'noche' : 'noches'})`
  }
  const frost = valid.filter((day) => (day.frostProb ?? 0) >= POSSIBLE)
  if (frost.length > 0) {
    const worst = frost.reduce((a, b) => ((b.frostProb ?? 0) > (a.frostProb ?? 0) ? b : a))
    return `Helada ${likelihoodText(worst.frostProb)} el ${chartDay(worst.fecha)}`
  }
  const coldest = valid.reduce((a, b) => ((b.p50 as number) < (a.p50 as number) ? b : a))
  return `Sin helada: la noche más fría sería el ${chartDay(coldest.fecha)}, con ${coldest.p50} °C`
}

export type MonthValue = { mes: number; value: number | null }
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic']

export function rainiestMonthsHeadline(months: MonthValue[]): string {
  const top = [...months].filter((m) => m.value !== null).sort((a, b) => (b.value as number) - (a.value as number)).slice(0, 3)
  if (top.length === 0) return 'Sin datos de lluvia típica'
  const names = top.sort((a, b) => a.mes - b.mes).map((m) => MONTHS[m.mes - 1])
  return `Llueve sobre todo en ${names.slice(0, -1).join(', ')} y ${names.at(-1)}`
}

export function frostMonthsHeadline(months: MonthValue[], place: string): string {
  const frequent = months.filter((m) => (m.value ?? 0) >= 10).map((m) => m.mes)
  if (frequent.length === 0) {
    const any = months.some((m) => (m.value ?? 0) >= 1)
    return any ? `Heladas raras${place}: ningún mes pasa del 10 % de noches` : `Sin heladas registradas${place}`
  }
  const names = frequent.map((mes) => MONTHS[mes - 1])
  return `Heladas frecuentes${place} en ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} y ${names.at(-1)}`}`
}
