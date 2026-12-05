import {PanelPage} from './components/section-page'
import {ClientAccess} from './client-access'
import kaspiImage from './assets/KKS.F.png?no-inline'
import cardImage from './assets/icons8-visa-80.png?no-inline'
import cashImage from './assets/icons8-cash-80.png?no-inline'
import {ItemName, ProductName} from './thumbnail'
import {ClientPicker, displayPhone} from './loyalty'
import type {Client, ClientSummary, LoyaltySettings} from './loyalty'
import {useContext, useEffect, useId, useRef, useState} from 'react'
import {createPortal} from 'react-dom'
import type {FormEvent, ReactNode} from 'react'
import {RouteLink} from './components/route-link'
import {Button} from './components/ui/button'
import {Dialog} from './components/ui/dialog'
import {DetailDialog} from './components/ui/detail-dialog'
import {Grid} from './components/ui/grid'
import {Select} from './components/ui/select'
import {useToast} from './components/ui/toast'
import {cents} from './stock'
import {money} from './lib/money'
import type {Batch, Product, Request} from './stock'

export const commercePages = {sales: 'Продажи', bouquets: 'Витрина', recipes: 'Рецепты'}
type Page = keyof typeof commercePages
export type Navigate = (route: string, replace?: boolean) => void

type BatchChoice = {batch_id: number; quantity: number}
type Component = {product_id: number; quantity: number; batches?: BatchChoice[]}
type Allocation = BatchChoice & {product_id: number; name: string; cost: number; retail: number}
export type Recipe = {id: number; name: string; fee: number; components: Component[]}
type AssemblyPart = Component & {unit_price?: number}
type Assembly = {recipe_id: number; name: string; fee: number; price: number | null; recommendation?: number; components: AssemblyPart[]}
export type Bouquet = {id: number; name: string; price: number; cost: number; recommendation: number; fee: number; components: Allocation[]}
type SaleLine = {name: string; quantity: number; returned: number; price: number; cost: number; bouquet_id?: number; allocations: Allocation[]}
type SaleChoice = (Component | {bouquet_id: number; quantity: number} | {assembly: Assembly; quantity: number}) & {unit_price?: number}
type SaleEvent = {id: number; kind: string; author: string; created_at: string; delta: number; details: {
  previous_payment?: string; payment?: string; comment?: string; returns?: ReturnChoice[]; added?: SaleLine[]
  bonus_restored?: number; cash_refund?: number; bonus_earned_delta?: number; refund: number; returned_cost: number; total: number; previous_total: number
}}
type Sale = {client_id: number | null; bonus_spent: number; bonus_earned: number; bonus_remaining: number; id: number; author: string; created_at: string; payment: string; version: number; total: number; cost: number; discount: number; lines: SaleLine[]; events: SaleEvent[]}
type Model = {products: Product[]; batches: Batch[]; recipes: Recipe[]; bouquets: Bouquet[]; sales: Sale[]; clients: ClientSummary[]; timezone: string}
type Disposition = {outcome: string; salvage?: BatchChoice[]}
type ReturnChoice = Disposition & {line: number; quantity: number}
type Save = (endpoint: string, body: object, success: string, next?: string, method?: string) => Promise<boolean>

const paymentLabels: Record<string, string> = {kaspi: 'Kaspi', card: 'Карта', cash: 'Наличные'}
const maxSaleTotal = 1_000_000_000_000_000
const eventLabels: Record<string, string> = {payment: 'Способ оплаты', return: 'Возврат', adjustment: 'Корректировка'}
const outcomeLabels: Record<string, string> = {display: 'Вернуть на витрину', dismantle: 'Разобрать', discard: 'Списать целиком'}
const options = (items: Record<string, string>) => Object.entries(items).map(([value, label]) => ({value, label}))
const emptyPart = (): Component => ({product_id: 0, quantity: 1})
const remaining = (line: SaleLine) => line.quantity - line.returned
const outstanding = (sale: Sale) => sale.lines.reduce((sum, line) => sum + remaining(line) * line.price, 0) - sale.discount
const date = (value: string, timeZone: string) => new Date(value).toLocaleString('ru', {timeZone})

function ErrorText({error}: {error: string}) {
  return error ? <p className="error" role="alert">{error}</p> : null
}

function Choice({label, value, onChange, choices}: {label: string; value: string; onChange: (value: string) => void; choices: {value: string; label: string}[]}) {
  const id = useId()
  return <label htmlFor={id}>{label}<Select id={id} value={value} onValueChange={onChange} options={choices} /></label>
}

function Amount({label, value, onChange, required = false, max = 10_000_000_000}: {
  label: string; value: string; onChange: (value: string) => void; required?: boolean; max?: number
}) {
  const [touched, touch] = useState(false)
  const id = useId()
  const parsed = cents(value, max)
  const error = touched && ((required && !value) || (!!value && !Number.isFinite(parsed)))
  return <label>{label}<input inputMode="decimal" value={value} required={required} pattern="[0-9]+([.,][0-9]{1,2})?"
    aria-invalid={error} aria-describedby={error ? id : undefined}
    onBlur={event => {
      touch(true)
      event.currentTarget.setCustomValidity(value && !Number.isFinite(parsed) ? 'Проверьте сумму' : '')
    }} onChange={event => {event.currentTarget.setCustomValidity(''); onChange(event.target.value)}} />
    {error && <span className="field-error" id={id}>Проверьте сумму в тенге</span>}
  </label>
}

function Quantity({label, value, onChange, min = 1, max = 10000}: {
  label: string; value: number; onChange: (value: number) => void; min?: number; max?: number
}) {
  return <label>{label}<input type="number" step="1" min={min} max={max} required value={Number.isNaN(value) ? '' : value}
    onChange={event => onChange(event.target.valueAsNumber)} /></label>
}

function Payment({payment, onChange}: {payment: string; onChange: (value: string) => void}) {
  return <Choice label="Способ оплаты" value={payment} onChange={onChange} choices={options(paymentLabels)} />
}

function fifo(batches: Batch[], quantity: number) {
  const result: BatchChoice[] = []
  for (const batch of batches) {
    if (!(quantity > 0)) break
    const used = Math.min(quantity, batch.remaining)
    if (used > 0) result.push({batch_id: batch.id, quantity: used})
    quantity -= used
  }
  return result
}

function BatchEditor({part, batches, onChange}: {
  part: Component; batches: Batch[]; onChange: (choices?: BatchChoice[]) => void
}) {
  const available = batches.filter(batch => batch.product_id === part.product_id &&
    (batch.remaining > 0 || part.batches?.some(pick => pick.batch_id === batch.id)))
  const selected = part.batches ?? fifo(available, part.quantity)
  const total = selected.reduce((sum, item) => sum + item.quantity, 0)
  const cost = selected.reduce((sum, item) => sum + (batches.find(b => b.id === item.batch_id)?.cost ?? 0) * (item.quantity || 0), 0)
  return <div className="stock-fields batch-fields">
    <p>{part.batches ? 'Партии выбраны вручную' : 'Предложены старейшие доступные партии'} · Себестоимость {money(cost)}</p>
    {available.map(batch => <Quantity key={batch.id}
      label={`Партия №${batch.id} · ${batch.received} · ${batch.reference} · доступно ${batch.remaining}`}
      value={selected.find(item => item.batch_id === batch.id)?.quantity ?? 0}
      min={0} max={Math.min(10000, batch.remaining)} onChange={quantity => {
        const rest = selected.filter(item => item.batch_id !== batch.id)
        if (quantity !== 0) rest.push({batch_id: batch.id, quantity})
        onChange(rest)
      }} />)}
    {total !== part.quantity && <p className="field-error">По партиям выбрано {total || 0} из {part.quantity || 0}</p>}
    {part.batches && <Button variant="outline" onClick={() => onChange()}>Выбрать старейшие партии</Button>}
  </div>
}

