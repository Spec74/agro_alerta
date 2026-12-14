import { useEffect, useState } from 'react'
import { intelligenceApi } from '../services/intelligenceApi'

export interface StationOption {
  id: string
  label: string
  nombre: string
}

/** Estaciones SENAMHI de referencia según el catálogo del backend (nombre, provincia y altitud reales). */
export function useStations(): StationOption[] {
  const [stations, setStations] = useState<StationOption[]>([])
  useEffect(() => {
    intelligenceApi.getForecastLocations()
      .then((items) => setStations(items
        .filter((item) => item.tipo === 'ESTACION')
        .map((item) => {
          const name = item.nombre.replace(/^Estación\s+/i, '')
          const province = item.provincia.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase())
          const altitude = item.altitudes_m.mediana
          return {
            id: item.id,
            nombre: name,
            label: `${name}${province ? ` (${province}` : ''}${altitude ? ` · ${Math.round(altitude).toLocaleString('es-PE')} m` : ''}${province ? ')' : ''}`,
          }
        })))
      .catch((cause) => console.error('No se pudo cargar el catálogo de estaciones.', cause))
  }, [])
  return stations
}
