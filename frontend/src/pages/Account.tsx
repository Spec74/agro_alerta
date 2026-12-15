import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Loader2, LogIn, MailCheck, UserPlus } from 'lucide-react'
import { PageHeader, Panel } from '../components/ui'
import { useAuth } from '../lib/auth'
import { accountsApi, apiErrorMessage, type AccountsStatus } from '../services/accountsApi'

type Mode = 'ingresar' | 'registro' | 'recuperar'

const inputClass = 'w-full rounded-control border border-border bg-app px-3 py-2 text-sm text-content focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30'
const labelClass = 'flex flex-col gap-1 text-xs font-semibold text-secondary'

export default function Account() {
  const { user, login, startSession } = useAuth()
  const navigate = useNavigate()
  const [mode, setMode] = useState<Mode>('ingresar')
  const [status, setStatus] = useState<AccountsStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [needsVerification, setNeedsVerification] = useState(false)
  const [waitToken, setWaitToken] = useState<string | null>(null)
  const [waitEmail, setWaitEmail] = useState('')
  const [form, setForm] = useState({ email: '', password: '', nombre: '', telefono: '', terminos: false, alertas: true })

  useEffect(() => {
    accountsApi.status().then(setStatus).catch(() => setStatus(null))
  }, [])

  useEffect(() => {
    if (user) navigate('/mis-parcelas', { replace: true })
  }, [user, navigate])

  // Tras registrarse, esta pestaña espera a que el correo se confirme en cualquier dispositivo.
  useEffect(() => {
    if (!waitToken) return
    let active = true
    const deadline = Date.now() + 60 * 60 * 1000
    const check = async () => {
      if (!active || Date.now() > deadline) return
      try {
        const result = await accountsApi.waitForVerification(waitToken)
        if (active && result.verificado && result.token && result.usuario && result.expira_en_horas) {
          startSession({ token: result.token, usuario: result.usuario, expira_en_horas: result.expira_en_horas })
        }
      } catch {
        // sin conexión momentánea: se reintenta en el siguiente ciclo
      }
    }
    const timer = window.setInterval(check, 4000)
    const onVisible = () => { if (document.visibilityState === 'visible') void check() }
    document.addEventListener('visibilitychange', onVisible)
    return () => { active = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible) }
  }, [waitToken, startSession])

  const update = (key: keyof typeof form) => (value: string | boolean) => setForm((prev) => ({ ...prev, [key]: value }))
  const switchMode = (next: Mode) => { setMode(next); setError(null); setNotice(null); setNeedsVerification(false) }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      if (mode === 'ingresar') {
        await login(form.email, form.password)
      } else if (mode === 'registro') {
        const result = await accountsApi.register({
          email: form.email,
          password: form.password,
          nombre: form.nombre,
          telefono: form.telefono || null,
          acepta_terminos: form.terminos,
          acepta_alertas: form.alertas,
        })
        setWaitEmail(form.email)
        setWaitToken(result.espera)
      } else {
        setNotice((await accountsApi.requestReset(form.email)).mensaje)
      }
    } catch (cause) {
      const message = apiErrorMessage(cause)
      setError(message)
      setNeedsVerification(mode === 'ingresar' && message.startsWith('Confirma tu correo'))
    } finally {
      setBusy(false)
    }
  }

  const resend = async () => {
    try {
      setNotice((await accountsApi.resendVerification(waitEmail || form.email)).mensaje)
      setError(null)
      setNeedsVerification(false)
    } catch (cause) {
      setError(apiErrorMessage(cause))
    }
  }

  const unavailable = status !== null && !status.registro_disponible

  if (waitToken) {
    return (
      <div className="mx-auto max-w-xl space-y-5">
        <PageHeader title="Confirma tu correo" icon={MailCheck} description="Un paso más para activar tus alertas." />
        <Panel title="Revisa tu correo">
          <div className="space-y-3 text-sm text-content" role="status" aria-live="polite">
            <p>Te enviamos un enlace a <strong>{waitEmail}</strong>. Ábrelo en este equipo o en tu celular.</p>
            <p className="flex items-center gap-2 text-secondary">
              <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
              Esperando la confirmación: esta página continuará sola.
            </p>
            <p className="text-xs text-muted">Si no lo ves en unos minutos, revisa la carpeta de spam o promociones.</p>
          </div>
          <div className="mt-4 flex flex-wrap gap-3 text-xs">
            <button type="button" onClick={resend} className="font-semibold text-primary hover:underline">Reenviar el correo</button>
            <button type="button" onClick={() => { setWaitToken(null); switchMode('ingresar') }} className="font-semibold text-secondary hover:underline">Ya confirmé, ingresar con mi contraseña</button>
          </div>
          {notice && <p role="status" className="mt-3 text-xs text-success">{notice}</p>}
          {error && <p role="alert" className="mt-3 text-xs text-danger">{error}</p>}
        </Panel>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-xl space-y-5">
      <PageHeader
        title={mode === 'registro' ? 'Crear cuenta' : mode === 'recuperar' ? 'Recuperar contraseña' : 'Ingresar'}
        description="Registra la ubicación de tus parcelas y recibe alertas de helada y de falta de lluvia para cada cultivo."
        icon={mode === 'registro' ? UserPlus : LogIn}
      />
      <Panel title={mode === 'ingresar' ? 'Ingresa con tu correo' : mode === 'registro' ? 'Tus datos' : 'Te enviaremos un enlace'}>
        {unavailable && (
          <p role="status" className="mb-3 rounded-control border border-alert/30 bg-alert-soft px-3 py-2 text-sm text-content">
            El registro no está disponible en este momento. Inténtalo más tarde.
          </p>
        )}
        <form onSubmit={submit} className="space-y-3" noValidate={false}>
          {mode === 'registro' && (
            <label className={labelClass}>
              Nombre y apellido
              <input required minLength={2} maxLength={120} autoComplete="name" value={form.nombre} onChange={(e) => update('nombre')(e.target.value)} className={inputClass} />
            </label>
          )}
          <label className={labelClass}>
            Correo electrónico
            <input required type="email" autoComplete="email" inputMode="email" value={form.email} onChange={(e) => update('email')(e.target.value)} className={inputClass} />
          </label>
          {mode !== 'recuperar' && (
            <label className={labelClass}>
              Contraseña
              <input
                required
                type="password"
                minLength={mode === 'registro' ? 10 : 1}
                maxLength={128}
                autoComplete={mode === 'registro' ? 'new-password' : 'current-password'}
                value={form.password}
                onChange={(e) => update('password')(e.target.value)}
                aria-describedby={mode === 'registro' ? 'ayuda-clave' : undefined}
                className={inputClass}
              />
              {mode === 'registro' && <span id="ayuda-clave" className="font-normal text-muted">Al menos 10 caracteres. Una frase fácil de recordar funciona bien.</span>}
            </label>
          )}
          {mode === 'registro' && (
            <>
              {status?.sms_disponible && (
                <label className={labelClass}>
                  Celular (opcional, para SMS)
                  <input type="tel" inputMode="tel" autoComplete="tel-national" placeholder="987654321" value={form.telefono} onChange={(e) => update('telefono')(e.target.value)} className={inputClass} />
                </label>
              )}
              <label className="flex items-start gap-2 text-xs text-content">
                <input type="checkbox" required checked={form.terminos} onChange={(e) => update('terminos')(e.target.checked)} className="mt-0.5" />
                <span>Acepto que AgroAlerta guarde mis datos y la ubicación de mis parcelas para calcular alertas, según la <Link to="/privacidad" className="font-semibold text-primary underline">política de privacidad</Link> (Ley 29733).</span>
              </label>
              <label className="flex items-start gap-2 text-xs text-content">
                <input type="checkbox" checked={form.alertas} onChange={(e) => update('alertas')(e.target.checked)} className="mt-0.5" />
                <span>Quiero recibir alertas por correo. Puedo darme de baja en cualquier momento.</span>
              </label>
            </>
          )}
          {error && <p role="alert" className="rounded-control border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-content">{error}</p>}
          {needsVerification && (
            <button type="button" onClick={resend} className="text-xs font-semibold text-primary underline">Reenviar el correo de confirmación</button>
          )}
          {notice && <p role="status" className="rounded-control border border-success/30 bg-success-soft px-3 py-2 text-sm text-content">{notice}</p>}
          <button
            type="submit"
            disabled={busy || unavailable}
            className="inline-flex w-full items-center justify-center gap-2 rounded-control bg-primary px-4 py-2.5 text-sm font-semibold text-on-primary disabled:opacity-50"
          >
            {busy && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />}
            {mode === 'ingresar' ? 'Ingresar' : mode === 'registro' ? 'Crear cuenta' : 'Enviar enlace'}
          </button>
        </form>
        <div className="mt-4 flex flex-wrap justify-between gap-2 text-xs">
          {mode !== 'ingresar' && <button type="button" onClick={() => switchMode('ingresar')} className="font-semibold text-primary hover:underline">Ya tengo cuenta</button>}
          {mode !== 'registro' && <button type="button" onClick={() => switchMode('registro')} className="font-semibold text-primary hover:underline">Crear una cuenta</button>}
          {mode === 'ingresar' && <button type="button" onClick={() => switchMode('recuperar')} className="font-semibold text-secondary hover:underline">Olvidé mi contraseña</button>}
        </div>
      </Panel>
    </div>
  )
}
