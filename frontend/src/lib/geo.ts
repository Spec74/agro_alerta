/** Geometría de parcelas en WGS84 (lon, lat), igual que el backend (fórmula de turf.js). */
export type LonLat = [number, number]

const EARTH_RADIUS_M = 6378137
const rad = (deg: number) => (deg * Math.PI) / 180

export function polygonAreaHa(ring: LonLat[]): number {
  const points = ring.length > 1 && ring[0][0] === ring.at(-1)?.[0] && ring[0][1] === ring.at(-1)?.[1] ? ring.slice(0, -1) : ring
  const n = points.length
  if (n < 3) return 0
  let total = 0
  for (let i = 0; i < n; i += 1) {
    const lower = points[i]
    const middle = points[(i + 1) % n]
    const upper = points[(i + 2) % n]
    total += (rad(upper[0]) - rad(lower[0])) * Math.sin(rad(middle[1]))
  }
  return Math.abs((total * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2) / 10_000
}

export function distanceM(a: LonLat, b: LonLat): number {
  const dLat = rad(b[1] - a[1])
  const dLon = rad(b[0] - a[0])
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h))
}

export function perimeterM(ring: LonLat[]): number {
  if (ring.length < 2) return 0
  return ring.reduce((sum, point, i) => sum + distanceM(point, ring[(i + 1) % ring.length]), 0)
}

export function centroid(ring: LonLat[]): LonLat {
  let area = 0
  let cx = 0
  let cy = 0
  for (let i = 0; i < ring.length; i += 1) {
    const [x0, y0] = ring[i]
    const [x1, y1] = ring[(i + 1) % ring.length]
    const cross = x0 * y1 - x1 * y0
    area += cross
    cx += (x0 + x1) * cross
    cy += (y0 + y1) * cross
  }
  if (Math.abs(area) < 1e-15) {
    return [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length]
  }
  area /= 2
  return [cx / (6 * area), cy / (6 * area)]
}

function segmentsCross(p1: LonLat, p2: LonLat, p3: LonLat, p4: LonLat) {
  const orient = (a: LonLat, b: LonLat, c: LonLat) => {
    const value = (b[1] - a[1]) * (c[0] - b[0]) - (b[0] - a[0]) * (c[1] - b[1])
    return Math.abs(value) < 1e-18 ? 0 : value > 0 ? 1 : 2
  }
  const o1 = orient(p1, p2, p3)
  const o2 = orient(p1, p2, p4)
  const o3 = orient(p3, p4, p1)
  const o4 = orient(p3, p4, p2)
  return o1 !== o2 && o3 !== o4 && o1 && o2 && o3 && o4
}

export function selfIntersects(ring: LonLat[]): boolean {
  const n = ring.length
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      if (Math.abs(i - j) <= 1 || (i === 0 && j === n - 1)) continue
      if (segmentsCross(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n])) return true
    }
  }
  return false
}

export function formatArea(ha: number): string {
  if (ha < 1) return `${Math.round(ha * 10_000).toLocaleString('es-PE')} m² (${ha.toFixed(2)} ha)`
  return `${ha.toLocaleString('es-PE', { maximumFractionDigits: 2 })} ha`
}
