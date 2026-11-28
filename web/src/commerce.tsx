import {ItemName, ProductName} from './thumbnail'
import {ClientPicker, displayPhone} from './loyalty'
import type {Client, ClientSummary, LoyaltySettings} from './loyalty'
import {useEffect, useId, useRef, useState} from 'react'
import type {FormEvent, ReactNode} from 'react'
import {RouteLink} from './components/route-link'
import {Button} from './components/ui/button'
import {Dialog} from './components/ui/dialog'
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
type Assembly = {recipe_id: number; name: string; fee: number; price: number | null; recommendation?: number; components: Component[]}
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
  const available = batches.filter(batch => batch.product_id === part.product_id && batch.remaining > 0)
  const suggested = fifo(available, part.quantity)
  const selected = part.batches ?? suggested
  const total = selected.reduce((sum, item) => sum + item.quantity, 0)
  return <details>
    <summary>Партии и себестоимость · {money(selected.reduce((sum, item) => sum + (batches.find(b => b.id === item.batch_id)?.cost ?? 0) * (item.quantity || 0), 0))}</summary>
    <p>{part.batches ? 'Партии выбраны вручную' : 'Предложены старейшие доступные партии'}</p>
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
  </details>
}

function Parts({parts, setParts, model, assembly}: {
  parts: Component[]; setParts: (parts: Component[]) => void; model: Model; assembly: boolean
}) {
  function change(index: number, part: Component) {
    setParts(parts.map((item, i) => i === index ? part : item))
  }
  return <>
    {parts.map((part, index) => <fieldset className="receipt-line" key={index}><legend>Компонент {index + 1}</legend>
      <div className="stock-fields">
        <Choice label={`Товар компонента ${index + 1}`} value={String(part.product_id || '')}
          onChange={product => change(index, {product_id: Number(product), quantity: part.quantity})}
          choices={model.products.filter(p => p.id === part.product_id || !parts.some(item => item.product_id === p.id))
            .map(p => ({value: String(p.id), label: p.name}))} />
        <Quantity label={`Количество компонента ${index + 1}`} value={part.quantity}
          onChange={quantity => change(index, {...part, quantity, batches: undefined})} />
      </div>
      {assembly && part.product_id > 0 && <BatchEditor part={part} batches={model.batches}
        onChange={batches => change(index, {...part, batches})} />}
      <Button variant="outline" disabled={parts.length === 1} onClick={() => setParts(parts.filter((_, i) => i !== index))}>Удалить компонент</Button>
    </fieldset>)}
    <Button variant="outline" disabled={parts.length >= 40 || parts.length >= model.products.length}
      onClick={() => setParts([...parts, emptyPart()])}>Добавить компонент</Button>
  </>
}

function assemblyPrice(parts: Component[], fee: number, products: Product[]) {
  return fee + parts.reduce((sum, part) => sum + (products.find(p => p.id === part.product_id)?.retail ?? 0) * (part.quantity || 0), 0)
}

function assemblyValid(parts: Component[], batches: Batch[]) {
  return parts.every(part => part.product_id && (part.batches ?? fifo(batches.filter(b => b.product_id === part.product_id), part.quantity))
    .reduce((sum, batch) => sum + batch.quantity, 0) === part.quantity)
}