function RecipeEditor({model, recipe, onSave, onCancel, busy, error}: {
  model: Model; recipe?: Recipe; onSave: (recipe: Pick<Recipe, 'name' | 'fee' | 'components'>) => void
  onCancel: () => void; busy: boolean; error: string
}) {
  const [name, setName] = useState(recipe?.name ?? '')
  const [parts, setParts] = useState(recipe?.components ?? [emptyPart()])
  const [fee, setFee] = useState(String((recipe?.fee ?? 0) / 100))
  const [validation, setValidation] = useState('')
  function change(index: number, part: Component) {
    setParts(parts.map((item, i) => i === index ? part : item))
  }
  return <form className="stack" onSubmit={event => {
    event.preventDefault()
    const feeCents = cents(fee)
    if (!name.trim() || !Number.isFinite(feeCents) || parts.some(part => !part.product_id)) {
      setValidation('Укажите название, доплату и выберите товары')
      return
    }
    setValidation('')
    onSave({name, fee: feeCents, components: parts})
  }}>
    <label>Название<input required maxLength={120} value={name} onChange={e => setName(e.target.value)} /></label>
    {parts.map((part, index) => <fieldset className="receipt-line" key={index}><legend>Компонент {index + 1}</legend>
      <div className="stock-fields">
        <Choice label={`Товар компонента ${index + 1}`} value={String(part.product_id || '')}
          onChange={product => change(index, {product_id: Number(product), quantity: part.quantity})}
          choices={model.products.filter(p => p.id === part.product_id || !parts.some(item => item.product_id === p.id))
            .map(p => ({value: String(p.id), label: p.name}))} />
        <Quantity label={`Количество компонента ${index + 1}`} value={part.quantity}
          onChange={quantity => change(index, {...part, quantity})} />
      </div>
      <Button variant="outline" disabled={parts.length === 1} onClick={() => setParts(parts.filter((_, i) => i !== index))}>Удалить компонент</Button>
    </fieldset>)}
    <Button variant="outline" disabled={parts.length >= 40 || parts.length >= model.products.length}
      onClick={() => setParts([...parts, emptyPart()])}>Добавить компонент</Button>
    <Amount label="Доплата за сборку, ₸" value={fee} onChange={setFee} required />
    <ErrorText error={validation || error} />
    <div className="actions"><Button type="submit" disabled={busy}>Сохранить рецепт</Button>
      <Button variant="outline" disabled={busy} onClick={onCancel}>Отмена</Button></div>
  </form>
}

function assemblyPrice(parts: AssemblyPart[], fee: number, products: Product[]) {
  return fee + parts.reduce((sum, part) =>
    sum + (part.unit_price ?? products.find(p => p.id === part.product_id)?.retail ?? 0) * (part.quantity || 0), 0)
}

function DispositionEditor({parts, value, onChange, allowDisplay}: {
  parts: Allocation[]; value: Disposition; onChange: (value: Disposition) => void; allowDisplay: boolean
}) {
  return <>
    <Choice label="Что сделать с букетом" value={value.outcome} onChange={outcome => onChange({outcome})}
      choices={options(outcomeLabels).filter(option => allowDisplay || option.value !== 'display')} />
    {value.outcome === 'dismantle' && parts.map(part => <Quantity key={part.batch_id}
      label={`Пригодные компоненты · ${part.name} · партия №${part.batch_id} · всего ${part.quantity}`}
      min={0} max={part.quantity} value={value.salvage?.find(item => item.batch_id === part.batch_id)?.quantity ?? 0}
      onChange={quantity => onChange({...value, salvage: [
        ...(value.salvage ?? []).filter(item => item.batch_id !== part.batch_id),
        ...(quantity === 0 ? [] : [{batch_id: part.batch_id, quantity}]),
      ]})} />)}
  </>
}

