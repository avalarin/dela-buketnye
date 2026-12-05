import {PanelPage} from './components/section-page'
import {money} from './lib/money'
import {StockSummary} from './stock-summary'
import {RouteLink} from './components/route-link'
import {ProductName} from './thumbnail'
import {ProductPhotoField, fileData} from './product-photo'
import type {ProductPhotoChoice} from './product-photo'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Button } from './components/ui/button'
import { Dialog } from './components/ui/dialog'
import { DetailDialog } from './components/ui/detail-dialog'
import { Grid } from './components/ui/grid'
import type { Category } from './categories'
import { Select } from './components/ui/select'
import { DialogToastViewport, useToast } from './components/ui/toast'

export type Request = <T>(path: string, method?: string, body?: object) => Promise<T>
export type StockPage = 'products' | 'receipts' | 'batches' | 'movements'
export const stockPages = {products: 'Каталог', receipts: 'Накладные', batches: 'Остатки', movements: 'Журнал движений'}
const reasons = {inventory_surplus: 'Излишек при инвентаризации', inventory_shortage: 'Недостача при инвентаризации', inventory_revalue_in: 'Переоценка остатка · приход', inventory_revalue_out: 'Переоценка остатка · расход', receipt: 'Приход', wilt: 'Увядание', damage: 'Повреждение', spoilage: 'Порча', shortage: 'Недостача', other: 'Другая причина', assembly: 'Сборка букета', sale: 'Продажа', return: 'Возврат', dismantle: 'Разбор букета', bouquet_loss: 'Списание букета или компонентов'}

export type Product = {id: number; name: string; category: string; category_name: string; retail: number; markup: string | null; remaining: number; photo_key: string | null; photo_revision: string | null}
type Line = {product_id: number; quantity: number; cost: number; retail: number; previous_retail: number; keep_price: boolean; markup: string | null}
type Receipt = {id: number; reference: string; received: string; version: number; posted_at: string | null; total: number; lines: Line[]}
export type Batch = {id: number; product_id: number; name: string; received: string; reference: string; remaining: number; cost: number; retail: number}
type Movement = {id: number; batch_id: number | null; name: string; created_at: string; quantity: number; cost: number; reason: keyof typeof reasons; comment: string; has_photo: boolean}
type EditLine = {product: number; quantity: string; cost: string; retail: string; markup: string; keep: boolean; remember: boolean; priceEdited: boolean}
type Draft = {id?: number; version?: number; reference: string; received: string; lines: EditLine[]}

const emptyLine = (markup: string): EditLine => ({product: 0, quantity: '1', cost: '', retail: '', markup, keep: false, remember: false, priceEdited: false})
const options = (items: Record<string, string>) => Object.entries(items).map(([value, label]) => ({value, label}))
const writeoffReasons = options(reasons).filter(option => ['wilt', 'damage', 'spoilage', 'shortage', 'other'].includes(option.value))

function decimal(value: string, digits: number, wholeDigits = 10) {
  const normalized = value.replace(',', '.')
  if (!new RegExp(`^-?\\d{1,${wholeDigits}}(\\.\\d{1,${digits}})?$`).test(normalized)) return null
  const [whole, fraction = ''] = normalized.replace(/^-/, '').split('.')
  const result = BigInt(whole + fraction.padEnd(digits, '0'))
  return normalized.startsWith('-') ? -result : result
}

function price(cost: string, markup: string) {
  const c = decimal(cost, 2)
  const m = decimal(markup, 4)
  return c === null || c <= 0n || m === null || m < -1000000n || m > 100000000n
    ? '' : String(Number((c * (1000000n + m) + 500000n) / 1000000n) / 100)
}

function percent(cost: string, retail: string) {
  const c = decimal(cost, 2)
  const r = decimal(retail, 2)
  return c === null || c <= 0n || r === null || r < 0n
    ? '' : String(Number((r * 1000000n + c / 2n) / c - 1000000n) / 10000)
}

export function cents(value: string, max = 10000000000) {
  const parsed = decimal(value, 2, 14)
  return parsed !== null && parsed >= 0n && parsed <= BigInt(max) ? Number(parsed) : NaN
}


