import {PanelPage} from './components/section-page'
import {inventoryRequestBody} from './inventory-model'
import {Inventory} from './inventory'
import {ClientAccess} from './client-access'
import {ClientDialog, Clients, Loyalty, Reports} from './loyalty'
import { useEffect, useState } from 'react'
import type { ComponentProps, FormEvent, ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table'
import type { ColumnDef } from '@tanstack/react-table'
import { Button } from './components/ui/button'
import { Dialog } from './components/ui/dialog'
import { ToastProvider, useToast } from './components/ui/toast'
import { Select } from './components/ui/select'
import { Categories } from './categories'
import { Stock, stockPages } from './stock'
import { Commerce, commercePages } from './commerce'
import type { StockPage } from './stock'
import { Dashboard } from './dashboard'
import { RouteLink } from './components/route-link'
import { SidebarIcon } from './components/sidebar-icon'
import './style.css'

type Role = 'seller' | 'admin' | 'superadmin'
type User = {id: number; email: string; role: Role; active: boolean}
type Settings = {timezone: string; currency: 'KZT'; markup: string}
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
    method, ...(body ? path === 'inventory' ? await inventoryRequestBody(body) : {headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)} : {}),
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

function Shop({request}: {request: typeof api}) {
  const [settings, setSettings] = useState<Settings>()
  const [editing, setEditing] = useState(false)
  const [timezone, setTimezone] = useState('')
  const [markup, setMarkup] = useState('')
  const [busy, setBusy] = useState(false)
  const showToast = useToast()
  const [error, setError] = useState('')
  useEffect(() => {
    request<Settings>('shop').then(data => {
      setSettings(data)
      setTimezone(data.timezone)
      setMarkup(data.markup)
    }).catch(e => setError(e.message))
  }, [request])
  const timezoneOptions = settings && !timezones.includes(settings.timezone)
    ? [settings.timezone, ...timezones] : timezones

  const [timezoneError, setTimezoneError] = useState('')
  const validateTimezone = (value: string) => timezoneOptions.includes(value) ? '' : 'Выберите часовой пояс из списка'

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!settings) return
    const validation = validateTimezone(timezone)
    setTimezoneError(validation)
    if (validation) return
    setBusy(true)
    setError('')
    try {
      const data = await request<Settings>('shop', 'PUT', {timezone, markup: markup === settings.markup ? undefined : markup.replace(',', '.')})
      setSettings(data)
      setTimezone(data.timezone)
      setMarkup(data.markup)
      setEditing(false)
      showToast('Настройки сохранены')
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  return <PanelPage title="Магазин">
    {!settings && !error && <p role="status">Загрузка…</p>}
    {!editing && <ErrorMessage message={error} />}
    {settings && <div className="stack">
      <div><p className="field-title">Часовой пояс</p><p>{settings.timezone}</p></div>
      <div><p className="field-title">Общая наценка, %</p><p>{settings.markup}</p></div>
      <div><p className="field-title">Валюта</p><p>Казахстанский тенге (₸)</p></div>
      <Button onClick={() => {
        setTimezone(settings.timezone); setMarkup(settings.markup)
        setTimezoneError(''); setError(''); setEditing(true)
      }}>Изменить настройки</Button>
    </div>}
    {settings && editing && <Dialog title="Настройки магазина" busy={busy} onDismiss={() => {setEditing(false); setError('')}}>
      <form onSubmit={save} className="stack" noValidate>
        <ErrorMessage message={error} />
        <div className="field">
          <label htmlFor="shop-timezone">Часовой пояс</label>
          <Select id="shop-timezone" value={timezone} onValueChange={value => {
              setTimezone(value); setError(''); setTimezoneError(validateTimezone(value))
            }} onBlur={() => setTimezoneError(validateTimezone(timezone))} error={timezoneError} options={timezoneOptions.map(zone => ({value: zone, label: zone}))} disabled={busy} />
          <FieldError id="shop-timezone-error" message={timezoneError} />
        </div>
        <div className="field"><label htmlFor="shop-markup">Общая наценка, %</label>
          <input id="shop-markup" inputMode="decimal" value={markup} disabled={busy}
            onChange={e => {setMarkup(e.target.value); setError('')}} />
        </div>
        <div className="actions">
          <Button type="submit" disabled={busy || (timezone === settings.timezone && markup === settings.markup)}>Сохранить</Button>
          <Button variant="outline" disabled={busy} onClick={() => {setEditing(false); setError('')}}>Отмена</Button>
        </div>
      </form>
    </Dialog>}
  </PanelPage>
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
  const showToast = useToast()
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
      showToast(editing ? 'Изменения сохранены' : 'Сотрудник добавлен')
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
        setEditing(row.original); setCreating(false); clearErrors()
      }} aria-label={'Изменить ' + row.original.email}>Изменить</Button>},
  ]
  const dismiss = () => {setCreating(false); setEditing(undefined); clearErrors()}
  const table = useReactTable({data: users, columns, getCoreRowModel: getCoreRowModel()})
  return <PanelPage title="Пользователи" panelClassName="stock">
    <Button disabled={busy} onClick={() => {
      setEditing(undefined); setCreating(true); clearErrors()
    }}>Добавить сотрудника</Button>
    {!(creating || editing) && <ErrorMessage message={error} />}
    {(creating || editing) && <Dialog title={editing ? editing.email : 'Новый сотрудник'} busy={busy} onDismiss={dismiss}>
      <form className="stack" key={editing?.id ?? 'create'} noValidate onSubmit={save}>
        <ErrorMessage message={error} />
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
          <Button variant="outline" disabled={busy} onClick={dismiss}>Отмена</Button>
        </div>
      </form>
    </Dialog>}
    <div className="table-scroll"><table>
      <thead>{table.getHeaderGroups().map(group => <tr key={group.id}>{group.headers.map(header =>
        <th key={header.id} scope="col">{flexRender(header.column.columnDef.header, header.getContext())}</th>)}</tr>)}</thead>
      <tbody>{table.getRowModel().rows.map(row => <tr key={row.id}>{row.getVisibleCells().map(cell =>
        <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>)}</tr>)}</tbody>
    </table></div>
  </PanelPage>
}

