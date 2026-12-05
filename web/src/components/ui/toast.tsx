import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'

const ToastContext = createContext<((message: string) => void) | null>(null)
const ToastHostContext = createContext<((host: HTMLDivElement | null) => void) | null>(null)

export function DialogToastViewport() {
  const setHost = useContext(ToastHostContext)
  return <div ref={setHost} className="toast-viewport" role="status" />
}

export function useToast() {
  const show = useContext(ToastContext)
  if (!show) throw new Error('ToastProvider is required')
  return show
}

export function ToastProvider({children}: {children: ReactNode}) {
  const [toast, setToast] = useState<{message: string; id: number}>()
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!toast) return
    const timeout = window.setTimeout(() => setToast(undefined), 5000)
    return () => window.clearTimeout(timeout)
  }, [toast])

  const show = useCallback((message: string) => {
    setToast(previous => ({message, id: (previous?.id ?? 0) + 1}))
  }, [])
  const content = toast && <div className="toast" key={toast.id}>{toast.message}</div>
  return <ToastContext.Provider value={show}>
    <ToastHostContext.Provider value={setHost}>{children}</ToastHostContext.Provider>
    {host ? createPortal(content, host) : <div className="toast-viewport" role="status">{content}</div>}
  </ToastContext.Provider>
}