function BouquetEditor({model, recipe, draft, template, onSave, onCancel, busy, error}: {
  model: Model; recipe?: Recipe; draft?: Assembly; template: boolean; onSave: (assembly: Assembly) => void; onCancel: () => void; busy: boolean; error: string
}) {
  const [recipeID, setRecipeID] = useState(draft?.recipe_id ?? recipe?.id ?? 0)
  const [name, setName] = useState(draft?.name ?? recipe?.name ?? '')
  const [parts, setParts] = useState(draft?.components ?? recipe?.components ?? [emptyPart()])
  const [fee, setFee] = useState(String((draft?.fee ?? recipe?.fee ?? 0) / 100))
  const [price, setPrice] = useState(draft?.price == null ? '' : String(draft.price / 100))
  const [validation, setValidation] = useState('')
  const feeCents = cents(fee)
  const recommendation = assemblyPrice(parts, feeCents || 0, model.products)
  function selectRecipe(value: string) {
    const selected = model.recipes.find(r => String(r.id) === value)
    setRecipeID(selected?.id ?? 0)
    setName(selected?.name ?? '')
    setParts(selected?.components ?? [emptyPart()])
    setFee(String((selected?.fee ?? 0) / 100))
    setPrice('')
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    const priceCents = price ? cents(price) : null
    if (!name.trim() || !Number.isFinite(feeCents) || (priceCents !== null && !Number.isFinite(priceCents))) {
      setValidation('Укажите название и проверьте суммы')
      return
    }
    if (parts.some(part => !part.product_id) || (!template && !assemblyValid(parts, model.batches))) {
      setValidation('Выберите товары и распределите количество по доступным партиям')
      return
    }
    setValidation('')
    onSave({recipe_id: recipeID, name, fee: feeCents, price: priceCents, recommendation: template ? undefined : recommendation, components: parts})
  }
  return <form className="stack" onSubmit={submit}>
    {!template && model.recipes.length > 0 && <Choice label="Рецепт" value={String(recipeID)} onChange={selectRecipe}
      choices={[{value: '0', label: 'Без рецепта'}, ...model.recipes.map(r => ({value: String(r.id), label: r.name}))]} />}
    <label>Название<input required maxLength={120} value={name} onChange={e => setName(e.target.value)} /></label>
    <Parts parts={parts} setParts={setParts} model={model} assembly={!template} />
    <Amount label="Доплата за сборку, ₸" value={fee} onChange={setFee} required />
    {!template && <>
      <dl className="totals"><dt>Компоненты и упаковка</dt><dd>{money(recommendation - (feeCents || 0))}</dd>
        {feeCents > 0 && <><dt>Сборка</dt><dd>{money(feeCents)}</dd></>}
        <dt>Рекомендованная цена</dt><dd>{money(recommendation)}</dd></dl>
      <Amount label="Цена вручную, ₸" value={price} onChange={setPrice} />
    </>}
    <ErrorText error={validation || error} />
    <div className="actions"><Button type="submit" disabled={busy}>{template ? 'Сохранить рецепт' : draft ? 'Сохранить изменения' : 'Подтвердить состав'}</Button>
      <Button variant="outline" disabled={busy} onClick={onCancel}>{template || draft ? 'Отмена' : 'Разобрать без расхода'}</Button></div>
  </form>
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

export function Commerce({page, subpage, request, admin, navigate, userId}: {
  page: Page; subpage?: string; request: Request; admin: boolean; navigate: Navigate; userId: number
}) {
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
  }, [request, revision, page])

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

  if (!model || (page === 'sales' && subpage === 'new')) return <section className="panel stock"><h1>{commercePages[page]}</h1>
    <ErrorText error={loadError} />{loadError ? <Button onClick={() => refresh(n => n + 1)}>Повторить</Button> : <p role="status">Загрузка…</p>}</section>

  const back = () => {setError(''); navigate(page)}
  const openDraft = (id: string = crypto.randomUUID()) => navigate(`sales/new/${id}`)
  let heading: string = commercePages[page]
  let content: ReactNode
  if (page === 'recipes' && subpage && admin) {
    const recipe = model.recipes.find(item => String(item.id) === subpage)
    heading = recipe ? 'Редактирование рецепта' : 'Новый рецепт'
    content = recipe || subpage === 'new' ? <BouquetEditor key={subpage} model={model} recipe={recipe} template busy={busy}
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
  } else if (page === 'bouquets' && (subpage === 'new' || subpage?.startsWith('new/'))) {
    const recipe = model.recipes.find(item => String(item.id) === subpage?.slice(4))
    heading = 'Сборка букета на витрину'
    content = subpage === 'new' || recipe ? <BouquetEditor key={subpage} model={model} recipe={recipe} template={false} busy={busy} error={error} onCancel={back}
      onSave={body => void save('bouquets', body, 'Букет на витрине', 'bouquets')} /> : <p>Рецепт не найден</p>
  } else if (page === 'bouquets') {
    content = <Display model={model} bouquetId={subpage} busy={busy} error={error} clearError={() => setError('')} navigate={navigate} save={save} />
  } else if (draftId) {
    heading = 'Новая продажа'
    content = <Checkout key={draftId} request={request} userId={userId} draftId={draftId} model={model} busy={busy} error={error} save={save}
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
          sale.client_id ? <a href={`/clients/${sale.client_id}`}>{clients.get(sale.client_id)?.name ?? `№${sale.client_id}`}</a> : '—',
          paymentLabels[sale.payment], money(sale.total), money(outstanding(sale)),
          <Button variant="outline" onClick={() => navigate(`sales/${sale.id}`)}>Открыть</Button>],
      }))} />
    </>
  }
  return <section className="panel stock commerce">
    {!draftId && <div className="section-heading"><h1>{heading}</h1>
      {subpage && !clientFilter && <Button variant="outline" onClick={back} disabled={busy}>К списку</Button>}</div>}
    <ErrorText error={loadError} />{content}
  </section>
}

