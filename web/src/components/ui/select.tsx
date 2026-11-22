import { useContext } from 'react'
import { DialogContainer } from './dialog'
import * as SelectPrimitive from '@radix-ui/react-select'

type Option = {value: string; label: string; disabled?: boolean}

export function Select({id, name, value, defaultValue, onValueChange, options, disabled, error, onBlur, required, placeholder = 'Выберите значение'}: {
  id: string
  name?: string
  required?: boolean
  placeholder?: string
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
  options: Option[]
  disabled?: boolean
  error?: string
  onBlur?: (form: HTMLFormElement | null) => void
}) {
  const container = useContext(DialogContainer)
  return <SelectPrimitive.Root name={name} value={value} defaultValue={defaultValue} onValueChange={onValueChange} disabled={disabled} required={required}>
    <SelectPrimitive.Trigger id={id} className="select-trigger" data-slot="select-trigger"
      aria-invalid={!!error} aria-describedby={error ? id + '-error' : undefined}
      onBlur={event => onBlur?.(event.currentTarget.form)}>
      <SelectPrimitive.Value placeholder={placeholder} />
      <SelectPrimitive.Icon className="select-icon" aria-hidden="true">⌄</SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
    <SelectPrimitive.Portal container={container ?? undefined}>
      <SelectPrimitive.Content position="popper" sideOffset={4} className="select-content" data-slot="select-content">
        <SelectPrimitive.ScrollUpButton className="select-scroll" aria-hidden="true">⌃</SelectPrimitive.ScrollUpButton>
        <SelectPrimitive.Viewport className="select-viewport">
          {options.map(option => <SelectPrimitive.Item key={option.value} value={option.value} disabled={option.disabled} className="select-item">
            <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
            <SelectPrimitive.ItemIndicator className="select-indicator" aria-hidden="true">✓</SelectPrimitive.ItemIndicator>
          </SelectPrimitive.Item>)}
        </SelectPrimitive.Viewport>
        <SelectPrimitive.ScrollDownButton className="select-scroll" aria-hidden="true">⌄</SelectPrimitive.ScrollDownButton>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  </SelectPrimitive.Root>
}
