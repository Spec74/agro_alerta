import { ArrowRight, CloudSun, Leaf, MapPin, Sprout } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useAuth } from '../lib/auth'

const highlights = [
  { icon: CloudSun, label: 'Helada y lluvia en mi chacra', to: '/mi-campo', tone: 'welcome-highlight-climate' },
  { icon: MapPin, label: 'Alertas para mis parcelas', to: '/mis-parcelas', tone: 'welcome-highlight-alerts' },
  { icon: Sprout, label: 'Cuándo sembrar', to: '/siembra', tone: 'welcome-highlight-crops' },
]

export default function Welcome() {
  const { user } = useAuth()
  return (
    <div className="welcome-page">
      <section className="welcome-hero" aria-labelledby="welcome-title">
        <div className="welcome-copy">
          <span className="welcome-eyebrow">
            <Leaf aria-hidden="true" className="h-3.5 w-3.5" />
            AgroAlerta · Ayacucho, Perú
          </span>
          <h1 id="welcome-title">El clima cambia. <span>Tu campo puede anticiparse.</span></h1>
          <p>
            Pronóstico de helada y lluvia para cada distrito de Ayacucho, alertas por correo para tus
            parcelas y la mejor fecha de siembra según tu cultivo.
          </p>
          <Link to={user ? '/mis-parcelas' : '/cuenta'} className="welcome-cta">
            {user ? 'Ver mis parcelas' : 'Registrar mis parcelas'}
            <ArrowRight aria-hidden="true" className="h-4 w-4" />
          </Link>
        </div>

        <div className="welcome-illustration" aria-label="Clima, prevención y agricultura">
          <div className="welcome-sun-orbit" aria-hidden="true" />
          <span className="welcome-illustration-icon welcome-icon-sun"><CloudSun aria-hidden="true" /></span>
          <span className="welcome-illustration-icon welcome-icon-leaf"><Leaf aria-hidden="true" /></span>
          <span className="welcome-illustration-icon welcome-icon-sprout"><Sprout aria-hidden="true" /></span>
          <div className="welcome-field-lines" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        </div>
      </section>

      <nav className="welcome-highlights" aria-label="Accesos principales">
        {highlights.map(({ icon: Icon, label, to, tone }) => (
          <Link key={label} to={to} className={`welcome-highlight ${tone}`}>
            <span className="welcome-highlight-icon">
              <Icon aria-hidden="true" />
            </span>
            <span>{label}</span>
            <ArrowRight aria-hidden="true" className="ml-auto h-4 w-4" />
          </Link>
        ))}
      </nav>
    </div>
  )
}
