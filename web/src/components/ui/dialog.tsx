import { createContext, useEffect, useId, useState } from 'react'
import type { ReactNode } from 'react'

export const DialogContainer = createContext<HTMLDialogElement | null>(null)

export function Dialog({title, busy, onDismiss, children}: {
  title: string; busy?: boolean; onDismiss: () => void; children: ReactNode
}) {
  const [element, setElement] = useState<HTMLDialogElement | null>(null)
  const titleId = useId()

  useEffect(() => {
    if (!element) return
    const opener = document.activeElement
    element.showModal()
    return () => {
      element.close()
      if (opener instanceof HTMLElement) opener.focus()
    }
  }, [element])

  return <dialog ref={setElement} className="modal" aria-labelledby={titleId} onCancel={event => {
    event.preventDefault()
    if (!busy) onDismiss()
  }}>
    <h2 id={titleId}>{title}</h2>
    <DialogContainer.Provider value={element}>{children}</DialogContainer.Provider>
  </dialog>
}
