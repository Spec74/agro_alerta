/** "SAN JUAN BAUTISTA" -> "San Juan Bautista"; "HUAC-HUAS" -> "Huac-Huas". Tolera null. */
export const titleCase = (text: string | null | undefined) =>
  (text ?? '').toLowerCase().replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase())
