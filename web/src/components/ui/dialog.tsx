import { createContext, useEffect, useId, useRef, useState } from 'react'
import type { MouseEvent, ReactNode } from 'react'

export const DialogContainer = createContext<HTMLDialogElement | null>(null)

function onBackdrop(event: MouseEvent<HTMLDialogElement>) {
  if (event.target !== event.currentTarget) return false
  const rect = event.currentTarget.getBoundingClientRect()
  return event.clientX < rect.left || event.clientX >= rect.right || event.clientY < rect.top || event.clientY >= rect.bottom
}

export function Dialog({title, busy, onDismiss, children, className}: {
  title: string; busy?: boolean; onDismiss: () => void; children: ReactNode; className?: string
}) {
  const [element, setElement] = useState<HTMLDialogElement | null>(null)
  const backdropPress = useRef(false)
  const titleId = useId()

  useEffect(() => {
    if (!element) return
    const opener = document.activeElement
    element.showModal()
    return () => {
      element.close()
      queueMicrotask(() => {
        if (!element.open && opener instanceof HTMLElement && opener.isConnected) opener.focus()
      })
    }
  }, [element])

  return <dialog ref={setElement} className={className ? `modal ${className}` : 'modal'} aria-labelledby={titleId}
    onPointerDown={event => {
      backdropPress.current = event.isPrimary && event.button === 0 && !busy && onBackdrop(event)
    }}
    onPointerCancel={() => { backdropPress.current = false }}
    onClick={event => {
      const pressedBackdrop = backdropPress.current
      backdropPress.current = false
      if (busy || !pressedBackdrop || !onBackdrop(event)) return
      event.stopPropagation()
      onDismiss()
    }}
    onCancel={event => {
      event.preventDefault()
      event.stopPropagation()
      if (!busy) onDismiss()
    }}>
    <h2 id={titleId}>{title}</h2>
    <DialogContainer.Provider value={element}>{children}</DialogContainer.Provider>
  </dialog>
}
