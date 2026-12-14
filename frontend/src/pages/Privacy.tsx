import { ShieldCheck } from 'lucide-react'
import { PageHeader, Panel } from '../components/ui'

const SECTIONS: Array<{ title: string; items: string[] }> = [
  {
    title: 'Qué datos guardamos',
    items: [
      'Tu nombre, correo y, si lo das, tu celular.',
      'Cada parcela: nombre, cultivo, fecha de siembra, coordenadas, altitud, distrito y área si la indicas.',
      'El registro de las alertas enviadas (fecha, nivel y canal).',
      'La contraseña se guarda cifrada con un algoritmo de una sola vía; nadie puede leerla.',
    ],
  },
  {
    title: 'Para qué los usamos',
    items: [
      'Solo para calcular el riesgo de helada y de falta de lluvia en tus parcelas y avisarte.',
      'No vendemos ni compartimos tus datos con terceros con fines comerciales.',
      'Los datos se alojan en servidores de Railway y los correos y SMS se envían a través de Brevo (Unión Europea); ambos actúan como encargados del tratamiento, lo que implica una transferencia internacional de datos.',
    ],
  },
  {
    title: 'Tus derechos (Ley 29733 y su reglamento)',
    items: [
      'Acceso: descarga todos tus datos desde Mis parcelas > Mi cuenta.',
      'Rectificación: edita tu nombre, celular y tus parcelas en cualquier momento.',
      'Cancelación: elimina tu cuenta y todos sus datos con un botón; el borrado es inmediato.',
      'Oposición: date de baja de las alertas desde el enlace de cada correo.',
    ],
  },
  {
    title: 'Límites del servicio',
    items: [
      'Las alertas son información de apoyo basada en pronósticos con incertidumbre.',
      'Ante emergencias sigue los avisos oficiales de SENAMHI, INDECI y tu municipalidad.',
    ],
  },
]

export default function Privacy() {
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader eyebrow="Cuenta" title="Política de privacidad" description="Versión 2026-12 · Cómo AgroAlerta trata tus datos personales" icon={ShieldCheck} />
      {SECTIONS.map((section) => (
        <Panel key={section.title} title={section.title}>
          <ul className="list-disc space-y-1.5 pl-5 text-sm leading-6 text-content">
            {section.items.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </Panel>
      ))}
    </div>
  )
}