export function Commerce({page, subpage, request, admin, navigate, userId, onDismissAssembly, bouquetPreview}: {
  page: Page; subpage?: string; request: Request; admin: boolean; navigate: Navigate; userId: number; onDismissAssembly?: () => void; bouquetPreview?: BouquetPreview
}) {
  const {revision: clientRevision} = useContext(ClientAccess)
  const clientFilter = page === 'sales' ? /^client\/([1-9][0-9]*)$/.exec(subpage ?? '')?.[1] : undefined
  const draftId = page === 'sales' ? /^new\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(subpage ?? '')?.[1] : undefined
  const [model, setModel] = useState<Model>()
  const [loadError, setLoadError] = useState('')
  const [revision, refresh] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const keys = useRef(new Map<string, string>())
  const showToast = useToast()

  useEffect(() => {
    let active = true
    Promise.all([
      request<Product[]>('products'), request<Batch[]>('batches'), request<Recipe[]>('recipes'),
      page === 'recipes' ? [] : request<Bouquet[]>('bouquets'), page === 'sales' ? request<Sale[]>('sales') : [],
      page === 'sales' ? request<ClientSummary[]>('clients') : [],
      request<{timezone: string}>('stock/timezone'),
    ]).then(([products, batches, recipes, bouquets, sales, clients, {timezone}]) => {
      if (active) { setModel({products, batches, recipes, bouquets, sales, clients, timezone}); setLoadError('') }
    }).catch(e => {if (active) setLoadError(e.message)})
    return () => {active = false}
  }, [request, revision, page, clientRevision])

  async function save(endpoint: string, body: object, success: string, next?: string, method = 'POST') {
    if (submitting.current) return false
    submitting.current = true
    setBusy(true)
    setError('')
    const signature = JSON.stringify([endpoint, method, body])
    const draft = draftId ? readDrafts(userId)[draftId] : undefined
    const key = (endpoint === 'sales' ? draftId : undefined) ?? draft?.requests[signature] ?? keys.current.get(signature) ?? crypto.randomUUID()
    if (draft && draftId) updateDraft(userId, draftId, current => current && ({
      ...current, requests: {...current.requests, [signature]: key},
    }))
    function clearRequest() {
      keys.current.delete(signature)
      if (draftId) updateDraft(userId, draftId, current => {
        if (!current) return
        const requests = {...current.requests}
        delete requests[signature]
        return {...current, requests}
      })
    }
    keys.current.set(signature, key)
    try {
      const result = await request<{id: number}>(endpoint, method, {...body, request_id: key})
      clearRequest()
      if (draftId && endpoint === 'sales') updateDraft(userId, draftId, () => undefined)
      showToast(success)
      refresh(revision => revision + 1)
      if (next) navigate(next.replace('{id}', String(result.id)))
      return true
    } catch (e) {
      const status = (e as Error & {status?: number}).status
      if (status && status >= 400 && status < 500) {
        clearRequest()
        setError((e as Error).message)
        refresh(revision => revision + 1)
      } else {
        setError('Ответ сервера не получен. Повторите подтверждение с теми же данными.')
      }
      return false
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  useEffect(() => {
    if (page === 'sales' && subpage === 'new') navigate(`sales/new/${crypto.randomUUID()}`, true)
  })

  if (!model || (page === 'sales' && subpage === 'new')) {
    const status = <><ErrorText error={loadError} />{loadError
      ? <Button onClick={() => refresh(n => n + 1)}>Повторить</Button> : <p role="status">Загрузка…</p>}</>
    if (onDismissAssembly) return <div className="stock commerce">{status}</div>
    const loadingTitle = page === 'sales' && (draftId || subpage === 'new') ? 'Новая продажа' : commercePages[page]
    return <PanelPage title={loadingTitle} panelClassName="stock commerce">{status}</PanelPage>
  }

  const back = () => {setError(''); navigate(page)}
  const openDraft = (id: string = crypto.randomUUID()) => navigate(`sales/new/${id}`)
  let heading: string = commercePages[page]
  let content: ReactNode
  if (page === 'recipes' && subpage && admin) {
    const recipe = model.recipes.find(item => String(item.id) === subpage)
    heading = recipe ? 'Редактирование рецепта' : 'Новый рецепт'
    content = recipe || subpage === 'new' ? <RecipeEditor key={subpage} model={model} recipe={recipe} busy={busy}
      error={error} onCancel={back} onSave={body => void save(recipe ? `recipes/${recipe.id}` : 'recipes', body, 'Рецепт сохранён', 'recipes', recipe ? 'PUT' : 'POST')} />
      : <p>Рецепт не найден</p>
  } else if (page === 'recipes') {
    content = <>
      {admin && <Button onClick={() => navigate('recipes/new')}>Новый рецепт</Button>}
      <Grid headers={['Рецепт', 'Компоненты', 'Доплата за сборку', 'Действия']} numeric={[2]} rows={model.recipes.map(recipe => ({
        id: recipe.id, cells: [recipe.name, recipe.components.map(part => `${model.products.find(p => p.id === part.product_id)?.name ?? part.product_id} × ${part.quantity}`).join(', '),
          money(recipe.fee), admin && <Button variant="outline" onClick={() => navigate(`recipes/${recipe.id}`)}>Редактировать</Button>],
      }))} />
    </>
  } else if (page === 'bouquets') {
    const assembling = subpage === 'new' || subpage?.startsWith('new/')
    const recipe = model.recipes.find(item => String(item.id) === subpage?.slice(4))
    const dismiss = () => {setError(''); if (onDismissAssembly) onDismissAssembly(); else navigate('bouquets', true)}
    content = <>
      {!onDismissAssembly && <Display model={model} preview={bouquetPreview} busy={busy} error={assembling ? '' : error}
        clearError={() => setError('')} navigate={navigate} save={save} />}
      {assembling && (subpage === 'new' || recipe ?
        <BouquetDialog key={subpage} model={model} recipe={recipe} busy={busy} error={error} onCancel={dismiss}
          onSave={body => void save('bouquets', body, 'Букет на витрине', 'bouquets')} />
        : <Dialog title="Собрать букет" onDismiss={dismiss}><p>Рецепт не найден</p>
          <Button variant="outline" onClick={dismiss}>Закрыть</Button></Dialog>)}
    </>
  } else if (draftId) {
    heading = 'Новая продажа'
    content = <Checkout key={draftId} navigate={navigate} request={request} userId={userId} draftId={draftId} model={model} busy={busy} error={error} save={save}
      onCancel={() => {updateDraft(userId, draftId, () => undefined); back()}} clearError={() => setError('')} />
  } else if (subpage && !clientFilter) {
    const [id, action] = subpage.split('/')
    const sale = model.sales.find(s => String(s.id) === id)
    heading = `Продажа №${id}`
    content = sale ? <SaleDetails key={subpage} sale={sale} action={action} model={model} admin={admin}
      busy={busy} error={error} clearError={() => setError('')} navigate={navigate} save={save} /> : <p>Продажа не найдена</p>
  } else {
    const clients = new Map(model.clients.map(client => [client.id, client]))
    const sales = clientFilter ? model.sales.filter(sale => String(sale.client_id) === clientFilter) : model.sales
    content = <>
      <div className="actions">
        <Button onClick={() => openDraft()}>Новая продажа</Button>
        <DraftMenu userId={userId} timezone={model.timezone} onOpen={openDraft} />
      </div>
      <Choice label="Клиент" value={clientFilter ?? 'all'}
        onChange={value => navigate(value === 'all' ? 'sales' : `sales/client/${value}`)}
        choices={[{value: 'all', label: 'Все клиенты'}, ...model.clients.map(client => ({
          value: String(client.id), label: `${client.name} · ${displayPhone(client.phone)}`,
        })), ...(clientFilter && !clients.has(Number(clientFilter)) ? [{value: clientFilter, label: 'Клиент не найден'}] : [])]} />
      <Grid headers={['№', 'Дата', 'Клиент', 'Способ оплаты', 'Исходный итог', 'Текущая сумма', 'Действия']} numeric={[4, 5]} rows={sales.map(sale => ({
        id: sale.id, cells: [sale.id, date(sale.created_at, model.timezone),
          sale.client_id ? <RouteLink navigate={navigate} aria-haspopup="dialog" href={`/clients/${sale.client_id}`}>{clients.get(sale.client_id)?.name ?? `№${sale.client_id}`}</RouteLink> : '—',
          paymentLabels[sale.payment], money(sale.total), money(outstanding(sale)),
          <Button variant="outline" onClick={() => navigate(`sales/${sale.id}`)}>Открыть</Button>],
      }))} />
    </>
  }
  if (onDismissAssembly) return <div className="stock commerce">{content}</div>
  return <PanelPage title={heading} panelClassName="stock commerce">
    {!draftId && subpage && !clientFilter && page !== 'bouquets' && <Button variant="outline" onClick={back} disabled={busy}>К списку</Button>}
    <ErrorText error={loadError} />{content}
  </PanelPage>
}

function AllocationList({parts}: {parts: Allocation[]}) {
  return <ul>{parts.map(part => <li key={part.batch_id}>{part.name} × {part.quantity} · партия №{part.batch_id} · {money(part.cost)} за ед.</li>)}</ul>
}

export type BouquetPreview = {id: string; onDismiss: () => void}

export function BouquetComponents({preview, bouquets}: {preview: BouquetPreview; bouquets: Bouquet[]}) {
  const bouquet = bouquets.find(item => String(item.id) === preview.id)
  return <DetailDialog title={bouquet ? `Компоненты · ${bouquet.name}` : 'Компоненты букета'} onDismiss={preview.onDismiss}>
    {bouquet ? <>
      <AllocationList parts={bouquet.components} />
      <p>Сборка {money(bouquet.fee)} · рекомендация {money(bouquet.recommendation)}</p>
    </> : <p>Букета больше нет на витрине</p>}
  </DetailDialog>
}

function Display({model, busy, error, clearError, navigate, save, preview}: {
  model: Model; preview?: BouquetPreview; busy: boolean; error: string; clearError: () => void; navigate: Navigate; save: Save
}) {
  const [selected, select] = useState<Bouquet>()
  const [choice, setChoice] = useState<Disposition>({outcome: 'dismantle'})
  function dismiss() {select(undefined); clearError()}
  return <>
    <Button onClick={() => navigate('bouquets/new')}>Собрать букет</Button>
    <Grid headers={['Букет', 'Цена', 'Себестоимость', 'Состав', 'Действия']} numeric={[1, 2]} rows={model.bouquets.map(bouquet => ({
      id: bouquet.id, cells: [<ItemName name={`№${bouquet.id} · ${bouquet.name}`} />, money(bouquet.price), money(bouquet.cost),
        <RouteLink navigate={navigate} href={`/bouquets/${bouquet.id}`} aria-haspopup="dialog">Компоненты</RouteLink>,
        <Button variant="outline" onClick={() => {clearError(); select(bouquet); setChoice({outcome: 'dismantle'})}}>Разобрать или списать</Button>],
    }))} />
    {preview && <BouquetComponents preview={preview} bouquets={model.bouquets} />}
    {selected && <Dialog title={`Снять с витрины · ${selected.name}`} busy={busy} onDismiss={dismiss}>
      <form className="stack" onSubmit={async event => {
        event.preventDefault()
        if (await save(`bouquets/${selected.id}/dismantle`, choice, 'Букет снят с витрины')) dismiss()
      }}>
        <DispositionEditor parts={selected.components} value={choice} onChange={setChoice} allowDisplay={false} />
        <ErrorText error={error} />
        <div className="actions"><Button type="submit" disabled={busy}>Подтвердить</Button>
          <Button variant="outline" disabled={busy} onClick={dismiss}>Отмена</Button></div>
      </form>
    </Dialog>}
  </>
}

type Cart = {id: string; name: string; choice: SaleChoice}
type SaleDraft = {clientId?: number; bonus?: string; updatedAt: number; cart: Cart[]; payment: string; requests: Record<string, string>}
const draftLifetime = 24 * 60 * 60 * 1000
const draftKey = (userId: number) => `sale-drafts:${userId}`

function writeDrafts(userId: number, drafts: Record<string, SaleDraft>) {
  try {
    if (Object.keys(drafts).length) localStorage.setItem(draftKey(userId), JSON.stringify(drafts))
    else localStorage.removeItem(draftKey(userId))
  } catch {
    // Checkout remains usable if browser storage is unavailable.
  }
}

function readDrafts(userId: number) {
  try {
    const saved = JSON.parse(localStorage.getItem(draftKey(userId)) ?? '{}') as Record<string, SaleDraft>
    const active = Object.fromEntries(Object.entries(saved).filter(([, draft]) => Date.now() - draft.updatedAt < draftLifetime))
    if (Object.keys(active).length !== Object.keys(saved).length) writeDrafts(userId, active)
    return active
  } catch {
    return {}
  }
}

function updateDraft(userId: number, id: string, change: (draft?: SaleDraft) => SaleDraft | undefined) {
  const drafts = readDrafts(userId)
  const updated = change(drafts[id])
  if (updated) drafts[id] = updated
  else delete drafts[id]
  writeDrafts(userId, drafts)
}

function DraftMenu({userId, timezone, onOpen}: {userId: number; timezone: string; onOpen: (id: string) => void}) {
  const id = useId()
  const [drafts, setDrafts] = useState(() => readDrafts(userId))
  useEffect(() => {
    const sync = () => setDrafts(readDrafts(userId))
    const expiry = Math.min(...Object.values(drafts).map(draft => draft.updatedAt + draftLifetime))
    const timer = Number.isFinite(expiry) ? window.setTimeout(sync, Math.max(0, expiry - Date.now())) : undefined
    window.addEventListener('storage', sync)
    window.addEventListener('focus', sync)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('storage', sync)
      window.removeEventListener('focus', sync)
    }
  }, [drafts, userId])

  const choices = Object.entries(drafts).sort(([, first], [, second]) => second.updatedAt - first.updatedAt)
    .map(([value, draft]) => ({value, label: `${draft.cart[0]?.name ?? 'Без позиций'} · ${date(new Date(draft.updatedAt).toISOString(), timezone)}`}))
  return <div className="sale-drafts">
    <label className="sr-only" htmlFor={id}>Незавершённые продажи</label>
    <Select id={id} value="" placeholder="Незавершённые продажи" onValueChange={onOpen}
      options={choices.length ? choices : [{value: 'empty', label: 'Нет черновиков', disabled: true}]} />
  </div>
}


function latestChoice(choice: SaleChoice, model: Model): SaleChoice {
  if (!('assembly' in choice)) return choice
  const assembly = choice.assembly
  return {...choice, assembly: {...assembly, recommendation: assemblyPrice(assembly.components, assembly.fee, model.products)}}
}

function baseCartPrice(item: Cart, model: Model) {
  const choice = item.choice
  if ('product_id' in choice) return model.products.find(p => p.id === choice.product_id)?.retail ?? 0
  if ('bouquet_id' in choice) return model.bouquets.find(b => b.id === choice.bouquet_id)?.price ?? 0
  return choice.assembly.price ?? assemblyPrice(choice.assembly.components, choice.assembly.fee, model.products)
}

function cartPrice(item: Cart, model: Model) {
  return item.choice.unit_price ?? baseCartPrice(item, model)
}

function cartTotal(cart: Cart[], model: Model) {
  return cart.reduce((sum, item) => sum + cartPrice(item, model) * (item.choice.quantity || 0), 0)
}

function picksFor(part: Component, batches: Batch[]) {
  return part.batches ?? fifo(batches.filter(batch => batch.product_id === part.product_id), part.quantity)
}

function validPicks(part: Component, batches: Batch[], picks = picksFor(part, batches)) {
  if (!Number.isInteger(part.quantity) || part.quantity < 1 || part.quantity > 10000) return false
  return (!part.batches || picks.length <= 100) && new Set(picks.map(pick => pick.batch_id)).size === picks.length &&
    picks.reduce((sum, pick) => sum + pick.quantity, 0) === part.quantity &&
    picks.every(pick => {
      const batch = batches.find(batch => batch.id === pick.batch_id && batch.product_id === part.product_id)
      return batch && Number.isInteger(pick.quantity) && pick.quantity > 0 && pick.quantity <= batch.remaining
    })
}

function stockAfter(cart: Cart[], batches: Batch[], releaseId?: string) {
  const stock = batches.map(batch => ({...batch}))
  const byId = new Map(stock.map(batch => [batch.id, batch]))
  let valid = true
  const released = new Map<Batch, number>()
  for (const {id, choice} of cart) {
    if ('bouquet_id' in choice) continue
    for (const part of 'assembly' in choice ? choice.assembly.components : [choice]) {
      const picks = picksFor(part, stock)
      if (!validPicks(part, stock, picks)) valid = false
      for (const pick of picks) {
        const batch = byId.get(pick.batch_id)
        if (batch?.product_id === part.product_id && Number.isInteger(pick.quantity) && pick.quantity > 0) {
          const used = Math.min(batch.remaining, pick.quantity)
          batch.remaining -= used
          if (id === releaseId) released.set(batch, (released.get(batch) ?? 0) + used)
        }
      }
    }
  }
  for (const [batch, quantity] of released) batch.remaining += quantity
  return {stock, valid}
}

function stockQuantities(batches: Batch[]) {
  const quantities = new Map<number, number>()
  for (const batch of batches) quantities.set(batch.product_id, (quantities.get(batch.product_id) ?? 0) + batch.remaining)
  return quantities
}

function cartValid(cart: Cart[], model: Model) {
  const ready = cart.flatMap(({choice}) => 'bouquet_id' in choice ? [choice.bouquet_id] : [])
  return new Set(ready).size === ready.length && ready.every(id => model.bouquets.some(b => b.id === id)) &&
    stockAfter(cart, model.batches).valid
}

function SalePriceEditor({item, model, onSave, onClose}: {
  item: Cart; model: Model; onSave: (price?: number) => void; onClose: () => void
}) {
  const [value, setValue] = useState(() => String(cartPrice(item, model) / 100))
  const price = cents(value, maxSaleTotal)
  return <Dialog title={`Цена в продаже · ${item.name}`} onDismiss={onClose}>
    <form className="stack" onSubmit={event => {
      event.preventDefault()
      if (Number.isFinite(price)) onSave(price)
    }}>
      <p>Исходная цена за единицу {money(baseCartPrice(item, model))}</p>
      <Amount label="Цена за единицу, ₸" value={value} onChange={setValue} required max={maxSaleTotal} />
      <div className="actions"><Button type="submit" disabled={!Number.isFinite(price)}>Применить</Button>
        {item.choice.unit_price !== undefined && <Button variant="outline" onClick={() => onSave()}>Вернуть исходную цену</Button>}
        <Button variant="outline" onClick={onClose}>Отмена</Button></div>
    </form>
  </Dialog>
}

function Catalog({products, bouquets = [], available, addProduct, addBouquet, action, busy}: {
  products: Product[]; bouquets?: Bouquet[]; available: (product: Product) => number
  addProduct: (product: Product) => void; addBouquet?: (bouquet: Bouquet) => void; action?: ReactNode; busy?: boolean
}) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const categories = [...new Map(products.map(product => [product.category, product.category_name])).entries()]
  const filters = [['all', 'Все'], ...categories.map(([id, name]) => [`category:${id}`, name]),
    ...(addBouquet ? [['bouquets', 'Готовые букеты']] : [])]
  const matches = (name: string) => name.toLocaleLowerCase('ru').includes(query.trim().toLocaleLowerCase('ru'))
  const items = products.filter(p => (filter === 'all' || filter === `category:${p.category}`) && matches(p.name))
  const ready = filter === 'all' || filter === 'bouquets' ? bouquets.filter(b => matches(b.name)) : []
  return <section className="commerce-catalog">
    <h2>{addBouquet ? 'Каталог и витрина' : 'Каталог компонентов'}</h2>
    <div className="catalog-search">
      <label><span className="sr-only">{addBouquet ? 'Поиск товаров и букетов' : 'Поиск компонентов'}</span>
        <input type="search" placeholder={addBouquet ? 'Найти товар или букет' : 'Найти компонент'} value={query}
          onChange={event => setQuery(event.target.value)} onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            event.preventDefault()
            if (busy) return
            const first = items.find(product => available(product) > 0)
            if (first) addProduct(first)
            else if (ready[0]) addBouquet?.(ready[0])
          }} /></label>
      {action}
    </div>
    <div className="catalog-filters" role="group" aria-label="Категории">
      {filters.map(([key, label]) => <Button key={key} variant="outline" aria-pressed={filter === key}
        onClick={() => setFilter(key)}>{label}</Button>)}
    </div>
    <div className="catalog-scroll">
      <table className="catalog-table">
        <thead><tr><th>Позиция</th><th>В наличии</th><th>Цена</th><th><span className="sr-only">Действие</span></th></tr></thead>
        <tbody>
          {items.map(product => {
            const count = available(product)
            return <tr key={product.id}><td><ProductName name={product.name} category={product.category} product={product} /></td>
              <td>{count} шт.</td><td>{money(product.retail)}</td>
              <td><Button variant="outline" aria-label={`Добавить · ${product.name}`} disabled={busy || !count}
                onClick={() => addProduct(product)}>Добавить</Button></td></tr>
          })}
          {ready.map(bouquet => <tr key={`b-${bouquet.id}`}><td><ItemName name={`№${bouquet.id} · ${bouquet.name}`} /></td>
            <td>1 шт.</td><td>{money(bouquet.price)}</td>
            <td><Button variant="outline" aria-label={`Добавить · ${bouquet.name}`} disabled={busy}
              onClick={() => addBouquet?.(bouquet)}>Добавить</Button></td></tr>)}
          {!items.length && !ready.length && <tr><td colSpan={4}>Позиции не найдены</td></tr>}
        </tbody>
      </table>
    </div>
  </section>
}