function AllocationList({parts}: {parts: Allocation[]}) {
  return <ul>{parts.map(part => <li key={part.batch_id}>{part.name} × {part.quantity} · партия №{part.batch_id} · {money(part.cost)} за ед.</li>)}</ul>
}

function Display({model, busy, error, clearError, navigate, save, bouquetId}: {
  model: Model; bouquetId?: string; busy: boolean; error: string; clearError: () => void; navigate: Navigate; save: Save
}) {
  const [selected, select] = useState<Bouquet>()
  const [choice, setChoice] = useState<Disposition>({outcome: 'dismantle'})
  function dismiss() {select(undefined); clearError()}
  const items = bouquetId ? model.bouquets.filter(item => String(item.id) === bouquetId) : model.bouquets
  return <>
    {bouquetId ? <div><RouteLink navigate={navigate} href="/bouquets">Вся витрина</RouteLink></div> : <Button onClick={() => navigate('bouquets/new')}>Собрать букет</Button>}
    {bouquetId && !items.length && <p>Букета больше нет на витрине</p>}
    <Grid headers={['Букет', 'Цена', 'Себестоимость', 'Состав', 'Действия']} numeric={[1, 2]} rows={items.map(bouquet => ({
      id: bouquet.id, cells: [<ItemName name={`№${bouquet.id} · ${bouquet.name}`} />, money(bouquet.price), money(bouquet.cost),
        <details open={bouquetId ? true : undefined}><summary>Компоненты</summary><AllocationList parts={bouquet.components} />
          <p>Сборка {money(bouquet.fee)} · рекомендация {money(bouquet.recommendation)}</p></details>,
        <Button variant="outline" onClick={() => {clearError(); select(bouquet); setChoice({outcome: 'dismantle'})}}>Разобрать или списать</Button>],
    }))} />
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

function cartValid(cart: Cart[], model: Model) {
  const stock = model.batches.map(batch => ({...batch}))
  const usedBouquets = new Set<number>()
  return cart.every(({choice}) => {
    if ('bouquet_id' in choice) {
      if (usedBouquets.has(choice.bouquet_id) || !model.bouquets.some(b => b.id === choice.bouquet_id)) return false
      usedBouquets.add(choice.bouquet_id)
      return true
    }
    const parts = 'assembly' in choice ? choice.assembly.components : [choice]
    return parts.every(part => {
      if (!Number.isInteger(part.quantity) || part.quantity < 1 || part.quantity > 10000) return false
      const available = stock.filter(batch => batch.product_id === part.product_id)
      const picks = part.batches ?? fifo(available, part.quantity)
      return picks.reduce((sum, pick) => sum + pick.quantity, 0) === part.quantity && picks.every(pick => {
        const batch = available.find(batch => batch.id === pick.batch_id)
        if (!batch || !Number.isInteger(pick.quantity) || pick.quantity <= 0 || pick.quantity > batch.remaining) return false
        batch.remaining -= pick.quantity
        return true
      })
    })
  })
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

function CartEditor({cart, setCart, model, onEditBouquet, onEditPrice}: {
  cart: Cart[]; setCart: (cart: Cart[]) => void; model: Model; onEditBouquet?: (id: string, assembly: Assembly) => void
  onEditPrice?: (item: Cart) => void
}) {
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const searchKey = query.trim().toLocaleLowerCase('ru')
  const matches = (name: string) => name.toLocaleLowerCase('ru').includes(searchKey)
  const products = model.products.filter(p => p.remaining > 0 && matches(p.name))
  const bouquets = model.bouquets.filter(b => matches(b.name) && !cart.some(({choice}) => 'bouquet_id' in choice && choice.bouquet_id === b.id))
  function add(item: Cart) {
    const existing = cart.find(line => line.id === item.id)
    if (existing && 'product_id' in existing.choice && existing.choice.quantity < 10000) {
      setCart(cart.map(line => line.id === item.id
        ? {...line, choice: {...existing.choice, quantity: existing.choice.quantity + 1, batches: undefined}}
        : line))
    } else if (!existing && cart.length < 40) setCart([...cart, item])
  }
  const productItem = (p: Product): Cart => ({id: `product-${p.id}`, name: p.name, choice: {product_id: p.id, quantity: 1}})
  const bouquetItem = (b: Bouquet): Cart => ({id: `bouquet-${b.id}`, name: `№${b.id} · ${b.name}`, choice: {bouquet_id: b.id, quantity: 1}})

  return <div className="checkout">
    <section className="stack"><h2>Каталог и витрина</h2>
      <label>Поиск товаров и букетов<input type="search" ref={search} value={query} onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
          event.preventDefault()
          const first = products[0] ? productItem(products[0]) : bouquets[0] ? bouquetItem(bouquets[0]) : undefined
          if (first) add(first)
        }} /></label>
      <ul className="cart-results">
        {products.map(p => <li key={p.id}><Button variant="outline" onClick={() => add(productItem(p))}><ProductName name={p.name} category={p.category} /> · {money(p.retail)} · {p.remaining} шт.</Button></li>)}
        {bouquets.map(b => <li key={`b-${b.id}`}><Button variant="outline" onClick={() => add(bouquetItem(b))}><ItemName name={`№${b.id} · ${b.name}`} /> · {money(b.price)}</Button></li>)}
      </ul>
      {!products.length && !bouquets.length && <p>Доступные позиции не найдены</p>}
    </section>
    <section className="stack"><h2>Позиции</h2>
      {cart.length === 0 && <p>Добавьте позиции из каталога или с витрины</p>}
      {cart.map(item => {
        const choice = item.choice
        const setChoice = (next: SaleChoice) => setCart(cart.map(line => item.id === line.id ? {...item, choice: next} : line))
        return <fieldset className="receipt-line" key={item.id}><legend>{item.name}</legend>
          {'product_id' in choice && <>
            <Quantity label={`Количество · ${item.name}`} value={choice.quantity} onChange={quantity => setChoice({...choice, quantity, batches: undefined})} />
            <BatchEditor part={choice} batches={model.batches} onChange={batches => setChoice({...choice, batches})} />
          </>}
          <p>{money(cartPrice(item, model) * (choice.quantity || 0))}</p>
          {onEditPrice && <Button variant="outline" onClick={() => onEditPrice(item)}>
            {choice.unit_price === undefined ? 'Изменить цену' : `Цена за единицу ${money(choice.unit_price)} · Изменить`}
          </Button>}
          {'assembly' in choice && onEditBouquet && <Button variant="outline"
            onClick={() => onEditBouquet(item.id, choice.assembly)}>Редактировать букет</Button>}
          <Button variant="outline" onClick={() => {setCart(cart.filter(line => line.id !== item.id)); search.current?.focus()}}>
            {'assembly' in choice ? 'Разобрать без расхода' : 'Убрать позицию'}
          </Button>
        </fieldset>
      })}
    </section>
  </div>
}

