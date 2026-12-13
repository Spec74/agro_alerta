/**
 * Escala única de riesgo (ISO 22324:2022 + severidad OASIS CAP v1.2).
 * Espejo de `backend/app/services/risk_scale.py`: no definir umbrales ni colores de
 * riesgo en otro lugar. Cada nivel se comunica con color + texto + símbolo (WCAG 1.4.1).
 */
export type RiskLevel = 'BAJO' | 'MODERADO' | 'ALTO' | 'CRITICO'
export type RiskTone = 'success' | 'watch' | 'alert' | 'danger'

type RiskSpec = {
  rank: number
  label: string
  operational: string
  tone: RiskTone
  iso22324: 'verde' | 'amarillo' | 'naranja' | 'rojo'
  /** Color sobre superficies oscuras del mapa (contraste ≥ 3:1 como elemento gráfico). */
  mapHex: string
  symbol: string
  cap: 'Minor' | 'Moderate' | 'Severe' | 'Extreme'
  action: string
}

export const RISK_SCALE: Record<RiskLevel, RiskSpec> = {
  BAJO: {
    rank: 0, label: 'Bajo', operational: 'Normal', tone: 'success', iso22324: 'verde',
    mapHex: '#22c55e', symbol: '✓', cap: 'Minor', action: 'Vigilancia normal.',
  },
  MODERADO: {
    rank: 1, label: 'Moderado', operational: 'Vigilancia', tone: 'watch', iso22324: 'amarillo',
    mapHex: '#facc15', symbol: '!', cap: 'Moderate', action: 'Esté atento: prepare las medidas de protección.',
  },
  ALTO: {
    rank: 2, label: 'Alto', operational: 'Alerta', tone: 'alert', iso22324: 'naranja',
    mapHex: '#f97316', symbol: '▲', cap: 'Severe', action: 'Prepárese: aplique la protección antes del anochecer.',
  },
  CRITICO: {
    rank: 3, label: 'Crítico', operational: 'Peligro', tone: 'danger', iso22324: 'rojo',
    mapHex: '#ef4444', symbol: '◆', cap: 'Extreme', action: 'Actúe ya: helada severa probable; proteja cultivos y animales.',
  },
}

/** De mayor a menor severidad, para listas, filtros y leyendas. */
export const RISK_LEVELS_DESC: RiskLevel[] = ['CRITICO', 'ALTO', 'MODERADO', 'BAJO']

export function isRiskLevel(value: unknown): value is RiskLevel {
  return typeof value === 'string' && value in RISK_SCALE
}

function spec(level: unknown): RiskSpec {
  return isRiskLevel(level) ? RISK_SCALE[level] : RISK_SCALE.BAJO
}

export const riskTone = (level: unknown): RiskTone => spec(level).tone
export const riskRank = (level: unknown): number => spec(level).rank
export const riskMapColor = (level: unknown): string => spec(level).mapHex
export const riskSymbol = (level: unknown): string => spec(level).symbol
/** "Alerta / Alto" — término operativo + nivel. */
export const riskLabel = (level: unknown): string => `${spec(level).operational} / ${spec(level).label}`
export const riskShortLabel = (level: unknown): string => spec(level).label

/** Ordena de más grave a menos grave. */
export const compareRiskDesc = (a: unknown, b: unknown): number => riskRank(b) - riskRank(a)

/** Mismos umbrales que `frost_risk_level` del backend. */
export function frostRiskLevel(probabilityPct: number | null | undefined, tminC: number | null | undefined): RiskLevel {
  const prob = probabilityPct ?? 0
  const hasT = tminC !== null && tminC !== undefined && Number.isFinite(tminC)
  if (prob >= 75 || (hasT && tminC <= -4)) return 'CRITICO'
  if (prob >= 50 || (hasT && tminC <= -2)) return 'ALTO'
  if (prob >= 25 || (hasT && tminC <= 0)) return 'MODERADO'
  return 'BAJO'
}

/** Riesgo de pérdida de campaña (probabilidad histórica %), mismos cortes que el backend. */
export function campaignRiskLevel(probabilityPct: number): RiskLevel {
  if (probabilityPct >= 75) return 'CRITICO'
  if (probabilityPct >= 55) return 'ALTO'
  if (probabilityPct >= 35) return 'MODERADO'
  return 'BAJO'
}

export function emptyRiskCounts(): Record<RiskLevel, number> {
  return { CRITICO: 0, ALTO: 0, MODERADO: 0, BAJO: 0 }
}

/** Estrés hídrico (NORMAL/LEVE/MODERADO/SEVERO) proyectado sobre la misma escala de color. */
export function waterStressLevel(value: string | null | undefined): RiskLevel {
  if (value === 'SEVERO') return 'CRITICO'
  if (value === 'MODERADO') return 'ALTO'
  if (value === 'LEVE') return 'MODERADO'
  return 'BAJO'
}
