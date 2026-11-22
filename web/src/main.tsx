import { useEffect, useState } from 'react'
import type { ComponentProps, FormEvent, ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table'
import type { ColumnDef } from '@tanstack/react-table'
import { Button } from './components/ui/button'
import { Select } from './components/ui/select'
import './style.css'

type Role = 'seller' | 'admin' | 'superadmin'
type User = {id: number; email: string; role: Role; active: boolean}
type Settings = {timezone: string; currency: 'KZT'}
const names = {seller: 'Продавец', admin: 'Администратор', superadmin: 'Суперадминистратор'}
const passwordHelp = 'Пароль должен содержать от 6 до 72 символов.'
const staffRoles = [{value: 'seller', label: names.seller}, {value: 'admin', label: names.admin}]
const timezones = [...new Set(['Asia/Almaty', 'UTC', ...Intl.supportedValuesOf('timeZone')])].sort()

function emailError(input: HTMLInputElement) {
  const email = input.value.trim()
  return email && !input.validity.typeMismatch && new TextEncoder().encode(email).length <= 254
    ? '' : 'Введите корректный email'
}

function passwordError(value: string, mode: 'login' | 'required' | 'optional') {
  if (mode === 'optional' && value === '') return ''
  if (value === '') return 'Введите пароль'
  const length = [...value].length
  if (mode === 'login') {
    return length > 72 ? 'Пароль должен содержать не больше 72 символов' : ''
  }
  return length < 6 || length > 72 ? passwordHelp : ''
}

function field(form: HTMLFormElement, name: string) {
  return form.elements.namedItem(name) as HTMLInputElement
}

function FieldError({id, message}: {id: string; message: string}) {
  return message && <span id={id} role="alert" className="field-error">{message}</span>
}

function ValidatedInput({id, label, error, validate, onValidation, ...props}: ComponentProps<'input'> & {
  id: string; label: string; error?: string
  validate: (input: HTMLInputElement) => string; onValidation: (message: string) => void
}) {
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    <input {...props} id={id} aria-invalid={!!error} aria-describedby={error ? id + '-error' : undefined}
      onBlur={event => onValidation(validate(event.currentTarget))}
      onChange={event => { if (error) onValidation(validate(event.currentTarget)) }} />
    <FieldError id={id + '-error'} message={error ?? ''} />
  </div>
}

class APIError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

async function api<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const response = await fetch('/api/' + path, {
    method, headers: body ? {'Content-Type': 'application/json'} : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new APIError(response.status, data?.error ?? 'Сервис временно недоступен')
  }
  return response.status === 204 ? undefined as T : response.json()
}

function ErrorMessage({message}: {message: string}) {
  return message && <p role="alert" className="notice error">{message}</p>
}
function Brand() {
  return <span className="brand"><span aria-hidden="true" className="mark">✿</span> Дела Букетные</span>
}
function Login({onLogin}: {onLogin: (user: User) => void}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState({email: '', password: ''})
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const emailInput = field(event.currentTarget, 'email')
    const email = emailInput.value.trim()
    const password = field(event.currentTarget, 'password').value
    const next = {email: emailError(emailInput), password: passwordError(password, 'login')}
    setError('')
    setErrors(next)
    if (next.email || next.password) return
    setBusy(true)
    setError('')
    try {
      onLogin(await api<User>('login', 'POST', {email, password}))
    } catch (e) {
      setError(e instanceof APIError ? e.message : 'Не удалось подключиться к сервису')
    } finally { setBusy(false) }
  }
  return <main className="login">
    <Brand />
    <section className="panel">
      <h1>Вход в магазин</h1>
      <form className="stack" noValidate onSubmit={submit}>
        <ValidatedInput id="login-email" label="Логин (email)" name="email" type="email" autoComplete="username"
          autoCapitalize="none" spellCheck={false} required validate={emailError} error={errors.email}
          onValidation={email => setErrors(current => ({...current, email}))} />
        <ValidatedInput id="login-password" label="Пароль" name="password" type="password" autoComplete="current-password"
          required validate={input => passwordError(input.value, 'login')} error={errors.password}
          onValidation={password => setErrors(current => ({...current, password}))} />
        <ErrorMessage message={error} />
        <Button type="submit" disabled={busy}>{busy ? 'Входим…' : 'Войти'}</Button>
      </form>
      <p className="login-help">Забыли пароль? Сбросить его можно только через администратора.</p>
    </section>
  </main>
}