function Checkout({model, busy, error, save, onCancel, clearError, userId, draftId, request}: {
  request: Request; model: Model; busy: boolean; error: string; save: Save; onCancel: () => void; clearError: () => void; userId: number; draftId: string
}) {
  const [draft] = useState(() => readDrafts(userId)[draftId])
  const [pendingSale, setPendingSale] = useState<object | undefined>(() => {
    const signature = Object.keys(draft?.requests ?? {}).find(value => value.startsWith('["sales","POST",'))
    return signature ? JSON.parse(signature)[2] as object : undefined
  })
  const [cart, setCart] = useState<Cart[]>(draft?.cart ?? [])
  const [payment, setPayment] = useState(draft?.payment ?? '')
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
  }, [request, clientId, loyaltyRefresh])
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
  if (editor) {
    const editing = editor !== 'new' ? editor : undefined
    return <><h1>Новая продажа</h1><h2>{editing ? 'Редактирование букета' : 'Букет при покупателе'}</h2>
      <BouquetEditor model={model} draft={editing?.draft} template={false} busy={busy} error={error}
        onCancel={() => setEditor(undefined)} onSave={assembly => {
          const item: Cart = {id: editing?.id ?? crypto.randomUUID(), name: assembly.name, choice: {assembly, quantity: 1}}
          changeCart(editing ? cart.map(line => line.id === editing.id
            ? {...item, choice: {...item.choice, unit_price: line.choice.unit_price}} : line) : [...cart, item])
          setValidation('')
          setEditor(undefined)
        }} /></>
  }

  const total = cartTotal(cart, model)
  const totalValid = Number.isSafeInteger(total) && total >= 0 && total <= maxSaleTotal
  const rate = (amount: number, percent: number) => Number(BigInt(amount) * BigInt(percent) / 10000n)
  const maxBonus = loyalty && totalValid ? Math.max(0, Math.min(client?.balance ?? 0, rate(total, loyalty.spend_percent))) : 0
  const spent = Number(bonus)
  const bonusValid = Number.isSafeInteger(spent) && spent >= 0 && spent <= maxBonus
  const cash = total - (bonusValid ? spent * 100 : 0)
  return <>
    <div className="section-heading"><h1>Новая продажа</h1>
      <Button variant="outline" disabled={busy || !!pendingSale} onClick={cancelSale}>К списку</Button>
    </div>
    <form className="stack" onSubmit={event => {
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
      {pendingSale ? <p role="status">Результат предыдущего проведения неизвестен. Повторите запрос, чтобы уточнить статус.</p> : <>
      <CartEditor cart={cart} setCart={changeCart} model={model} onEditBouquet={(id, draft) => setEditor({id, draft})}
        onEditPrice={busy ? undefined : setPriceItem} />
      <Button variant="outline" disabled={busy || cart.length >= 40} onClick={() => setEditor('new')}>Собрать букет</Button>
      <p className="sale-total">Итого {money(total)}</p>
      <div className="actions"><Button variant="outline" disabled={busy} onClick={() => setPicker(true)}>
        {clientId ? 'Сменить клиента' : 'Выбрать клиента'}</Button>
        {clientId && <Button variant="outline" disabled={busy} onClick={() => {
          setClientId(undefined); setClient(undefined); setLoyalty(undefined); setLoyaltyError(''); setBonus(''); persist(cart, payment, null, '')
        }}>Убрать клиента</Button>}</div>
      {clientId && (loyaltyError ? <><ErrorText error={loyaltyError} />
        <Button variant="outline" onClick={() => {setLoyaltyError(''); setLoyaltyRefresh(count => count + 1)}}>Обновить баланс</Button></> : client?.id !== clientId || !loyalty
        ? <p role="status">Загрузка клиента…</p> : <>
          <p><a href={`/clients/${client.id}`} target="_blank" rel="noreferrer">{client.name}</a> · Баланс {client.balance} бонусов</p>
          <label>Бонусов к списанию<input type="number" min={0} max={maxBonus} step={1} value={bonus}
            onChange={event => {setBonus(event.target.value); persist(cart, payment, clientId, event.target.value)}} /></label>
          <p>Доступно к списанию {maxBonus} · Начисление {totalValid ? rate(cash, loyalty.earn_percent) : '—'} бонусов</p>
          <p className="sale-total">К оплате деньгами {money(cash)}</p>
        </>)}
      <Payment payment={payment} onChange={changePayment} />
      </>}
      <ErrorText error={validation || (confirmCancel ? '' : error)} />
      <div className="actions"><Button type="submit" disabled={busy}>{pendingSale ? 'Повторить проведение' : 'Завершить продажу'}</Button>
        <Button variant="outline" disabled={busy || !!pendingSale} onClick={cancelSale}>Отмена</Button></div>
    </form>
    {priceItem && <SalePriceEditor item={priceItem} model={model} onClose={() => setPriceItem(undefined)} onSave={unit_price => {
      changeCart(cart.map(line => line.id === priceItem.id ? {...line, choice: {...line.choice, unit_price}} : line))
      setValidation('')
      setPriceItem(undefined)
    }} />}
    {picker && <ClientPicker request={request} timezone={model.timezone} onClose={() => setPicker(false)} onPick={chosen => {
      setClientId(chosen.id); setClient(chosen); setBonus(''); setLoyaltyError(''); setValidation('')
      setLoyaltyRefresh(count => count + 1); persist(cart, payment, chosen.id, ''); setPicker(false)
    }} />}
    {!pendingSale && assemblies.map(({id, assembly}) => <div key={id} className="actions">
      <Button variant="outline" disabled={busy} onClick={() => void saveToDisplay(id, assembly)}>
        Сохранить на витрину · {assembly.name}
      </Button>
    </div>)}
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
    {sale.client_id && <p><a href={`/clients/${sale.client_id}`}>Карточка клиента</a> · Списано {sale.bonus_spent} · Начислено {sale.bonus_earned}</p>}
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
