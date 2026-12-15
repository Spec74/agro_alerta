/**
 * Búsqueda de distritos para el mapa: sin tildes ni mayúsculas, por nombre, provincia o UBIGEO,
 * y tolerante a errores de tipeo (distancia de edición). Devuelve los resultados ordenados por relevancia.
 */
export type SearchableDistrict = {
  id: string // UBIGEO
  nombre: string
  provincia: string
  lat?: number | null
  lon?: number | null
}

export type DistrictMatch = SearchableDistrict & { score: number }

export function normalizeText(text: string | null | undefined): string {
  return (text ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ]+/g, ' ')
    .trim()
}

/** Distancia de Levenshtein con corte temprano (solo interesa si es <= max). */
export function editDistance(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
      rowMin = Math.min(rowMin, cur[j])
    }
    if (rowMin > max) return max + 1
    prev = cur
  }
  return prev[b.length]
}

function scoreDistrict(query: string, district: SearchableDistrict): number {
  const name = normalizeText(district.nombre)
  const province = normalizeText(district.provincia)
  if (/^\d+$/.test(query)) return district.id.startsWith(query) ? 95 - (district.id.length - query.length) : 0
  if (name === query) return 100
  if (name.startsWith(query)) return 90
  const words = name.split(' ')
  if (words.some((w) => w.startsWith(query))) return 80
  if (name.includes(query)) return 70
  const tokens = query.split(' ')
  // Varias palabras: todas deben aparecer en el nombre o la provincia ("san juan lucanas").
  const haystack = `${name} ${province}`
  if (tokens.length > 1 && tokens.every((t) => haystack.split(' ').some((w) => w.startsWith(t)))) return 65
  if (province === query || province.startsWith(query)) return 40
  // Errores de tipeo: compara con el nombre completo y con cada palabra, con tolerancia según el largo.
  if (query.length >= 4) {
    const tolerance = query.length >= 7 ? 2 : 1
    const best = Math.min(
      editDistance(query, name.slice(0, query.length + tolerance), tolerance),
      editDistance(query, name, tolerance),
      ...words.map((w) => editDistance(query, w, tolerance)),
    )
    if (best <= tolerance) return 55 - best * 10
  }
  return 0
}

export function searchDistricts(query: string, districts: SearchableDistrict[], limit = 8): DistrictMatch[] {
  const q = normalizeText(query)
  if (!q) return []
  return districts
    .map((d) => ({ ...d, score: scoreDistrict(q, d) }))
    .filter((d) => d.score > 0)
    .sort((a, b) => b.score - a.score || a.nombre.localeCompare(b.nombre, 'es'))
    .slice(0, limit)
}
