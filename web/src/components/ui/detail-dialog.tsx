import type {ReactNode} from 'react'
import {Button} from './button'
import {Dialog} from './dialog'

export function DetailDialog({title, children, onDismiss, actions, closeLabel = 'Закрыть', busy}: {
  title: string; children: ReactNode; onDismiss: () => void; actions?: ReactNode; closeLabel?: string; busy?: boolean
}) {
  return <Dialog title={title} className="detail-dialog" onDismiss={onDismiss} busy={busy}>
    <div className="detail-body">{children}</div>
    <footer className="actions detail-footer">{actions}
      <Button variant="outline" onClick={onDismiss} disabled={busy}>{closeLabel}</Button>
    </footer>
  </Dialog>
}