function currentPath() {
  // Support bookmarks from releases that used hash routing.
  return location.pathname === '/' && location.hash ? '/' + location.hash.slice(1) : location.pathname + location.search
}

const detailPath = /^\/(clients|bouquets)\/([0-9]+)\/?$/

function Workspace({user, onSessionEnd}: {user: User; onSessionEnd: () => void}) {
  const [route, setRoute] = useState(currentPath)
  const [clientRevision, refreshClients] = useState(0)
  useEffect(() => {
    const update = () => setRoute(currentPath())
    window.addEventListener('popstate', update)
    window.addEventListener('hashchange', update)
    return () => {
      window.removeEventListener('popstate', update)
      window.removeEventListener('hashchange', update)
    }
  }, [])

  const admin = user.role !== 'seller'
  const settingsPages = admin
    ? [['shop', 'Магазин'], ['loyalty', 'Бонусная программа'], ['categories', 'Категории товаров'], ...(user.role === 'superadmin' ? [['staff', 'Пользователи']] : [])]
    : []
  const warehousePages = Object.entries(stockPages).filter(([key]) => key !== 'receipts' || admin)
  if (admin) warehousePages.splice(warehousePages.findIndex(([key]) => key === 'movements'), 0, ['inventory', 'Инвентаризация'])
  const detail = detailPath.exec(route.split('?')[0])
  const detailFrom: string | undefined = detail ? history.state?.detailFrom : undefined
  const background = detail ? detailFrom ?? '/' + detail[1] : route
  const [pathname, query = ''] = background.split(/\?(.*)/s)
  const [, section, ...segments] = pathname.split('/')
  const subpage = segments.filter(Boolean).join('/')
  const sellingPages = [...Object.entries(commercePages), ['clients', 'Клиенты']]
  const reportPages = admin ? [['reports', 'Отчёты']] : []
  const pages = [...settingsPages, ...warehousePages, ...sellingPages, ...reportPages]
  const page = !section || pages.some(([key]) => key === section) ? section : admin ? 'shop' : 'products'
  const assemblyFromDashboard = page === 'bouquets' && /^new(?:\/|$)/.test(subpage) && history.state?.assemblyFromDashboard === true
  const selling = page in commercePages
  const path = '/' + page + ((page === 'receipts' || page === 'clients' || selling) && subpage ? '/' + subpage : '')
  const canonical = detail ? route : path + (query ? '?' + query : '')

  function dismissDetail() {
    if (detailFrom) history.back()
    else if (detail) navigate(detail[1], true)
  }
  const bouquetPreview = detail?.[1] === 'bouquets' ? {id: detail[2], onDismiss: dismissDetail} : undefined

  function navigate(value: string, replace = false) {
    const next = '/' + value
    if (currentPath() === next && !location.hash) return
    if (replace) history.replaceState(null, '', next)
    else {
      const target = new URL(next, location.origin)
      const opensBatches = target.pathname === '/batches' && target.searchParams.has('product') &&
        (page === '' || (page === 'batches' && !new URLSearchParams(query).has('product')))
      const state = detailPath.test(target.pathname) ? {detailFrom: background}
        : opensBatches ? {openedBatches: true}
        : page === '' && /^bouquets\/new(?:\/|$)/.test(value) ? {assemblyFromDashboard: true} : null
      history.pushState(state, '', next)
    }
    setRoute(next)
  }

  useEffect(() => {
    if (location.pathname + location.search === canonical && !location.hash) return
    history.replaceState(null, '', canonical)
    setRoute(canonical)
  }, [canonical, route])

  function navigationLink([key, label]: string[]) {
    return <RouteLink key={key} className="nav-link" href={'/' + key} navigate={navigate}
      aria-current={page === key ? 'page' : undefined}><SidebarIcon section={key} /><span>{label}</span></RouteLink>
  }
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
  return <div className="app-shell">
    <aside className="sidebar" aria-label="Меню магазина">
      <Brand />
      <nav aria-label="Разделы приложения">
        {navigationLink(['', 'Главная'])}
        <p>Работа магазина</p>
        {sellingPages.map(navigationLink)}
        <p>Учёт</p>
        {warehousePages.map(navigationLink)}
        {reportPages.map(navigationLink)}
        {admin && <><p>Настройки</p>{settingsPages.map(navigationLink)}</>}
      </nav>
      <div className="identity"><span>{user.email}<small>{names[user.role]}</small></span>
        <Button variant="outline" onClick={logout} disabled={loggingOut}><SidebarIcon section="logout" />Выйти</Button></div>
    </aside>
    <ClientAccess.Provider value={{admin, revision: clientRevision, changed: () => refreshClients(value => value + 1)}}>
    <main className="workspace"><ErrorMessage message={error} />
      {(page === '' || assemblyFromDashboard) && <Dashboard bouquetPreview={bouquetPreview} request={request} admin={admin} query={query} navigate={navigate} />}
      {page === '' ? null : page === 'staff' ? <Staff request={request} /> : page === 'categories' ? <Categories request={request} /> : page === 'shop'
        ? <Shop request={request} />
        : page === 'inventory' && admin ? <Inventory request={request} />
        : page === 'clients' ? <Clients request={request} navigate={navigate} />
        : page === 'loyalty' ? <Loyalty navigate={navigate} request={request} /> : page === 'reports' ? <Reports request={request} />
        : selling ? <Commerce bouquetPreview={bouquetPreview} key={page} userId={user.id} page={page as keyof typeof commercePages} subpage={subpage} request={request} admin={admin} navigate={navigate} onDismissAssembly={assemblyFromDashboard ? () => history.back() : undefined} />
        : <Stock key={page} page={page as StockPage} request={request} admin={admin} query={query} draftRoute={page === 'receipts' ? subpage : undefined} navigate={navigate} />}
      {detail?.[1] === 'clients' && <ClientDialog key={detail[2]} id={detail[2]} request={request} navigate={navigate} onDismiss={dismissDetail} />}
    </main>
    </ClientAccess.Provider>
  </div>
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
  else if (user) content = <ToastProvider><Workspace user={user} onSessionEnd={() => setUser(null)} /></ToastProvider>
  return content
}

createRoot(document.getElementById('root')!).render(<App />)
