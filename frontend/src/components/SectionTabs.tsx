import { NavLink } from 'react-router-dom'

export type SectionTab = { to: string; label: string }
export type SectionGroup = { name: string; tabs: SectionTab[] }

/** Secciones con varias páginas: el menú lateral lleva a la primera y estas pestañas recorren el resto. */
export const SECTION_GROUPS: SectionGroup[] = [
  {
    name: 'Pronóstico y mapa',
    tabs: [
      { to: '/mapa', label: 'Mapa de riesgo' },
      { to: '/pronostico', label: 'Pronóstico por distrito' },
    ],
  },
  {
    name: 'Datos y métodos',
    tabs: [
      { to: '/dashboard', label: 'Estado y precisión' },
      { to: '/clima', label: 'Series por estación' },
      { to: '/datasets', label: 'Fuentes y calidad' },
      { to: '/agricultura', label: 'Cultivos y pérdidas' },
      { to: '/reportes', label: 'Boletín e informes' },
      { to: '/metodos/glosario', label: 'Glosario' },
    ],
  },
]

export function sectionFor(pathname: string): SectionGroup | undefined {
  return SECTION_GROUPS.find((group) => group.tabs.some((tab) => pathname === tab.to || pathname.startsWith(`${tab.to}/`)))
}

/** Barra de pestañas como navegación secundaria (WAI-ARIA: enlaces con aria-current, no role="tablist"). */
export function SectionTabs({ group, compact = false }: { group: SectionGroup; compact?: boolean }) {
  return (
    <nav aria-label={group.name} className={`overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden border-b border-border ${compact ? 'bg-surface px-3' : 'mb-5'}`}>
      <ul className="flex min-w-max gap-1">
        {group.tabs.map((tab) => (
          <li key={tab.to}>
            <NavLink
              to={tab.to}
              className={({ isActive }) =>
                `-mb-px inline-flex min-h-10 items-center border-b-2 px-3 text-xs font-semibold transition-colors ${
                  isActive ? 'border-primary text-primary' : 'border-transparent text-secondary hover:text-content'
                }`
              }
            >
              {tab.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  )
}