export function Stock({page, request, admin, draftRoute, query = '', navigate}: {
  page: StockPage; request: Request; admin: boolean; draftRoute?: string; query?: string; navigate: (route: string, replace?: boolean) => void
}) {
  const [data, setData] = useState<{products: Product[]; categories: Category[]; receipts: Receipt[]; batches: Batch[]; movements: Movement[]; markup: string; timezone: string}>()
  const [revision, refresh] = useState(0)
  const [error, setError] = useState('')
  const showToast = useToast()
  const [busy, setBusy] = useState(false)
  const [product, setProduct] = useState<Partial<Product>>()
  const [draft, setDraft] = useState<Draft>()
  const [openedId, setOpenedId] = useState<number>()
  const opened = data?.receipts.find(receipt => receipt.id === openedId)
  const [photo, setPhoto] = useState<Movement>()

  useEffect(() => {
    let current = true
    Promise.all([
      request<Product[]>('products'),
      (page === 'products' && admin) || page === 'batches' ? request<Category[]>('categories') : [],
      page === 'receipts' ? request<Receipt[]>('receipts') : [],
      page === 'batches' ? request<Batch[]>('batches') : [],
      page === 'movements' ? request<Movement[]>('movements') : [],
      page === 'receipts' ? request<{markup: string; timezone: string}>('shop') : undefined,
      page === 'movements' ? request<{timezone: string}>('stock/timezone') : undefined,
    ]).then(([products, categories, receipts, batches, movements, settings, stockTime]) => {
      if (current && page === 'batches') setError('')
      if (current) setData({products, categories, receipts, batches, movements, markup: settings?.markup ?? '0', timezone: settings?.timezone ?? stockTime?.timezone ?? 'UTC'})
    }).catch(e => { if (current) setError(e.message) })
    return () => { current = false }
  }, [page, admin, request, revision])

  async function run(action: () => Promise<void>, success: string) {
    setBusy(true)
    setError('')
    try {
      await action()
      showToast(success)
      refresh(value => value + 1)
    } catch (e) { setError((e as Error).message); refresh(value => value + 1) }
    finally { setBusy(false) }
  }

  const filters = new URLSearchParams(query)
  const batchProductId = page === 'batches' ? filters.get('product') : null
  const batchProduct = data?.products.find(item => String(item.id) === batchProductId)

  const allBatches = new URLSearchParams(filters)
  allBatches.set('product', 'all')

  function closeBatches() {
    if (history.state?.openedBatches) {
      history.back()
      return
    }
    const next = new URLSearchParams(filters)
    next.delete('product')
    navigate('batches' + (next.size ? '?' + next : ''), true)
  }

  const findProduct = (id: number) => data?.products.find(p => p.id === id)

  function editLine(index: number, change: Partial<EditLine>) {
    setDraft(current => current && ({...current, lines: current.lines.map((line, i) => i === index ? {...line, ...change} : line)}))
  }

  const receiptToEdit = data?.receipts.find(receipt => String(receipt.id) === draftRoute && !receipt.posted_at)
  const drafting = draftRoute === 'new' || !!receiptToEdit
  const draftKey = draft && (draft.id === undefined ? 'new' : String(draft.id))
  const editor = drafting && draftKey === draftRoute ? draft : undefined

  useEffect(() => {
    if (!draftRoute) { setDraft(undefined); return }
    if (!data || draftKey === draftRoute) return
    const receipt = data.receipts.find(item => String(item.id) === draftRoute && !item.posted_at)
    if (draftRoute === 'new') {
      const received = new Intl.DateTimeFormat('sv-SE', {timeZone: data.timezone}).format(new Date())
      setDraft({reference: '', received, lines: [emptyLine(data.markup)]})
    } else if (receipt) {
      setDraft({...receipt, lines: receipt.lines.map(line => {
        const cost = String(line.cost / 100)
        const retail = String(line.retail / 100)
        return {product: line.product_id, quantity: String(line.quantity), cost, retail,
          markup: line.markup ?? percent(cost, retail), keep: line.keep_price, remember: line.markup !== null, priceEdited: true}
      })})
    }
  }, [data, draftKey, draftRoute])

  function goToReceipt(route: string, replace?: boolean) {
    setOpenedId(undefined)
    setError('')
    navigate(route, replace)
  }

  function saveDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft) return
    const lines = draft.lines.map(line => ({
      product_id: line.product, quantity: Number(line.quantity), cost: cents(line.cost),
      retail: line.keep && line.retail === '' ? findProduct(line.product)?.retail ?? 0 : cents(line.retail),
      previous_retail: findProduct(line.product)?.retail ?? 0,
      keep_price: line.keep, markup: line.remember && cents(line.cost) > 0 ? line.markup.replace(',', '.') : null,
    }))
    if (lines.some(line => !Number.isFinite(line.cost) || !Number.isFinite(line.retail))) {
      setError('Введите закупочную и розничную цены с точностью до двух знаков после запятой')
      return
    }
    void run(async () => {
      await request(draft.id ? `receipts/${draft.id}` : 'receipts', draft.id ? 'PUT' : 'POST', {
        reference: draft.reference, received: draft.received, version: draft.version ?? 0, lines,
      })
      navigate('receipts', true)
    }, 'Черновик сохранён')
  }

  return <PanelPage panelClassName="stock" title={draftRoute === 'new' ? 'Новая накладная' : draftRoute ? 'Редактирование черновика' : stockPages[page]}>
    {error && !product && !opened && (!data || batchProductId === null) && <p role="alert" className="notice error">{error}</p>}
    {!data && error && <Button variant="outline" onClick={() => {setError(''); refresh(value => value + 1)}}>Повторить</Button>}
    {!data && !error && <p role="status">Загрузка…</p>}
    {data && page === 'products' && <>
      {admin && <Button onClick={() => {setError(''); setProduct({category: data.categories.find(c => c.id === 'flower')?.id ?? data.categories[0]?.id})}}>Добавить товар</Button>}
      {product && <ProductDialog product={product} categories={data.categories} request={request}
        onDismiss={() => setProduct(undefined)} onSaved={() => refresh(value => value + 1)} />}
      <Grid headers={['Товар', 'Категория', 'Розничная цена', 'Наценка', 'Остаток', 'Действия']} numeric={[2, 3, 4]} rows={data.products.map(p => ({id: p.id, cells: [
        <ProductName name={p.name} category={p.category} product={p} />, p.category_name, money(p.retail), p.markup === null ? 'Общая' : p.markup + '%', p.remaining,
        admin && <Button variant="outline" onClick={() => {setError(''); setProduct(p)}}>Редактировать</Button>,
      ]}))} />
    </>}
    {data && page === 'receipts' && draftRoute && <>
      {!drafting && <p role="alert">Черновик недоступен для редактирования.</p>}
      {!drafting && <a href="/receipts">К накладным</a>}
      {editor && <form onSubmit={saveDraft} className="stack">
        <fieldset disabled={busy} className="stack">
          <div className="stock-fields">
            <label>Номер накладной <input required maxLength={120} value={editor.reference} onChange={e => setDraft({...editor, reference: e.target.value})} /></label>
            <label>Дата поступления <input required type="date" value={editor.received} onChange={e => setDraft({...editor, received: e.target.value})} /></label>
          </div>
          {editor.lines.map((line, i) => {
            const current = findProduct(line.product)
            const cost = cents(line.cost)
            const sum = (cost || 0) * (Number(line.quantity) || 0)
            return <fieldset className="stack receipt-line" key={i}>
              <legend>Строка {i + 1}</legend>
              <div className="stock-fields">
                <div className="field"><label htmlFor={`receipt-product-${i}`}>Товар</label>
                <Select id={`receipt-product-${i}`} name={`product-${i}`} required placeholder="Выберите товар" disabled={busy}
                  value={line.product ? String(line.product) : ''} onValueChange={value => {
                  const product = findProduct(Number(value))
                  const markup = product?.markup ?? data.markup
                  editLine(i, {product: product?.id ?? 0, markup, retail: price(line.cost, markup), remember: false, keep: false, priceEdited: false})
                }} options={data.products.map(p => ({value: String(p.id), label: p.name,
                  disabled: editor.lines.some((l, index) => index !== i && l.product === p.id)}))} /></div>
                <label>Количество <input required type="number" min={1} max={10000} value={line.quantity} onChange={e => editLine(i, {quantity: e.target.value})} /></label>
                <label>Закупочная цена, ₸ <input required inputMode="decimal" value={line.cost} onChange={e => {
                  const cost = e.target.value
                  if (cents(cost) === 0) {
                    editLine(i, {cost, markup: '', remember: false, retail: line.priceEdited ? line.retail : '', priceEdited: line.priceEdited})
                    return
                  }
                  const markup = line.priceEdited ? percent(cost, line.retail) : line.markup || current?.markup || data.markup
                  editLine(i, {cost, markup, retail: line.priceEdited ? line.retail : price(cost, markup)})
                }} /></label>
                <label>Наценка, % <input inputMode="decimal" disabled={!(cost > 0)} value={cost === 0 ? '' : line.markup} onChange={e => editLine(i, {markup: e.target.value, retail: price(line.cost, e.target.value), priceEdited: false})} /></label>
                <label>Новая розничная цена, ₸ <input required={!line.keep} inputMode="decimal" value={line.retail} onChange={e => editLine(i, {retail: e.target.value, markup: percent(line.cost, e.target.value), priceEdited: true})} /></label>
              </div>
              <p>Текущая цена: {current ? money(current.retail) : '—'} · Сумма строки: {money(sum)}</p>
              <label className="check"><input type="checkbox" checked={line.keep} onChange={e => editLine(i, {keep: e.target.checked})} /> Оставить прежнюю цену</label>
              <label className="check"><input type="checkbox" disabled={!(cost > 0)} checked={line.remember} onChange={e => editLine(i, {remember: e.target.checked})} /> Запомнить наценку для этой позиции</label>
              {editor.lines.length > 1 && <div><Button variant="outline" onClick={() => setDraft({...editor, lines: editor.lines.filter((_, index) => index !== i)})}>Удалить строку {i + 1}</Button></div>}
            </fieldset>
          })}
          <p>Итого: {money(editor.lines.reduce((sum, line) => sum + (cents(line.cost) || 0) * (Number(line.quantity) || 0), 0))}</p>
          <div className="actions">
            <Button variant="outline" disabled={editor.lines.length >= Math.min(40, data.products.length)} onClick={() => setDraft({...editor, lines: [...editor.lines, emptyLine(data.markup)]})}>Добавить строку</Button>
            <Button type="submit">Сохранить черновик</Button>
            <Button variant="outline" onClick={() => goToReceipt('receipts', true)}>Отмена</Button>
          </div>
        </fieldset>
      </form>}
    </>}
    {data && page === 'receipts' && !draftRoute && <>
      <Button disabled={!data.products.length} onClick={() => goToReceipt('receipts/new')}>Новая накладная</Button>
      {!data.products.length && <p>Добавьте товар в каталоге, чтобы создать накладную.</p>}
      {opened && <DetailDialog title={`Накладная ${opened.reference}`} busy={busy} closeLabel="Закрыть накладную"
        onDismiss={() => {setOpenedId(undefined); setError('')}} actions={!opened.posted_at && <>
          <Button variant="outline" disabled={busy} onClick={() => goToReceipt(`receipts/${opened.id}`)}>Редактировать черновик</Button>
          <Button disabled={busy} onClick={() => void run(async () => {
            await request(`receipts/${opened.id}/post`, 'POST', {version: opened.version})
            setOpenedId(undefined)
          }, 'Накладная проведена')}>Провести накладную</Button>
        </>}>
        <p>{opened.received} · {opened.posted_at ? 'Проведена' : 'Черновик'}</p>
        <Grid headers={['Товар', 'Количество', 'Закупочная цена', 'Сумма', 'Прежняя цена', 'Цена после проведения']} numeric={[1, 2, 3, 4, 5]} rows={opened.lines.map(line => ({id: line.product_id, cells: [
          findProduct(line.product_id)?.name, line.quantity, money(line.cost), money(line.cost * line.quantity), money(line.previous_retail),
          money(line.keep_price ? line.previous_retail : line.retail),
        ]}))} />
        <p>Итого: {money(opened.total)}</p>
        {error && <p role="alert" className="notice error">{error}</p>}
      </DetailDialog>}
      <Grid headers={['Номер', 'Дата поступления', 'Состояние', 'Итого', 'Действия']} numeric={[3]} rows={data.receipts.map(r => ({id: r.id, cells: [
        r.reference, r.received, r.posted_at ? 'Проведена' : 'Черновик', money(r.total),
        <Button variant="outline" disabled={busy} aria-haspopup="dialog" onClick={() => {setError(''); setOpenedId(r.id)}}>Открыть</Button>,
      ]}))} />
    </>}
    {data && page === 'batches' && <>
      <div className="section-heading">
        <h2>По товарам</h2>
        <div className="actions">
          <RouteLink href={'/batches?' + allBatches} navigate={navigate} aria-haspopup="dialog">Все партии</RouteLink>
          <RouteLink href="/movements" navigate={navigate}>Журнал движений</RouteLink>
        </div>
      </div>
      <StockSummary products={data.products} batches={data.batches} categories={data.categories} filters={filters} navigate={navigate}
        onFilters={next => navigate('batches' + (next.size ? '?' + next : ''), true)} />
      {batchProductId !== null && <BatchListDialog key={batchProductId} product={batchProduct}
        findProduct={findProduct} categories={data.categories} admin={admin}
        title={batchProductId === 'all' ? 'Все партии' : batchProduct ? 'Партии · ' + batchProduct.name : 'Товар не найден'}
        batches={batchProductId === 'all' ? data.batches : data.batches.filter(batch => batch.product_id === batchProduct?.id)}
        request={request} onRefresh={() => refresh(value => value + 1)} loadError={error} onDismiss={closeBatches} navigate={navigate} />}
    </>}
    {data && page === 'movements' && <Grid headers={['Дата', 'Партия', 'Товар', 'Количество', 'По себестоимости', 'Причина', 'Комментарий', 'Фото']} numeric={[3, 4]} rows={data.movements.map(m => ({id: m.id, cells: [
      new Intl.DateTimeFormat('ru', {timeZone: data.timezone, dateStyle: 'short', timeStyle: 'short'}).format(new Date(m.created_at)),
      m.batch_id ?? '—', m.name, m.quantity > 0 ? '+' + m.quantity : m.quantity, money(Math.abs(m.quantity) * m.cost),
      reasons[m.reason], m.comment, m.has_photo && <Button variant="outline" aria-haspopup="dialog" onClick={() => setPhoto(m)}>Открыть фото</Button>,
    ]}))} />}
    {photo && <MovementPhoto key={photo.id} movement={photo} onDismiss={() => setPhoto(undefined)} />}
  </PanelPage>
}

