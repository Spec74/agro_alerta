/** Escala única de palabras para la probabilidad (OMM/TD-N.º 1422): siempre palabra y número. */
export const LIKELIHOOD_SCALE = [
  { min: 90, word: 'muy probable' },
  { min: 60, word: 'probable' },
  { min: 30, word: 'posible' },
  { min: 0, word: 'poco probable' },
] as const

export function likelihoodWord(pct: number | null | undefined): string {
  if (pct === null || pct === undefined) return 'sin dato'
  return (LIKELIHOOD_SCALE.find((item) => pct >= item.min) ?? LIKELIHOOD_SCALE[3]).word
}

export function likelihoodText(pct: number | null | undefined): string {
  return pct === null || pct === undefined ? 'sin dato' : `${likelihoodWord(pct)} (${Math.round(pct)} %)`
}
