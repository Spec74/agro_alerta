import { describe, expect, it } from 'vitest'
import { frostMonthsHeadline, rainHeadline, rainiestMonthsHeadline, tminHeadline } from './chartHeadlines'

const d = (i: number) => `2026-12-${String(14 + i).padStart(2, '0')}`

describe('títulos-conclusión', () => {
  it('lluvia: vuelve, frecuente o seca', () => {
    expect(rainHeadline([10, 20, 15, 70, 80].map((prob, i) => ({ fecha: d(i), prob })))).toBe('La lluvia vuelve desde el jue 17 dic')
    expect(rainHeadline([70, 80, 65, 20, 90].map((prob, i) => ({ fecha: d(i), prob })))).toBe('Lluvia frecuente: probable en 4 de 5 días')
    expect(rainHeadline([10, 20].map((prob, i) => ({ fecha: d(i), prob })))).toMatch(/^Días mayormente secos/)
    expect(rainHeadline([44, 48, 25, 40, 61].map((prob, i) => ({ fecha: d(i), prob })))).toBe('Lluvia posible en 3 de los primeros 4 días; probable desde el vie 18 dic')
    expect(rainHeadline([44, 48, 25].map((prob, i) => ({ fecha: d(i), prob })))).toBe('Lluvia posible en 2 de 3 días, ninguno con lluvia probable')
  })
  it('mínima: bajo cero, helada posible o sin helada', () => {
    expect(tminHeadline([{ fecha: d(0), p50: 2, frostProb: 10 }, { fecha: d(1), p50: -1, frostProb: 70 }])).toBe('Mínimas bajo 0 °C desde el mar 15 dic (1 noche)')
    expect(tminHeadline([{ fecha: d(0), p50: 2, frostProb: 35 }])).toBe('Helada posible (35 %) el lun 14 dic')
    expect(tminHeadline([{ fecha: d(0), p50: 7, frostProb: 0 }, { fecha: d(1), p50: 5.5, frostProb: 0 }])).toBe('Sin helada: la noche más fría sería el mar 15 dic, con 5.5 °C')
  })
  it('clima típico', () => {
    expect(rainiestMonthsHeadline([{ mes: 1, value: 118 }, { mes: 2, value: 115 }, { mes: 3, value: 115 }, { mes: 7, value: 8 }])).toBe('Llueve sobre todo en ene, feb y mar')
    expect(frostMonthsHeadline([{ mes: 6, value: 23 }, { mes: 7, value: 36 }, { mes: 1, value: 0 }], ' en Wayllapampa')).toBe('Heladas frecuentes en Wayllapampa en jun y jul')
  })
})