function MovementPhoto({movement, onDismiss}: {movement: Movement; onDismiss: () => void}) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  return <DetailDialog title={`Фото списания · ${movement.name}`} onDismiss={onDismiss}>
    {status === 'error' ? <>
      <p role="alert">Не удалось загрузить фото списания.</p>
      <div><Button variant="outline" onClick={() => setStatus('loading')}>Повторить</Button></div>
    </> : <>
      {status === 'loading' && <p role="status">Загрузка фото…</p>}
      <img className="movement-photo" src={`/api/movements/${movement.id}/photo`} alt={`Фото списания · ${movement.name}`}
        onLoad={() => setStatus('ready')} onError={() => setStatus('error')} />
    </>}
  </DetailDialog>
}

function ProductDialog({product, categories, request, onDismiss, onSaved}: {
  product: Partial<Product>; categories: Category[]; request: Request; onDismiss: () => void; onSaved: () => void
}) {
  const [productPhoto, setProductPhoto] = useState<ProductPhotoChoice>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const showToast = useToast()

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const markup = String(form.get('markup') ?? '').trim().replace(',', '.') || null
    setBusy(true)
    setError('')
    try {
      const photo = productPhoto instanceof File ? {data: await fileData(productPhoto)} : productPhoto
      await request(product.id ? `products/${product.id}` : 'products', product.id ? 'PUT' : 'POST', {
        name: form.get('name'), category: form.get('category'),
        markup: product.id && markup !== product.markup ? markup : undefined, photo,
      })
      onSaved()
      onDismiss()
      showToast('Товар сохранён')
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return <Dialog title={product.id ? 'Редактирование товара' : 'Новый товар'} busy={busy} onDismiss={onDismiss}>
    <form className="stack" onSubmit={save}>
      <fieldset disabled={busy} className="stack">
        <label>Название <input name="name" required maxLength={120} defaultValue={product.name} /></label>
        <div className="field"><label htmlFor="product-category">Категория</label>
          <Select id="product-category" name="category" defaultValue={product.category} options={categories.map(c => ({value: c.id, label: c.name}))} required disabled={busy} />
        </div>
        {product.id && <div className="field">
          <label htmlFor="product-markup">Наценка по умолчанию, %</label>
          <input id="product-markup" name="markup" inputMode="decimal" defaultValue={product.markup ?? ''}
            aria-describedby="product-markup-help" />
          <small id="product-markup-help">Оставьте поле пустым, чтобы применять общую наценку магазина.</small>
        </div>}
        <ProductPhotoField request={request} product={product} choice={productPhoto} onChange={setProductPhoto} />
        {error && <p role="alert" className="notice error">{error}</p>}
        <div className="actions"><Button type="submit">Сохранить товар</Button><Button variant="outline" onClick={onDismiss}>Отмена</Button></div>
      </fieldset>
    </form>
  </Dialog>
}

function BatchListDialog({title, product, findProduct, categories, admin, batches, request, onRefresh, loadError, onDismiss, navigate}: {
  product?: Product; findProduct: (id: number) => Product | undefined; categories: Category[]; admin: boolean
  title: string; batches: Batch[]; request: Request; onRefresh: () => void; loadError: string; onDismiss: () => void
  navigate: (route: string) => void
}) {
  const [editing, setEditing] = useState<Product>()
  const [writeoff, setWriteoff] = useState<{batch: Batch; key: string}>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const showToast = useToast()

  function dismissWriteoff() { setWriteoff(undefined); setError('') }

  async function saveWriteoff(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!writeoff) return
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      const file = form.get('photo') as File
      if (file.size > 4 * 1024 * 1024) throw new Error('Размер фото должен быть до 4 МБ')
      const photo = file.size ? await fileData(file) : null
      await request('writeoffs', 'POST', {
        batch_id: writeoff.batch.id, quantity: Number(form.get('quantity')), reason: form.get('reason'),
        comment: form.get('comment'), photo, request_id: writeoff.key,
      })
      setWriteoff(undefined)
      showToast('Списание проведено')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
      onRefresh()
    }
  }

  return <Dialog title={title} className="stock-batches-dialog" onDismiss={onDismiss}>
    {loadError && <p role="alert" className="notice error">{loadError} <Button variant="outline" onClick={onRefresh}>Повторить</Button></p>}
    {batches.length ? <Grid headers={['Партия', ...(product ? [] : ['Товар']), 'Накладная', 'Дата поступления', 'Закупочная цена', 'Розничная цена', 'Остаток', 'Действия']}
      numeric={product ? [3, 4, 5] : [4, 5, 6]} rows={batches.map(batch => ({id: batch.id, cells: [
        batch.id, ...(product ? [] : [admin
          ? <button className="batch-product-link" aria-haspopup="dialog" onClick={() => setEditing(findProduct(batch.product_id))}>{batch.name}</button>
          : batch.name]),
        batch.reference, batch.received, money(batch.cost), money(batch.retail), batch.remaining,
        <Button variant="outline" disabled={!batch.remaining} onClick={() => {setError(''); setWriteoff({batch, key: crypto.randomUUID()})}}>Списать</Button>,
      ]}))} /> : <p>Записей пока нет</p>}
    <footer className="actions batch-footer">
      <RouteLink href="/movements" navigate={navigate}>Журнал движений</RouteLink>
      {admin && product && <Button variant="outline" aria-haspopup="dialog" onClick={() => setEditing(product)}>Редактировать товар</Button>}
      <Button variant="outline" onClick={onDismiss}>Закрыть</Button>
    </footer>
    {editing && <ProductDialog product={editing} categories={categories} request={request}
      onDismiss={() => setEditing(undefined)} onSaved={onRefresh} />}
    <DialogToastViewport />
    {writeoff && <Dialog title={`Списание из партии №${writeoff.batch.id} · ${writeoff.batch.name}`} busy={busy}
      onDismiss={dismissWriteoff}>
      <form className="stack" onSubmit={saveWriteoff}>
        <fieldset className="stack" disabled={busy}>
          <label>Количество <input name="quantity" required type="number" min={1} max={writeoff.batch.remaining} /></label>
          <div className="field"><label htmlFor="writeoff-reason">Причина</label>
            <Select id="writeoff-reason" name="reason" required placeholder="Выберите причину" options={writeoffReasons} disabled={busy} />
          </div>
          <label>Комментарий <textarea name="comment" maxLength={1000} /></label>
          <label>Фото <input name="photo" type="file" accept="image/jpeg,image/png" /></label>
          {error && <p role="alert" className="notice error">{error}</p>}
          <div className="actions"><Button type="submit">Подтвердить списание</Button><Button variant="outline" onClick={dismissWriteoff}>Отмена</Button></div>
        </fieldset>
      </form>
    </Dialog>}
  </Dialog>
}
