import { ArrowRight, CloudSun, Leaf, ShieldCheck, Sprout } from 'lucide-react'
import { Link } from 'react-router-dom'

const highlights = [
  { icon: CloudSun, label: 'Clima en campo', tone: 'welcome-highlight-climate' },
  { icon: ShieldCheck, label: 'Alertas tempranas', tone: 'welcome-highlight-alerts' },
  { icon: Sprout, label: 'Decisiones agrícolas', tone: 'welcome-highlight-crops' },
]

export default function Welcome() {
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
            AgroAlerta reúne monitoreo agroclimático, alertas de heladas y modelos predictivos
            para acompañar mejores decisiones en la agricultura de Ayacucho.
          </p>
          <Link to="/dashboard" className="welcome-cta">
            Explorar el dashboard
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

      <section className="welcome-highlights" aria-label="Funciones de AgroAlerta">
        {highlights.map(({ icon: Icon, label, tone }) => (
          <div key={label} className={`welcome-highlight ${tone}`}>
            <span className="welcome-highlight-icon">
              <Icon aria-hidden="true" />
            </span>
            <span>{label}</span>
          </div>
        ))}
      </section>
    </div>
  )
}
