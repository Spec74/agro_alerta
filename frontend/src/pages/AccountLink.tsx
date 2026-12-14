import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { CheckCircle2, Loader2, MailX, ShieldCheck } from 'lucide-react'
import { PageHeader, Panel } from '../components/ui'
import { accountsApi, apiErrorMessage } from '../services/accountsApi'

type Mode = 'verificar' | 'restablecer' | 'baja'

const TITLES: Record<Mode, string> = {
  verificar: 'Confirmar correo',
  restablecer: 'Nueva contraseña',
  baja: 'Dejar de recibir alertas',
}

/** Destino de los enlaces de los correos: verificar, restablecer contraseña y darse de baja. */
export default function AccountLink({ mode }: { mode: Mode }) {
  const [params] = useSearchParams()
  const token = params.get('token') ?? ''
  const [state, setState] = useState<'idle' | 'busy' | 'ok' | 'error'>(mode === 'restablecer' ? 'idle' : 'busy')
  const [message, setMessage] = useState('')
  const [password, setPassword] = useState('')
  const started = useRef(false)
  const { startSession } = useAuth()
  const navigate = useNavigate()

  useEffect(() => {
    if (mode === 'restablecer' || started.current) return
    started.current = true
    if (mode === 'verificar') {
      accountsApi.verify(token)
        .then((result) => {
          startSession(result)
          setMessage('Correo confirmado. Ya ingresaste; te llevamos a tus parcelas…')
          setState('ok')
          window.setTimeout(() => navigate('/mis-parcelas', { replace: true }), 1500)
        })
        .catch((cause) => { setMessage(apiErrorMessage(cause, 'El enlace no es válido.')); setState('error') })
      return
    }
    accountsApi.unsubscribe(token)
      .then((result) => { setMessage(result.mensaje); setState('ok') })
      .catch((cause) => { setMessage(apiErrorMessage(cause, 'El enlace no es válido.')); setState('error') })
  }, [mode, token, startSession, navigate])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setState('busy')
    try {
      setMessage((await accountsApi.resetPassword(token, password)).mensaje)
      setState('ok')
    } catch (cause) {
      setMessage(apiErrorMessage(cause))
      setState('error')
    }
  }

  return (
    <div className="mx-auto max-w-xl space-y-5">
      <PageHeader eyebrow="Cuenta" title={TITLES[mode]} icon={mode === 'baja' ? MailX : ShieldCheck} description="AgroAlerta Ayacucho" />
      <Panel title={TITLES[mode]}>
        {!token && <p role="alert" className="text-sm text-danger">Falta el código del enlace. Ábrelo desde el correo.</p>}
        {token && mode === 'restablecer' && state !== 'ok' && (
          <form onSubmit={submit} className="space-y-3">
            <label className="flex flex-col gap-1 text-xs font-semibold text-secondary">
              Contraseña nueva
              <input required type="password" minLength={10} maxLength={128} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className="rounded-control border border-border bg-app px-3 py-2 text-sm text-content" />
              <span className="font-normal text-muted">Al menos 10 caracteres. Al cambiarla se cierran las sesiones abiertas.</span>
            </label>
            <button type="submit" disabled={state === 'busy'} className="inline-flex items-center gap-2 rounded-control bg-primary px-4 py-2 text-sm font-semibold text-on-primary disabled:opacity-50">
              {state === 'busy' && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />}Guardar contraseña
            </button>
          </form>
        )}
        {token && state === 'busy' && mode !== 'restablecer' && (
          <p className="flex items-center gap-2 text-sm text-secondary" aria-busy="true"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />Procesando…</p>
        )}
        {state === 'ok' && (
          <p role="status" className="flex items-start gap-2 text-sm text-content"><CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 text-success" />{message}</p>
        )}
        {state === 'error' && <p role="alert" className="mt-3 text-sm text-danger">{message}</p>}
        {(state === 'ok' || state === 'error') && (
          <Link to={mode === 'restablecer' && state === 'ok' ? '/cuenta' : '/mis-parcelas'} className="mt-4 inline-block text-sm font-semibold text-primary hover:underline">
            {mode === 'restablecer' && state === 'ok' ? 'Ir a ingresar' : 'Ir a mis parcelas'}
          </Link>
        )}
      </Panel>
    </div>
  )
}
