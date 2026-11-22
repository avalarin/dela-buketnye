import type { ComponentProps } from 'react'
import { cn } from '../../lib/utils'

export function Button({className, variant = 'primary', type = 'button', ...props}: ComponentProps<'button'> & {variant?: 'primary' | 'outline'}) {
  return <button data-slot="button" type={type} className={cn('button', 'button-' + variant, className)} {...props} />
}
