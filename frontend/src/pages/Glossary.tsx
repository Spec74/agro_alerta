import { BookOpen } from 'lucide-react'
import { PageHeader, Panel } from '../components/ui'

type Term = { term: string; meaning: string; where: string }

/** Términos técnicos que solo aparecen en Datos y métodos, cada uno con su explicación en una línea. */
const GROUPS: Array<{ title: string; terms: Term[] }> = [
  {
    title: 'Pronóstico',
    terms: [
      { term: 'Ensamble', meaning: 'Conjunto de corridas de un mismo pronóstico con condiciones iniciales algo distintas; la proporción de corridas que dan helada es la probabilidad.', where: 'Pronóstico 15 días, Mapa de riesgo' },
      { term: 'Multimodelo', meaning: 'Se combinan 5 centros (ECMWF IFS y AIFS, NOAA GFS, Canadá GEM, Reino Unido UKMO), con el mismo peso cada uno, para no depender de uno solo.', where: 'Pronóstico 15 días' },
      { term: 'Calibración MOS', meaning: 'Corrección estadística de cada modelo con lo que midió SENAMHI en el pasado (sesgo de la mínima y umbral de lluvia por estación y trimestre).', where: 'Pronóstico 15 días' },
      { term: 'P10, P50, P90', meaning: 'Percentiles: 1 de cada 10 corridas da menos que P10; P50 es el valor del medio (mediana); entre P10 y P90 cae el 80 % de los casos.', where: 'Detalle por día' },
      { term: 'Tmin', meaning: 'Temperatura mínima del aire a 2 m de altura durante la noche.', where: 'Todo el sistema' },
      { term: 'Pronóstico estacional (SEAS5)', meaning: 'Sistema de ECMWF que estima si los próximos meses serán más secos o lluviosos que lo normal (terciles); solo se muestra donde acertó más que el azar.', where: 'Siembra y temporada' },
      { term: 'Terciles', meaning: 'Se ordenan los años 1991–2020 y se dividen en tres partes iguales: seco, normal y lluvioso. En un año cualquiera cada una tiene 1 de 3 de probabilidad.', where: 'Siembra y temporada' },
      { term: 'ONI (El Niño)', meaning: 'Índice de NOAA: diferencia de temperatura del Pacífico central respecto a lo normal en 3 meses; +0,5 °C o más es El Niño y −0,5 °C o menos es La Niña.', where: 'Siembra y temporada' },
    ],
  },
  {
    title: 'Precisión de los modelos',
    terms: [
      { term: 'MAE', meaning: 'Error absoluto medio: en promedio, cuántos grados se equivoca el pronóstico de la mínima.', where: 'Estado y precisión' },
      { term: 'ROC-AUC', meaning: 'Capacidad de distinguir noches con y sin helada: 0,5 es azar y 1 es perfecto.', where: 'Estado y precisión' },
      { term: 'POD', meaning: 'Probabilidad de detección: de las heladas que ocurrieron, qué fracción se avisó.', where: 'Estado y precisión' },
      { term: 'Brier', meaning: 'Error de una probabilidad: 0 es perfecto; mide si “70 %” ocurre de verdad 7 de cada 10 veces.', where: 'Estado y precisión' },
      { term: 'Validación por estación (LOCO)', meaning: 'El modelo se prueba en cada estación sin haberla usado para entrenar, para medir cómo le iría en un lugar nuevo.', where: 'Estado y precisión' },
    ],
  },
  {
    title: 'Datos',
    terms: [
      { term: 'SENAMHI', meaning: 'Servicio Nacional de Meteorología e Hidrología del Perú; sus estaciones son la medición de referencia.', where: 'Todo el sistema' },
      { term: 'Completitud', meaning: 'Porcentaje de días con dato válido en una serie; con datos horarios, un día cuenta si tiene al menos 18 horas válidas (OMM-N.º 488).', where: 'Fuentes y calidad' },
      { term: 'Corrección por cuantiles (QM)', meaning: 'Ajusta un modelo para que sus valores tengan la misma distribución que lo medido por SENAMHI; así se corrige Open-Meteo donde falta dato oficial.', where: 'Fuentes y calidad' },
      { term: 'Control de calidad', meaning: 'Pruebas de rango, consistencia (mínima ≤ máxima) y saltos bruscos antes de usar un dato.', where: 'Fuentes y calidad' },
      { term: 'CHIRPS', meaning: 'Lluvia diaria estimada por satélite y estaciones (UCSB/USGS), a 5 km, desde 1981; da la lluvia típica de cada distrito.', where: 'Siembra, Mi campo' },
      { term: 'ERA5', meaning: 'Reanálisis de Copernicus/ECMWF: el clima pasado reconstruido hora por hora en una malla global; se usa para calibrar la climatología.', where: 'Siembra y temporada' },
      { term: 'DEM', meaning: 'Modelo digital de elevación (Copernicus GLO-90, 90 m): da la altitud exacta de cada parcela para corregir la mínima.', where: 'Mis parcelas' },
      { term: 'UBIGEO', meaning: 'Código oficial del INEI de cada distrito (Ayacucho empieza con 05).', where: 'Mapa, Mi campo' },
      { term: 'DRA', meaning: 'Dirección Regional Agraria de Ayacucho; fuente de las hectáreas sembradas y perdidas.', where: 'Cultivos y pérdidas' },
    ],
  },
  {
    title: 'Cultivo y riesgo',
    terms: [
      { term: 'Grados-día', meaning: 'Suma diaria de la temperatura media por encima de la temperatura base del cultivo; indica en qué etapa está.', where: 'Mi campo (detalle)' },
      { term: 'Umbral de daño', meaning: 'Mínima desde la que el cultivo se resiente o muere en su etapa actual (tabla de umbrales por cultivo y etapa, en Cultivos y pérdidas).', where: 'Mi campo, Mis parcelas' },
      { term: 'Helada seca (negra) y con escarcha (blanca)', meaning: 'Con aire seco no se forma escarcha y el frío llega directo a la planta; suele ser la más dañina.', where: 'Mi campo (detalle)' },
      { term: 'Niveles de riesgo', meaning: 'Bajo, moderado, alto y crítico, con colores verde, amarillo, naranja y rojo (ISO 22324) y gravedad CAP 1.2.', where: 'Todo el sistema' },
      { term: 'CAP 1.2', meaning: 'Formato estándar (OASIS) para intercambiar avisos con otras instituciones y sistemas de alerta.', where: 'Boletín e informes' },
    ],
  },
]

export default function Glossary() {
  return (
    <div className="space-y-5">
      <PageHeader
        title="Glosario"
        description="Qué significa cada término técnico que usa la sección de Datos y métodos."
        icon={BookOpen}
      />
      {GROUPS.map((group) => (
        <Panel key={group.title} title={group.title}>
          <dl className="divide-y divide-border/60">
            {group.terms.map((item) => (
              <div key={item.term} className="grid gap-1 py-2.5 sm:grid-cols-[14rem_minmax(0,1fr)] sm:gap-4">
                <dt className="text-sm font-semibold text-content">{item.term}</dt>
                <dd className="text-sm leading-6 text-secondary">
                  {item.meaning} <span className="text-xs text-muted">· {item.where}</span>
                </dd>
              </div>
            ))}
          </dl>
        </Panel>
      ))}
    </div>
  )
}
