import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import type { ReactNode } from 'react'

const ToastContext = createContext<((message: string) => void) | null>(null)

export function useToast() {
  const show = useContext(ToastContext)
  if (!show) throw new Error('ToastProvider is required')
  return show
}

export function ToastProvider({children}: {children: ReactNode}) {
  const [toast, setToast] = useState<{message: string; id: number}>()
  useEffect(() => {
    if (!toast) return
    const timeout = window.setTimeout(() => setToast(undefined), 5000)
    return () => window.clearTimeout(timeout)
  }, [toast])

  const show = useCallback((message: string) => {
    setToast(previous => ({message, id: (previous?.id ?? 0) + 1}))
  }, [])
  return <ToastContext.Provider value={show}>
    {children}
    <div className="toast-viewport" role="status">
      {toast && <div className="toast" key={toast.id}>{toast.message}</div>}
    </div>
  </ToastContext.Provider>
}
