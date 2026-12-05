import type {ReactNode} from 'react'

type PageProps = {
  title: string
  description?: string
  actions?: ReactNode
  className?: string
  children: ReactNode
}

export function SectionPage({title, description, actions, className = '', children}: PageProps) {
  return <section className={`section-page ${className}`.trimEnd()}>
    <header className="page-heading">
      <div><h1>{title}</h1>{description && <p>{description}</p>}</div>
      {actions}
    </header>
    {children}
  </section>
}

export function PanelPage({title, panelClassName = '', children}: {
  title: string
  panelClassName?: string
  children: ReactNode
}) {
  return <SectionPage title={title}>
    <div className={`panel ${panelClassName}`.trimEnd()}>{children}</div>
  </SectionPage>
}
