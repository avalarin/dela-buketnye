import type {ComponentProps} from 'react'
import type {Navigate} from '../commerce'

export function RouteLink({href, navigate, ...props}: ComponentProps<'a'> & {href: string; navigate: Navigate}) {
  return <a {...props} href={href} onClick={event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    navigate(href.slice(1))
  }} />
}