function Shop({request, editable}: {request: typeof api; editable: boolean}) {
  const [settings, setSettings] = useState<Settings>()
  const [timezone, setTimezone] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    request<Settings>('shop').then(data => {
      setSettings(data)
      setTimezone(data.timezone)
    }).catch(e => setError(e.message))
  }, [request])
  const timezoneOptions = settings && !timezones.includes(settings.timezone)
    ? [settings.timezone, ...timezones] : timezones

  const [timezoneError, setTimezoneError] = useState('')
  const validateTimezone = (value: string) => timezoneOptions.includes(value) ? '' : 'Выберите часовой пояс из списка'

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editable || !settings) return
    const validation = validateTimezone(timezone)
    setTimezoneError(validation)
    if (validation) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const data = await request<Settings>('shop', 'PUT', {timezone})
      setSettings(data)
      setTimezone(data.timezone)
      setMessage('Настройки сохранены')
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  return <section className="panel">
    <h1>Магазин</h1>
    <ErrorMessage message={error} />
    {settings && <form onSubmit={save} className="stack" noValidate>
      <div className="field">
        <label htmlFor="shop-timezone">Часовой пояс</label>
        {editable
          ? <Select id="shop-timezone" value={timezone} onValueChange={value => {
            setTimezone(value); setMessage(''); setError(''); setTimezoneError(validateTimezone(value))
          }} onBlur={() => setTimezoneError(validateTimezone(timezone))} error={timezoneError} options={timezoneOptions.map(zone => ({value: zone, label: zone}))} disabled={busy} />
          : <input id="shop-timezone" value={settings.timezone} readOnly />}
        <FieldError id="shop-timezone-error" message={timezoneError} />
      </div>
      <div><p className="field-title">Валюта</p><p>Казахстанский тенге (₸)</p></div>
      {editable && <Button type="submit" disabled={busy || timezone === settings.timezone}>Сохранить</Button>}
      {message && <p role="status" className="notice">{message}</p>}
    </form>}
  </section>
}

