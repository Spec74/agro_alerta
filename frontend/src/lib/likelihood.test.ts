import { describe, expect, it } from 'vitest'
import { likelihoodText, likelihoodWord } from './likelihood'

describe('escala de probabilidad', () => {
  it('usa palabra y número', () => {
    expect(likelihoodWord(95)).toBe('muy probable')
    expect(likelihoodWord(60)).toBe('probable')
    expect(likelihoodWord(30)).toBe('posible')
    expect(likelihoodWord(5)).toBe('poco probable')
    expect(likelihoodText(72.4)).toBe('probable (72 %)')
    expect(likelihoodText(null)).toBe('sin dato')
  })
})
