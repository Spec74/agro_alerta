import { describe, expect, it } from 'vitest'
import { centroid, perimeterM, polygonAreaHa, selfIntersects, type LonLat } from './geo'

const lat0 = -13.16
const lon0 = -74.22
const dLat = 100 / 111320
const dLon = 100 / (111320 * Math.cos((lat0 * Math.PI) / 180))
const square: LonLat[] = [[lon0, lat0], [lon0 + dLon, lat0], [lon0 + dLon, lat0 + dLat], [lon0, lat0 + dLat]]

describe('geometría de parcelas', () => {
  it('un cuadrado de 100 m mide 1 ha y 400 m de perímetro', () => {
    expect(polygonAreaHa(square)).toBeCloseTo(1, 2)
    expect(perimeterM(square)).toBeCloseTo(400, -1)
  })
  it('centroide en el medio y detección de bordes cruzados', () => {
    const [x, y] = centroid(square)
    expect(x).toBeCloseTo(lon0 + dLon / 2, 6)
    expect(y).toBeCloseTo(lat0 + dLat / 2, 6)
    expect(selfIntersects(square)).toBe(false)
    expect(selfIntersects([square[0], square[2], square[1], square[3]])).toBe(true)
  })
})
