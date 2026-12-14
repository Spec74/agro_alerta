import { describe, expect, it } from 'vitest'
import { normalizeApiBase } from './apiBase'

describe('normalizeApiBase', () => {
  it('agrega /api/v1 cuando falta y quita barras finales', () => {
    expect(normalizeApiBase('https://x.up.railway.app/')).toBe('https://x.up.railway.app/api/v1')
    expect(normalizeApiBase('https://x.up.railway.app')).toBe('https://x.up.railway.app/api/v1')
  })
  it('respeta una URL ya completa', () => {
    expect(normalizeApiBase('https://x.up.railway.app/api/v1/')).toBe('https://x.up.railway.app/api/v1')
    expect(normalizeApiBase(undefined)).toBe('http://localhost:8000/api/v1')
  })
})