function LineControls({name, quantity, max, onQuantity, onRemove, removeLabel, busy}: {
  name: string; quantity: number; max: number; onQuantity?: (quantity: number) => void
  onRemove: () => void; removeLabel?: string; busy?: boolean
}) {
  return <>
    <div className="line-quantity">
      <button type="button" aria-label={`Уменьшить · ${name}`} disabled={busy} onClick={() => {
        if (onQuantity) onQuantity(quantity - 1)
        else onRemove()
      }}>−</button>
      {onQuantity ? <input type="number" aria-label={`Количество · ${name}`} min={1} max={Math.max(1, max)} step={1}
        required value={Number.isNaN(quantity) ? '' : quantity} disabled={busy} onChange={event => onQuantity(event.target.valueAsNumber)} />
        : <span className="line-quantity-fixed">1</span>}
      <button type="button" aria-label={`Увеличить · ${name}`} disabled={busy || !onQuantity || !(quantity < max)}
        onClick={() => onQuantity?.(quantity + 1)}>+</button>
    </div>
    <button className="line-remove" type="button" aria-label={removeLabel ?? `Удалить · ${name}`} disabled={busy} onClick={onRemove}>×</button>
  </>
}

function ComponentPriceEditor({name, original, price, onSave}: {
  name: string; original: number; price?: number; onSave: (price?: number) => void
}) {
  const [value, setValue] = useState(String((price ?? original) / 100))
  const parsed = cents(value)
  return <div className="inline-editor">
    <p>Исходная цена за единицу {money(original)}</p>
    <Amount label={`Цена за единицу · ${name}, ₸`} value={value} onChange={setValue} />
    <div className="actions"><Button disabled={!Number.isFinite(parsed)} onClick={() => onSave(parsed)}>Применить</Button>
      {price !== undefined && <Button variant="outline" onClick={() => onSave()}>Вернуть исходную цену</Button>}</div>
  </div>
}

