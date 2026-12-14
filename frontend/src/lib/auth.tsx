import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { accountsApi, clearSession, readSession, saveSession, type AccountUser, type SessionResponse } from '../services/accountsApi'

interface AuthState {
  user: AccountUser | null
  loading: boolean
  login: (email: string, password: string) => Promise<void>
  startSession: (session: SessionResponse) => void
  logout: () => void
  setUser: (user: AccountUser) => void
}

const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AccountUser | null>(null)
  const [loading, setLoading] = useState(() => readSession() !== null)

  useEffect(() => {
    if (!readSession()) return
    accountsApi.me()
      .then(setUser)
      .catch(() => { clearSession(); setUser(null) })
      .finally(() => setLoading(false))
  }, [])

  const startSession = useCallback((session: SessionResponse) => {
    saveSession(session.token, session.expira_en_horas)
    setUser(session.usuario)
    setLoading(false)
  }, [])

  const login = useCallback(async (email: string, password: string) => {
    startSession(await accountsApi.login(email, password))
  }, [startSession])

  const logout = useCallback(() => {
    clearSession()
    setUser(null)
  }, [])

  const value = useMemo(() => ({ user, loading, login, startSession, logout, setUser }), [user, loading, login, startSession, logout])
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useAuth debe usarse dentro de AuthProvider')
  return value
}
