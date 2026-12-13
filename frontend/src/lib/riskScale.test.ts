import { describe, expect, it } from 'vitest'
import { RISK_LEVELS_DESC, compareRiskDesc, frostRiskLevel, riskLabel, riskTone } from './riskScale'

describe('escala única de riesgo (ISO 22324)', () => {
  it('replica los umbrales del backend', () => {
    expect(frostRiskLevel(10, 5)).toBe('BAJO')
    expect(frostRiskLevel(25, 3)).toBe('MODERADO')
    expect(frostRiskLevel(5, 0)).toBe('MODERADO')
    expect(frostRiskLevel(50, 2)).toBe('ALTO')
    expect(frostRiskLevel(5, -2)).toBe('ALTO')
    expect(frostRiskLevel(75, 1)).toBe('CRITICO')
    expect(frostRiskLevel(null, -4)).toBe('CRITICO')
  })

  it('asigna verde, amarillo, naranja y rojo sin repetir tonos', () => {
    expect(['BAJO', 'MODERADO', 'ALTO', 'CRITICO'].map(riskTone)).toEqual(['success', 'watch', 'alert', 'danger'])
    expect(riskLabel('CRITICO')).toBe('Peligro / Crítico')
    expect([...RISK_LEVELS_DESC].reverse().sort(compareRiskDesc)).toEqual(RISK_LEVELS_DESC)
  })
})