function BouquetDialog({model, recipe, draft, stock = model.batches, inSale, onSave, onCancel, busy, error}: {
  model: Model; recipe?: Recipe; draft?: Assembly; stock?: Batch[]; inSale?: boolean
  onSave: (assembly: Assembly) => boolean | void; onCancel: () => void; busy: boolean; error: string
}) {
  const [recipeId, setRecipeId] = useState(draft?.recipe_id ?? recipe?.id ?? 0)
  const [name, setName] = useState(draft?.name ?? recipe?.name ?? '')
  const [parts, setParts] = useState<AssemblyPart[]>(draft?.components ?? recipe?.components ?? [])
  const [fee, setFee] = useState(String((draft?.fee ?? recipe?.fee ?? 0) / 100))
  const [price, setPrice] = useState(draft?.price == null ? '' : String(draft.price / 100))
  const [validation, setValidation] = useState('')
  const [confirmClose, setConfirmClose] = useState(false)
  const [expanded, setExpanded] = useState<{productId: number; field: 'price' | 'batches'}>()
  const feeCents = cents(fee)
  const priceCents = price ? cents(price) : null
  const recommendation = assemblyPrice(parts, feeCents || 0, model.products)
  const quantities = stockQuantities(stock)
  const limit = (id: number) => Math.min(10000, quantities.get(id) ?? 0)
  const products = model.products.filter(product => product.remaining > 0)
  function dismiss() {
    if (parts.length) setConfirmClose(true)
    else onCancel()
  }
  function selectRecipe(value: string) {
    const selected = model.recipes.find(r => String(r.id) === value)
    setRecipeId(selected?.id ?? 0)
    setName(selected?.name ?? '')
    setParts(selected?.components ?? [])
    setFee(String((selected?.fee ?? 0) / 100))
    setPrice('')
    setExpanded(undefined)
    setValidation('')
  }
  function update(productId: number, next?: AssemblyPart) {
    setParts(current => next ? current.map(part => part.product_id === productId ? next : part)
      : current.filter(part => part.product_id !== productId))
    if (!next && expanded?.productId === productId) setExpanded(undefined)
    setValidation('')
  }
  function toggle(productId: number, field: 'price' | 'batches') {
    setExpanded(expanded?.productId === productId && expanded.field === field ? undefined : {productId, field})
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || confirmClose) return
    if (!name.trim() || !Number.isFinite(feeCents) || (priceCents !== null && !Number.isFinite(priceCents))) {
      setValidation('Укажите название и проверьте суммы')
      return
    }
    if (!parts.length || !parts.every(part => validPicks(part, stock))) {
      setValidation('Добавьте компоненты и проверьте наличие и распределение по партиям')
      return
    }
    setValidation('')
    if (onSave({recipe_id: recipeId, name, fee: feeCents, price: priceCents, recommendation, components: parts}) === false) {
      setValidation('Проверьте распределение по партиям с учётом других позиций чека')
    }
  }
  return <Dialog className="bouquet-dialog" title={draft ? 'Редактирование букета' : 'Собрать букет'}
    busy={busy} onDismiss={dismiss}>
    <form className="bouquet-form" onSubmit={submit}>
      <Choice label="Рецепт" value={String(recipeId)} onChange={selectRecipe}
        choices={[{value: '0', label: 'Без рецепта'}, ...model.recipes.map(r => ({value: String(r.id), label: r.name}))]} />
      <div className="bouquet-columns">
        <Catalog products={products} busy={busy} available={product => {
          const part = parts.find(item => item.product_id === product.id)
          return part || parts.length < 40 ? Math.max(0, limit(product.id) - (part?.quantity || 0)) : 0
        }} addProduct={product => {
          const part = parts.find(item => item.product_id === product.id)
          if (part) update(product.id, {...part, quantity: (part.quantity || 0) + 1, batches: undefined})
          else setParts([...parts, {product_id: product.id, quantity: 1}])
        }} />
        <section className="bouquet-composition">
          <h2>Состав букета</h2>
          <div className="commerce-lines">
            {!parts.length && <p>Добавьте компоненты из каталога</p>}
            {parts.map(part => {
              const product = model.products.find(p => p.id === part.product_id)
              const label = product?.name ?? `Товар №${part.product_id}`
              const unitPrice = part.unit_price ?? product?.retail ?? 0
              const editing = expanded?.productId === part.product_id ? expanded.field : undefined
              return <div className="commerce-line" key={part.product_id} role="group" aria-label={label}>
                <div className="commerce-line-main">
                  <div className="line-item">
                    <ProductName name={label} category={product?.category ?? ''} product={product} />
                    <div className="line-links">
                      <button type="button" aria-label={`Цена · ${label}`} aria-expanded={editing === 'price'} onClick={() => toggle(part.product_id, 'price')}>{money(unitPrice)} / шт.</button>
                      <button type="button" aria-label={`Партии · ${label}`} aria-expanded={editing === 'batches'} onClick={() => toggle(part.product_id, 'batches')}>Партии</button>
                    </div>
                  </div>
                  <LineControls name={label} quantity={part.quantity} max={limit(part.product_id)} busy={busy}
                    onQuantity={quantity => update(part.product_id, quantity <= 0 ? undefined : {...part, quantity, batches: undefined})}
                    onRemove={() => update(part.product_id)} />
                  <strong className="line-total">{money(unitPrice * (part.quantity || 0))}</strong>
                </div>
                {editing === 'price' && <ComponentPriceEditor name={label} original={product?.retail ?? 0} price={part.unit_price}
                  onSave={unit_price => {update(part.product_id, {...part, unit_price}); setExpanded(undefined)}} />}
                {editing === 'batches' && <BatchEditor part={part} batches={stock} onChange={batches => update(part.product_id, {...part, batches})} />}
                {!validPicks(part, stock) && <p className="field-error">Проверьте количество и партии</p>}
              </div>
            })}
          </div>
          <div className="bouquet-pricing">
            <Amount label="Доплата за сборку, ₸" value={fee} onChange={setFee} required />
            <Amount label="Цена вручную, ₸" value={price} onChange={setPrice} />
            <dl className="totals"><dt>Компоненты и упаковка</dt><dd>{money(recommendation - (feeCents || 0))}</dd>
              {feeCents > 0 && <><dt>Сборка</dt><dd>{money(feeCents)}</dd></>}
              <dt>Рекомендованная цена</dt><dd>{money(recommendation)}</dd>
              {priceCents !== null && Number.isFinite(priceCents) && <><dt>Итоговая цена</dt><dd>{money(priceCents)}</dd></>}</dl>
          </div>
        </section>
      </div>
      <div className="bouquet-footer">
        <label>Название букета<input required maxLength={120} value={name} onChange={event => setName(event.target.value)} /></label>
        <ErrorText error={validation || error} />
        <div className="actions"><Button variant="outline" disabled={busy} onClick={dismiss}>Отмена</Button>
          <Button type="submit" disabled={busy || !parts.length}>
            {draft ? 'Сохранить изменения' : inSale ? 'Добавить букет в чек' : 'Сохранить на витрину'}
          </Button></div>
      </div>
    </form>
    {confirmClose && <Dialog title="Закрыть сборку?" onDismiss={() => setConfirmClose(false)}>
      <div className="stack">
        <p>Изменения состава в этом окне будут сброшены.</p>
        <div className="actions"><Button onClick={() => setConfirmClose(false)}>Продолжить сборку</Button>
          <Button variant="outline" onClick={onCancel}>Закрыть сборку</Button></div>
      </div>
    </Dialog>}
  </Dialog>
}

function BatchDialog({part, batches, name, onSave, onClose}: {
  part: Component; batches: Batch[]; name: string; onSave: (picks?: BatchChoice[]) => void; onClose: () => void
}) {
  const [picks, setPicks] = useState(part.batches)
  const draft = {...part, batches: picks}
  return createPortal(<Dialog title={`Партии · ${name}`} onDismiss={onClose}>
    <form className="stack" onSubmit={event => {
      event.preventDefault()
      event.stopPropagation()
      if (validPicks(draft, batches)) onSave(picks)
    }}>
      <BatchEditor part={draft} batches={batches} onChange={setPicks} />
      <div className="actions"><Button type="submit" disabled={!validPicks(draft, batches)}>Применить</Button>
        <Button variant="outline" onClick={onClose}>Отмена</Button></div>
    </form>
  </Dialog>, document.body)
}

