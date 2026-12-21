'use client'

// Wraps every page. Outside /login it confirms the session and loads the user's data before
// rendering, so pages can read the store synchronously. Also shows save errors.
import { createContext, useContext, useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { Loader2, AlertTriangle, X } from 'lucide-react'
import { loadStore, clearStore, onSaveResult, UnauthorizedError } from '@/lib/kv'

interface Session { phone: string; logout: () => Promise<void> }
const SessionContext = createContext<Session | null>(null)
export const useSession = () => useContext(SessionContext)

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()
  const isLogin = pathname === '/login'
  const [phone, setPhone] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => onSaveResult(setSaveError), [])

  useEffect(() => {
    if (isLogin || phone) return
    let cancelled = false
    ;(async () => {
      try {
        const me = await fetch('/api/auth/me', { cache: 'no-store' })
        if (me.status === 401) throw new UnauthorizedError()
        const { user } = await me.json()
        await loadStore()
        if (!cancelled) setPhone(user.phone)
      } catch (err) {
        if (cancelled) return
        if (err instanceof UnauthorizedError) {
          router.replace(`/login?next=${encodeURIComponent(pathname)}`)
        } else {
          setError('加载失败，请刷新页面重试')
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [isLogin, phone, pathname, router])

  const logout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' })
    clearStore()
    setPhone(null)
    window.location.href = '/login'
  }

  if (isLogin) return <>{children}</>

  if (!phone) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        {error ? (
          <p className="text-slate-600">{error}</p>
        ) : (
          <Loader2 className="w-8 h-8 text-primary animate-spin" />
        )}
      </div>
    )
  }

  return (
    <SessionContext.Provider value={{ phone, logout }}>
      {children}
      {saveError && (
        <div className="fixed bottom-4 right-4 z-50 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 shadow">
          <AlertTriangle className="w-4 h-4" />
          {saveError}
          <button onClick={() => setSaveError(null)} aria-label="关闭" className="ml-2 text-red-400 hover:text-red-600">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </SessionContext.Provider>
  )
}
