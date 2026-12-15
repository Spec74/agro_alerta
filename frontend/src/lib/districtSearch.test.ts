import { describe, expect, it } from 'vitest'
import { editDistance, normalizeText, searchDistricts } from './districtSearch'

const D = [
  { id: '050108', nombre: 'QUINUA', provincia: 'HUAMANGA' },
  { id: '050113', nombre: 'TAMBILLO', provincia: 'HUAMANGA' },
  { id: '050103', nombre: 'ACOS VINCHOS', provincia: 'HUAMANGA' },
  { id: '050114', nombre: 'VINCHOS', provincia: 'HUAMANGA' },
  { id: '050604', nombre: 'CARMEN SALCEDO', provincia: 'LUCANAS' },
  { id: '050612', nombre: 'SAN JUAN', provincia: 'LUCANAS' },
  { id: '050110', nombre: 'SAN JUAN BAUTISTA', provincia: 'HUAMANGA' },
  { id: '051101', nombre: 'VILCAS HUAMAN', provincia: 'VILCASHUAMAN' },
  { id: '050603', nombre: 'CHAVIÑA', provincia: 'LUCANAS' },
]

describe('búsqueda de distritos', () => {
  it('normaliza tildes, mayúsculas y signos', () => {
    expect(normalizeText('  Huac-Huas  ')).toBe('huac huas')
    expect(normalizeText('Vilcas Huamán')).toBe('vilcas huaman')
    expect(editDistance('tambilo', 'tambillo')).toBe(1)
  })
  it('prioriza coincidencia exacta y luego el inicio del nombre', () => {
    expect(searchDistricts('vinchos', D).map((d) => d.id)).toEqual(['050114', '050103'])
    expect(searchDistricts('Quí', D)[0].id).toBe('050108')
  })
  it('encuentra por palabra interna, varias palabras y provincia', () => {
    expect(searchDistricts('salcedo', D)[0].id).toBe('050604')
    expect(searchDistricts('san juan lucanas', D)[0].id).toBe('050612')
    expect(searchDistricts('vilcashuaman', D).map((d) => d.id)).toContain('051101')
  })
  it('tolera errores de tipeo y busca por UBIGEO', () => {
    expect(searchDistricts('tambilo', D)[0].id).toBe('050113')
    expect(searchDistricts('chavina', D)[0].id).toBe('050603')
    expect(searchDistricts('0501', D).length).toBe(5)
    expect(searchDistricts('050113', D)[0].id).toBe('050113')
    expect(searchDistricts('xyzw', D)).toEqual([])
  })
})