function CartEditor({cart, setCart, model, onEditBouquet, onEditPrice, onDisplay, action, children, busy}: {
  cart: Cart[]; setCart: (cart: Cart[]) => void; model: Model; onEditBouquet?: (id: string, assembly: Assembly) => void
  onEditPrice?: (item: Cart) => void; onDisplay?: (id: string, assembly: Assembly) => void
  action?: ReactNode; children?: ReactNode; busy?: boolean
}) {
  const [batchItem, setBatchItem] = useState<{item: Cart; part: Component; batches: Batch[]}>()
  const quantities = stockQuantities(stockAfter(cart, model.batches).stock)
  function addProduct(product: Product) {
    const id = `product-${product.id}`
    const existing = cart.find(line => line.id === id)
    if (existing && 'product_id' in existing.choice) {
      const choice = {...existing.choice, quantity: (existing.choice.quantity || 0) + 1, batches: undefined}
      setCart(cart.map(line => line.id === id ? {...line, choice} : line))
    } else if (cart.length < 40) {
      setCart([...cart, {id, name: product.name, choice: {product_id: product.id, quantity: 1}}])
    }
  }
  return <div className="checkout">
    <Catalog products={model.products.filter(product => product.remaining > 0)}
      bouquets={model.bouquets.filter(b => !cart.some(({choice}) => 'bouquet_id' in choice && choice.bouquet_id === b.id))}
      busy={busy} action={action}
      available={product => {
        const row = cart.find(({choice}) => 'product_id' in choice && choice.product_id === product.id)
        const quantity = Math.max(0, row?.choice.quantity || 0)
        return row || cart.length < 40 ? Math.max(0, Math.min(10000 - quantity, quantities.get(product.id) ?? 0)) : 0
      }}
      addProduct={addProduct} addBouquet={b => {
        if (cart.length < 40) setCart([...cart, {id: `bouquet-${b.id}`, name: `№${b.id} · ${b.name}`, choice: {bouquet_id: b.id, quantity: 1}}])
      }} />
    <section className="current-sale">
      <h2>{children ? 'Текущая продажа' : 'Позиции'}</h2>
      <div className="commerce-lines">
        {cart.length === 0 && <p>Добавьте позиции из каталога или с витрины</p>}
        {cart.map(item => {
          const choice = item.choice
          const part = 'product_id' in choice ? choice : undefined
          const product = model.products.find(p => p.id === part?.product_id)
          const max = part ? Math.min(10000, (part.quantity || 0) + (quantities.get(part.product_id) ?? 0)) : 1
          const price = cartPrice(item, model)
          const setChoice = (next: SaleChoice) => setCart(cart.map(line => item.id === line.id ? {...item, choice: next} : line))
          const remove = () => setCart(cart.filter(line => line.id !== item.id))
          return <div className="commerce-line" role="group" aria-label={item.name} key={item.id}>
            <div className="commerce-line-main">
              <div className="line-item">
                {product ? <ProductName name={item.name} category={product.category} product={product} /> : <ItemName name={item.name} />}
                <div className="line-links">
                  {onEditPrice ? <button type="button" aria-label={`Цена · ${item.name}`} disabled={busy}
                    onClick={() => onEditPrice(item)}>{money(price)} / шт.</button> : <span>{money(price)} / шт.</span>}
                  {part && <button type="button" aria-label={`Партии · ${item.name}`} disabled={busy} onClick={() =>
                    setBatchItem({item, part, batches: stockAfter(cart, model.batches, item.id).stock})}>Партии</button>}
                </div>
              </div>
              <LineControls name={item.name} quantity={choice.quantity} max={max} busy={busy}
                onQuantity={part ? quantity => quantity === 0 ? remove() : setChoice({...choice, quantity, batches: undefined}) : undefined}
                onRemove={remove} removeLabel={'assembly' in choice ? 'Разобрать без расхода' : undefined} />
              <strong className="line-total">{money(price * (choice.quantity || 0))}</strong>
            </div>
            {'assembly' in choice && <div className="line-links bouquet-actions">
              {onEditBouquet && <button type="button" disabled={busy} onClick={() => onEditBouquet(item.id, choice.assembly)}>Редактировать букет</button>}
              {onDisplay && <button type="button" disabled={busy} onClick={() => onDisplay(item.id, choice.assembly)}>Сохранить на витрину</button>}
            </div>}
          </div>
        })}
      </div>
      {children}
    </section>
    {batchItem && <BatchDialog part={batchItem.part} batches={batchItem.batches} name={batchItem.item.name}
      onClose={() => setBatchItem(undefined)} onSave={batches => {
        setCart(cart.map(line => line.id === batchItem.item.id ? {...line, choice: {...line.choice, batches}} : line))
        setBatchItem(undefined)
      }} />}
  </div>
}

function PaymentCards({payment, onChange, busy}: {payment: string; onChange: (payment: string) => void; busy: boolean}) {
  const images: Record<string, string> = {kaspi: kaspiImage, card: cardImage, cash: cashImage}
  return <fieldset className="payment-fieldset" disabled={busy}><legend>Способ оплаты</legend>
    <div className="payment-cards">{Object.entries(paymentLabels).map(([key, label]) => <label key={key}>
      <input className="sr-only" type="radio" name="payment" value={key} checked={payment === key} onChange={() => onChange(key)} />
      <span><img src={images[key]} alt="" />{label}</span>
    </label>)}</div>
  </fieldset>
}