function Staff({request}: {request: typeof api}) {
  const [users, setUsers] = useState<User[]>([])
  const [editing, setEditing] = useState<User>()
  const [creating, setCreating] = useState(false)
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState({email: '', role: '', password: ''})
  const clearErrors = () => { setError(''); setErrors({email: '', role: '', password: ''}) }
  const validateRole = (role: FormDataEntryValue | null) =>
    role === 'seller' || role === 'admin' ? '' : 'Выберите роль сотрудника'
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  useEffect(() => {
    request<User[]>('users').then(setUsers).catch(e => setError(e.message))
  }, [request])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const emailInput = editing ? null : field(event.currentTarget, 'email')
    const email = emailInput?.value.trim() ?? editing?.email
    const role = form.get('role')
    const password = String(form.get('password') ?? '')
    setMessage('')
    setError('')
    const next = {
      email: emailInput ? emailError(emailInput) : '',
      role: validateRole(role),
      password: passwordError(password, editing ? 'optional' : 'required'),
    }
    setErrors(next)
    if (next.email || next.role || next.password) return
    const input = {role, password}
    setBusy(true)
    setError('')
    try {
      const updated = editing
        ? await request<User>('users/' + editing.id, 'PATCH', {
          role: input.role, active: form.get('active') === 'on', ...(input.password ? {password: input.password} : {}),
        })
        : await request<User>('users', 'POST', {...input, email})
      setUsers(current => [...current.filter(user => user.id !== updated.id), updated].sort((a,b) => a.email.localeCompare(b.email)))
      setMessage(editing ? 'Изменения сохранены' : 'Сотрудник добавлен')
      setEditing(undefined)
      setCreating(false)
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  const columns: ColumnDef<User>[] = [
    {header: 'Email', accessorKey: 'email'},
    {header: 'Роль', cell: ({row}) => names[row.original.role]},
    {header: 'Статус', cell: ({row}) => row.original.active ? 'Активен' : 'Отключён'},
    {id: 'actions', header: 'Действия', cell: ({row}) => row.original.role !== 'superadmin' &&
      <Button variant="outline" disabled={busy} onClick={() => {
        setEditing(row.original); setCreating(false); clearErrors(); setMessage('')
      }} aria-label={'Изменить ' + row.original.email}>Изменить</Button>},
  ]
  const table = useReactTable({data: users, columns, getCoreRowModel: getCoreRowModel()})
  return <section className="panel">
    <div className="section-heading"><h1>Пользователи</h1><Button disabled={busy} onClick={() => {
      setEditing(undefined); setCreating(true); clearErrors(); setMessage('')
    }}>Добавить сотрудника</Button></div>
    <ErrorMessage message={error} />
    {message && <p role="status" className="notice">{message}</p>}
    {(creating || editing) && <form className="stack editor" key={editing?.id ?? 'create'} noValidate onSubmit={save}>
      <h2>{editing ? editing.email : 'Новый сотрудник'}</h2>
      {!editing && <ValidatedInput id="employee-email" label="Email" name="email" type="email" required autoComplete="off"
        validate={emailError} error={errors.email} onValidation={email => setErrors(current => ({...current, email}))} />}
      <div className="field">
        <label htmlFor="employee-role">Роль</label>
        <Select id="employee-role" name="role" defaultValue={editing?.role ?? 'seller'} options={staffRoles}
          error={errors.role}
          onValueChange={value => setErrors(current => ({...current, role: validateRole(value)}))}
          onBlur={form => setErrors(current => ({...current, role: validateRole(form ? new FormData(form).get('role') : null)}))} />
        <FieldError id="employee-role-error" message={errors.role} />
      </div>
      <ValidatedInput id="employee-password" label={editing ? 'Новый пароль (необязательно)' : 'Пароль'}
        name="password" type="password" required={!editing} autoComplete="new-password" title={passwordHelp}
        validate={input => passwordError(input.value, editing ? 'optional' : 'required')}
        error={errors.password} onValidation={password => setErrors(current => ({...current, password}))} />
      {editing && <label className="check"><input name="active" type="checkbox" defaultChecked={editing.active} /> Доступ разрешён</label>}
      <div className="actions">
        <Button type="submit" disabled={busy}>Сохранить</Button>
        <Button variant="outline" disabled={busy} onClick={() => {setCreating(false); setEditing(undefined); clearErrors()}}>Отмена</Button>
      </div>
    </form>}
    <div className="table-scroll"><table>
      <thead>{table.getHeaderGroups().map(group => <tr key={group.id}>{group.headers.map(header =>
        <th key={header.id} scope="col">{flexRender(header.column.columnDef.header, header.getContext())}</th>)}</tr>)}</thead>
      <tbody>{table.getRowModel().rows.map(row => <tr key={row.id}>{row.getVisibleCells().map(cell =>
        <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>)}</tr>)}</tbody>
    </table></div>
  </section>
}

function Workspace({user, onSessionEnd}: {user: User; onSessionEnd: () => void}) {
  const [page, setPage] = useState('shop')
  const [error, setError] = useState('')
  const [loggingOut, setLoggingOut] = useState(false)
  const [request] = useState<typeof api>(() => async <T,>(...args: Parameters<typeof api>): Promise<T> => {
    try { return await api<T>(...args) } catch (e) {
      if (e instanceof APIError && e.status === 401) onSessionEnd()
      throw e
    }
  })
  useEffect(() => {
    const check = () => { void request<User>('me').then(current => {
      if (current.role !== user.role) window.location.reload()
    }).catch(() => {}) }
    const poll = window.setInterval(check, 15000)
    window.addEventListener('focus', check)
    return () => {window.clearInterval(poll); window.removeEventListener('focus', check)}
  }, [request, user.role])
  async function logout() {
    setLoggingOut(true)
    setError('')
    try { await request('logout', 'POST'); onSessionEnd() }
    catch (e) { setError((e as Error).message); setLoggingOut(false) }
  }
  return <>
    <header className="top"><Brand /><div className="identity"><span>{user.email}<small>{names[user.role]}</small></span>
      <Button variant="outline" onClick={logout} disabled={loggingOut}>Выйти</Button></div></header>
    <main className="workspace">
      <nav aria-label="Настройки"><p>Настройки</p>
        <Button variant={page === 'shop' ? 'primary' : 'outline'} aria-current={page === 'shop' ? 'page' : undefined} onClick={() => setPage('shop')}>Магазин</Button>
        {user.role === 'superadmin' && <Button variant={page === 'staff' ? 'primary' : 'outline'} aria-current={page === 'staff' ? 'page' : undefined} onClick={() => setPage('staff')}>Пользователи</Button>}
      </nav>
      <div><ErrorMessage message={error} />
        {page === 'staff' && user.role === 'superadmin' ? <Staff request={request} /> : <Shop request={request} editable={user.role !== 'seller'} />}
      </div>
    </main>
  </>
}

function App() {
  const [user, setUser] = useState<User | null>()
  const [error, setError] = useState('')
  useEffect(() => {
    api<User>('me').then(setUser).catch(e => {
      if (e instanceof APIError && e.status === 401) setUser(null)
      else setError('Сервис временно недоступен')
    })
  }, [])
  let content: ReactNode = <main className="login"><Brand /><p role="status">Загрузка…</p></main>
  if (error) content = <main className="login"><Brand /><ErrorMessage message={error} /><Button onClick={() => location.reload()}>Повторить</Button></main>
  else if (user === null) content = <Login onLogin={setUser} />
  else if (user) content = <Workspace user={user} onSessionEnd={() => setUser(null)} />
  return content
}

createRoot(document.getElementById('root')!).render(<App />)