function Checkout({model, busy, error, save, onCancel, clearError, userId, draftId, request, navigate}: {
  request: Request; navigate: Navigate; model: Model; busy: boolean; error: string; save: Save; onCancel: () => void; clearError: () => void; userId: number; draftId: string
}) {
  const [draft] = useState(() => readDrafts(userId)[draftId])
  const [pendingSale, setPendingSale] = useState<object | undefined>(() => {
    const signature = Object.keys(draft?.requests ?? {}).find(value => value.startsWith('["sales","POST",'))
    return signature ? JSON.parse(signature)[2] as object : undefined
  })
  const [cart, setCart] = useState<Cart[]>(draft?.cart ?? [])
  const [payment, setPayment] = useState(draft?.payment ?? '')
  const {revision: clientRevision} = useContext(ClientAccess)
  const [clientId, setClientId] = useState(draft?.clientId)
  const [client, setClient] = useState<Client>()
  const [loyalty, setLoyalty] = useState<LoyaltySettings>()
  const [bonus, setBonus] = useState(draft?.bonus ?? '')
  const [picker, setPicker] = useState(false)
  const [loyaltyError, setLoyaltyError] = useState('')
  const [loyaltyRefresh, setLoyaltyRefresh] = useState(0)
  useEffect(() => {
    if (!clientId) return
    let alive = true
    void Promise.all([request<Client>(`clients/${clientId}`), request<LoyaltySettings>('loyalty')])
      .then(([client, loyalty]) => {if (alive) {setClient(client); setLoyalty(loyalty); setLoyaltyError('')}})
      .catch(error => {if (alive) setLoyaltyError(error.message)})
    return () => {alive = false}
  }, [request, clientId, loyaltyRefresh, clientRevision])
  function persist(cart: Cart[], payment: string, selected: number | null | undefined = clientId, points = bonus) {
    updateDraft(userId, draftId, current => cart.length || payment || selected
      ? {cart, payment, clientId: selected ?? undefined, bonus: points, updatedAt: Date.now(), requests: current?.requests ?? {}}
      : undefined)
  }
  function changeCart(next: Cart[]) {
    setCart(next)
    persist(next, payment)
  }
  function changePayment(next: string) {
    setPayment(next)
    persist(cart, next)
  }
  const [editor, setEditor] = useState<{id: string; draft: Assembly} | 'new'>()
  const [priceItem, setPriceItem] = useState<Cart>()
  const [validation, setValidation] = useState('')
  const [confirmCancel, setConfirmCancel] = useState(false)
  const assemblies = cart.flatMap(({id, choice}) => 'assembly' in choice ? [{id, assembly: choice.assembly}] : [])
  function cancelSale() {
    if (!assemblies.length) {
      onCancel()
      return
    }
    clearError()
    setConfirmCancel(true)
  }
  function dismissCancel() {
    setConfirmCancel(false)
    clearError()
  }
  async function saveToDisplay(id: string, assembly: Assembly) {
    const recommendation = assemblyPrice(assembly.components, assembly.fee, model.products)
    if (!await save('bouquets', {...assembly, recommendation}, 'Букет на витрине')) return false
    setCart(current => current.filter(line => line.id !== id))
    updateDraft(userId, draftId, current => {
      if (!current) return
      const cart = current.cart.filter(line => line.id !== id)
      if (cart.length || current.payment || current.clientId) return {...current, cart, updatedAt: Date.now()}
    })
    return true
  }
  async function saveAllToDisplay() {
    for (const {id, assembly} of assemblies) {
      if (!await saveToDisplay(id, assembly)) return
    }
    onCancel()
  }
  const editing = editor && editor !== 'new' ? editor : undefined

  const total = cartTotal(cart, model)
  const totalValid = Number.isSafeInteger(total) && total >= 0 && total <= maxSaleTotal
  const rate = (amount: number, percent: number) => Number(BigInt(amount) * BigInt(percent) / 10000n)
  const maxBonus = loyalty && totalValid ? Math.max(0, Math.min(client?.balance ?? 0, rate(total, loyalty.spend_percent))) : 0
  const spent = Number(bonus)
  const bonusValid = Number.isSafeInteger(spent) && spent >= 0 && spent <= maxBonus
  const cash = total - (bonusValid ? spent * 100 : 0)
  return <>
    <Button variant="outline" disabled={busy || !!pendingSale} onClick={cancelSale}>К списку</Button>
    <form onSubmit={event => {
      event.preventDefault()
      if (pendingSale) {
        void save('sales', pendingSale, 'Продажа проведена', 'sales/{id}').then(ok => {
          if (ok || !Object.keys(readDrafts(userId)[draftId]?.requests ?? {}).some(key => key.startsWith('["sales","POST",'))) {
            setPendingSale(undefined)
          }
        })
        return
      }
      if (!payment || !cart.length || !cartValid(cart, model)) {
        setValidation('Проверьте наличие позиций, распределение по партиям и способ оплаты')
        return
      }
      if (!totalValid) {
        setValidation('Сумма продажи слишком велика')
        return
      }
      if (!bonusValid || (clientId && (!loyalty || client?.id !== clientId || loyaltyError))) {
        setValidation('Проверьте клиента, доступный баланс и лимит бонусов')
        return
      }
      setValidation('')
      const body = {payment, total, lines: cart.map(item => latestChoice(item.choice, model)),
        ...(clientId ? {client_id: clientId, bonus_spend: spent} : {})}
      void save('sales', body, 'Продажа проведена', 'sales/{id}').then(ok => {
        if (!ok && readDrafts(userId)[draftId]?.requests[JSON.stringify(['sales', 'POST', body])]) setPendingSale(body)
        else if (!ok && clientId) setLoyaltyRefresh(count => count + 1)
      })
    }}>
      {pendingSale ? <div className="stack">
        <p role="status">Результат предыдущего проведения неизвестен. Повторите запрос, чтобы уточнить статус.</p>
        <ErrorText error={error} />
        <Button type="submit" disabled={busy}>Повторить проведение</Button>
      </div> : <CartEditor cart={cart} setCart={changeCart} model={model} busy={busy}
        onEditBouquet={(id, draft) => setEditor({id, draft})} onEditPrice={setPriceItem}
        onDisplay={(id, assembly) => void saveToDisplay(id, assembly)}
        action={<Button disabled={busy || cart.length >= 40} onClick={() => setEditor('new')}>Собрать букет</Button>}>
        <div className="sale-footer">
          <p className="sale-total">Итого {money(total)}</p>
          <div className="actions"><Button variant="outline" disabled={busy} onClick={() => setPicker(true)}>
            {clientId ? 'Сменить клиента' : 'Выбрать клиента'}</Button>
            {clientId && <Button variant="outline" disabled={busy} onClick={() => {
              setClientId(undefined); setClient(undefined); setLoyalty(undefined); setLoyaltyError(''); setBonus(''); persist(cart, payment, null, '')
            }}>Убрать клиента</Button>}</div>
          {clientId && (loyaltyError ? <><ErrorText error={loyaltyError} />
            <Button variant="outline" onClick={() => {setLoyaltyError(''); setLoyaltyRefresh(count => count + 1)}}>Обновить баланс</Button></> : client?.id !== clientId || !loyalty
            ? <p role="status">Загрузка клиента…</p> : <>
              <p><RouteLink navigate={navigate} aria-haspopup="dialog" href={`/clients/${client.id}`}>{client.name}</RouteLink> · Баланс {client.balance} бонусов</p>
              <label>Бонусов к списанию<input type="number" min={0} max={maxBonus} step={1} value={bonus}
                onChange={event => {setBonus(event.target.value); persist(cart, payment, clientId, event.target.value)}} /></label>
              <p>Доступно к списанию {maxBonus} · Начисление {totalValid ? rate(cash, loyalty.earn_percent) : '—'} бонусов</p>
              <p className="sale-total">К оплате деньгами {money(cash)}</p>
            </>)}
          <PaymentCards payment={payment} onChange={changePayment} busy={busy} />
          <ErrorText error={validation || (confirmCancel ? '' : error)} />
          <div className="actions sale-submit"><Button type="submit" disabled={busy}>Завершить продажу</Button>
            <Button variant="outline" disabled={busy} onClick={cancelSale}>Отмена</Button></div>
        </div>
      </CartEditor>}
    </form>
    {editor && <BouquetDialog model={model} draft={editing?.draft} inSale busy={busy} error=""
      stock={stockAfter(cart, model.batches, editing?.id).stock}
      onCancel={() => setEditor(undefined)} onSave={assembly => {
        const item: Cart = {id: editing?.id ?? crypto.randomUUID(), name: assembly.name, choice: {assembly, quantity: 1}}
        const next = editing ? cart.map(line => line.id === editing.id
          ? {...item, choice: {...item.choice, unit_price: line.choice.unit_price}} : line) : [...cart, item]
        if (!stockAfter(next, model.batches).valid) return false
        changeCart(next)
        setValidation('')
        setEditor(undefined)
      }} />}
    {priceItem && <SalePriceEditor item={priceItem} model={model} onClose={() => setPriceItem(undefined)} onSave={unit_price => {
      changeCart(cart.map(line => line.id === priceItem.id ? {...line, choice: {...line.choice, unit_price}} : line))
      setValidation('')
      setPriceItem(undefined)
    }} />}
    {picker && <ClientPicker navigate={navigate} request={request} timezone={model.timezone} onClose={() => setPicker(false)} onPick={chosen => {
      setClientId(chosen.id); setClient(chosen); setBonus(''); setLoyaltyError(''); setValidation('')
      setLoyaltyRefresh(count => count + 1); persist(cart, payment, chosen.id, ''); setPicker(false)
    }} />}
    {confirmCancel && <Dialog title="Отменить продажу?" busy={busy} onDismiss={dismissCancel}>
      <div className="stack">
        <p>{assemblies.length === 1
          ? 'При отмене собранный букет будет потерян. Можно сохранить его на витрину.'
          : 'При отмене собранные букеты будут потеряны. Можно сохранить их на витрину.'}</p>
        <p>Если букет уже собран физически, сохраните его на витрину или разберите. Иначе его компоненты продолжат числиться на складе как доступные.</p>
        {cart.length > assemblies.length && <p>Остальные позиции будут удалены из текущей продажи.</p>}
        <ErrorText error={error} />
        <div className="actions">
          <Button variant="outline" disabled={busy} onClick={dismissCancel}>Продолжить продажу</Button>
          <Button disabled={busy} onClick={() => void saveAllToDisplay()}>Сохранить на витрину</Button>
          <Button variant="outline" disabled={busy} onClick={onCancel}>Отменить продажу</Button>
        </div>
      </div>
    </Dialog>}
  </>
}

function ReturnEditor({sale, full, values, setValues}: {
  sale: Sale; full: boolean; values: Record<number, ReturnChoice>; setValues: (value: Record<number, ReturnChoice>) => void
}) {
  return sale.lines.map((line, i) => {
    const number = i + 1
    const available = remaining(line)
    if (available < 1) return null
    const choice = values[number] ?? {line: number, quantity: full ? available : 0, outcome: line.bouquet_id ? 'display' : ''}
    return <fieldset key={number} className="receipt-line"><legend>{line.name} · осталось {available} шт.</legend>
      {full ? <p>К возврату {available} шт.</p> : <Quantity label={`Вернуть · ${line.name}`} value={choice.quantity} min={0} max={available}
        onChange={quantity => setValues({...values, [number]: {...choice, quantity}})} />}
      {line.bouquet_id && choice.quantity > 0 && <DispositionEditor parts={line.allocations} value={choice} allowDisplay
        onChange={disposition => setValues({...values, [number]: {...disposition, line: number, quantity: choice.quantity}})} />}
    </fieldset>
  })
}

function initialReturns(sale: Sale): Record<number, ReturnChoice> {
  return Object.fromEntries(sale.lines.flatMap((line, i) => remaining(line) > 0
    ? [[i + 1, {line: i + 1, quantity: remaining(line), outcome: line.bouquet_id ? 'display' : ''}]] : []))
}

function SaleDetails({sale, action, model, admin, busy, error, clearError, navigate, save}: {
  sale: Sale; action?: string; model: Model; admin: boolean; busy: boolean; error: string;
  clearError: () => void; navigate: Navigate; save: Save
}) {
  const base = `sales/${sale.id}`
  const [mode, setMode] = useState<'payment' | 'full'>()
  const [payment, setPayment] = useState(sale.payment)
  const [openedVersion, setOpenedVersion] = useState(sale.version)
  const [fullReturns, setFullReturns] = useState<Record<number, ReturnChoice>>({})
  function dismiss() {setMode(undefined); clearError()}
  if (admin && (action === 'return' || action === 'adjustment')) {
    return <SaleRevision sale={sale} model={model} busy={busy} error={error} action={action} save={save}
      onCancel={() => {clearError(); navigate(base)}} />
  }
  const hasRemaining = sale.lines.some(line => remaining(line) > 0)
  return <>
    <p>{date(sale.created_at, model.timezone)} · {sale.author}</p>
    {sale.client_id && <p><RouteLink navigate={navigate} aria-haspopup="dialog" href={`/clients/${sale.client_id}`}>Карточка клиента</RouteLink> · Списано {sale.bonus_spent} · Начислено {sale.bonus_earned}</p>}
    <dl className="totals"><dt>Оплата</dt><dd>{paymentLabels[sale.payment]}</dd><dt>Исходный итог</dt><dd>{money(sale.total)}</dd>
      {sale.client_id && <><dt>Денежная часть исходной оплаты</dt><dd>{money(sale.total - sale.bonus_spent * 100)}</dd></>}
      <dt>Исходная себестоимость</dt><dd>{money(sale.cost)}</dd><dt>Текущая сумма</dt><dd>{money(outstanding(sale))}</dd></dl>
    <Grid headers={['Позиция', 'Цена за ед.', 'Себестоимость', 'Количество', 'Возвращено', 'Партии']} numeric={[1, 2, 3, 4]} rows={sale.lines.map((line, i) => ({
      id: i, cells: [line.name, money(line.price), money(line.cost), line.quantity, line.returned,
        <details><summary>Показать</summary><AllocationList parts={line.allocations} /></details>],
    }))} />
    <div className="actions">
      <Button variant="outline" onClick={() => {clearError(); setOpenedVersion(sale.version); setPayment(sale.payment); setMode('payment')}}>Исправить способ оплаты</Button>
      <Button variant="outline" disabled={!hasRemaining} onClick={() => {clearError(); setOpenedVersion(sale.version); setFullReturns(initialReturns(sale)); setMode('full')}}>Полный возврат</Button>
      {admin && <>
        <Button variant="outline" disabled={!hasRemaining} onClick={() => {clearError(); navigate(base + '/return')}}>Частичный возврат</Button>
        <Button variant="outline" onClick={() => {clearError(); navigate(base + '/adjustment')}}>Корректировка</Button>
      </>}
    </div>
    <h2>История изменений</h2>
    <Grid headers={['Дата', 'Операция', 'Автор', 'Изменение суммы', 'Подробности']} numeric={[3]} rows={sale.events.map(event => ({
      id: event.id, cells: [date(event.created_at, model.timezone), eventLabels[event.kind], event.author, money(event.delta),
        <div>
          {event.details.previous_payment && <p>{paymentLabels[event.details.previous_payment]} → {paymentLabels[event.details.payment ?? '']}</p>}
          {event.details.comment && <p>{event.details.comment}</p>}
          {event.details.returns?.map(choice => <p key={choice.line}>Возвращено: {sale.lines[choice.line - 1]?.name} × {choice.quantity}{choice.outcome && ` · ${outcomeLabels[choice.outcome]}`}
            {choice.salvage?.map(part => ` · партия №${part.batch_id}, пригодно ${part.quantity}`)}</p>)}
          {event.details.added?.map((line, i) => <p key={i}>Добавлено: {line.name} × {line.quantity}</p>)}
          {event.details.cash_refund !== undefined && event.details.refund > 0 && <p>Возвращено деньгами {money(event.details.cash_refund)}</p>}
          {!!event.details.bonus_restored && <p>Восстановлено бонусов {event.details.bonus_restored}</p>}
          {!!event.details.bonus_earned_delta && <p>Изменение начисления {event.details.bonus_earned_delta}</p>}
          {event.kind !== 'payment' && <p>Сумма {money(event.details.previous_total)} → {money(event.details.total)}</p>}
        </div>],
    }))} />
    {mode && <Dialog title={mode === 'payment' ? 'Исправление способа оплаты' : 'Полный возврат'} busy={busy} onDismiss={dismiss}>
      <form className="stack" onSubmit={async event => {
        event.preventDefault()
        const ok = mode === 'payment'
          ? await save(base + '/payment', {payment, version: openedVersion}, 'Способ оплаты исправлен')
          : await save(base + '/return', {full: true, returns: Object.values(fullReturns), version: openedVersion}, 'Возврат проведён')
        if (ok) dismiss()
      }}>
        {mode === 'payment' ? <Payment payment={payment} onChange={setPayment} /> : <>
          <RefundSummary gross={outstanding(sale)} points={sale.bonus_remaining} />
          <ReturnEditor sale={sale} full values={fullReturns} setValues={setFullReturns} />
        </>}
        <ErrorText error={error} />
        <div className="actions"><Button type="submit" disabled={busy || openedVersion !== sale.version || (mode === 'payment' && payment === sale.payment)}>Подтвердить</Button>
          <Button variant="outline" onClick={dismiss} disabled={busy}>Отмена</Button></div>
      </form>
    </Dialog>}
  </>
}

function RefundSummary({gross, points}: {gross: number; points: number}) {
  return <p>К возврату {money(gross - points * 100)}{points > 0 && ` и ${points} бонусов`}</p>
}

function SaleRevision({sale, model, action, busy, error, save, onCancel}: {
  sale: Sale; model: Model; action: 'return' | 'adjustment'; busy: boolean; error: string; save: Save; onCancel: () => void
}) {
  const [values, setValues] = useState<Record<number, ReturnChoice>>({})
  const [cart, setCart] = useState<Cart[]>([])
  const [total, setTotal] = useState('')
  const [comment, setComment] = useState('')
  const [validation, setValidation] = useState('')
  const [openedVersion] = useState(sale.version)
  const adjustment = action === 'adjustment'
  const choices = Object.values(values).filter(choice => Number.isInteger(choice.quantity) && choice.quantity > 0)
  const gross = sale.lines.reduce((sum, line) => sum + remaining(line) * line.price, 0)
  const units = sale.lines.reduce((sum, line) => sum + remaining(line), 0)
  const returnedUnits = choices.reduce((sum, choice) => sum + choice.quantity, 0)
  const returnedGross = choices.reduce((sum, choice) => sum + choice.quantity * sale.lines[choice.line - 1].price, 0)
  const totalBefore = outstanding(sale)
  const proportional = returnedUnits === units ? outstanding(sale)
    : gross ? Number(BigInt(outstanding(sale)) * BigInt(returnedGross) / BigInt(gross))
    : units ? Number(BigInt(outstanding(sale)) * BigInt(returnedUnits) / BigInt(units)) : 0
  const points = returnedUnits === units ? sale.bonus_remaining : totalBefore > 0
    ? Math.max(Number(BigInt(sale.bonus_remaining) * BigInt(proportional) / BigInt(totalBefore)),
      sale.bonus_remaining - Math.floor((totalBefore - proportional) / 100)) : 0
  const refund = Math.max(proportional, points * 100)
  return <form className="stack" onSubmit={event => {
    event.preventDefault()
    const typed = total ? cents(total, 1_000_000_000_000_000) : null
    if ((!adjustment && !choices.length) || (adjustment && (!comment.trim() || !cartValid(cart, model) || (typed !== null && !Number.isFinite(typed))))) {
      setValidation('Проверьте позиции, сумму и причину операции')
      return
    }
    setValidation('')
    void save(`sales/${sale.id}/${action}`, {
      version: openedVersion, returns: choices, comment,
      ...(adjustment ? {lines: cart.map(item => item.choice), total: typed} : {}),
    }, adjustment ? 'Корректировка проведена' : 'Возврат проведён', `sales/${sale.id}`)
  }}>
    <h2>{adjustment ? 'Корректировка' : 'Частичный возврат'}</h2>
    <ReturnEditor sale={sale} full={false} values={values} setValues={setValues} />
    {adjustment && <>
      <CartEditor cart={cart} setCart={setCart} model={model} />
      <p>Расчётный итог {money(outstanding(sale) - refund + cartTotal(cart, model))}</p>
      <Amount label="Новый итог вручную, ₸" value={total} onChange={setTotal} max={1_000_000_000_000_000} />
    </>}
    {!adjustment && <RefundSummary gross={refund} points={points} />}
    <label>{adjustment ? 'Причина корректировки' : 'Комментарий'}<textarea maxLength={1000} required={adjustment}
      value={comment} onChange={event => setComment(event.target.value)} /></label>
    <ErrorText error={validation || error} />
    <div className="actions"><Button type="submit" disabled={busy || openedVersion !== sale.version}>Подтвердить</Button>
      <Button variant="outline" onClick={onCancel} disabled={busy}>Отмена</Button></div>
  </form>
}
