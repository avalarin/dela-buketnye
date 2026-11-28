import {useEffect, useState} from 'react'
import {Button} from './components/ui/button'
import {Dialog} from './components/ui/dialog'
import {Grid} from './components/ui/grid'
import {useToast} from './components/ui/toast'
import {money} from './lib/money'
import type {Request} from './stock'
import type {Navigate} from './commerce'

type Settings = {earn_percent: number; spend_percent: number; expiry_days: number | null}
type Entry = {id: number; client_id: number | null; client?: string | null; phone?: string | null; sale_id: number | null; author?: string; kind: string; amount: number; expires_at: string | null; created_at: string}
export type ClientSummary = {id: number; name: string; phone: string; balance: number}
export type Client = ClientSummary & {journal: Entry[]; lots: {id: number; remaining: number; expires_at: string | null}[];
  sales: {id: number; created_at: string; total: number; cash: number; current: number; bonus_remaining: number}[]}

export type LoyaltySettings = Settings

const kinds: Record<string, string> = {earn: 'Начисление', spend: 'Списание', expire: 'Сгорание',
  restore: 'Восстановление при возврате', reverse: 'Отмена начисления', adjust_earn: 'Корректировка начисления',
  disable_expiry: 'Сгорание отключено'}
const reasons: Record<string, string> = {wilt: 'Увядание', damage: 'Повреждение', spoilage: 'Порча',
  shortage: 'Недостача', other: 'Другая причина', bouquet_loss: 'Списание букета или компонентов'}
const date = (value: string, timeZone: string) => new Date(value).toLocaleString('ru', {timeZone})

function formatPhone(digits: string) {
  if (!digits) return '+7'
  const area = digits.slice(0, 3)
  if (digits.length < 3) return `+7 (${area}`
  const number = [digits.slice(3, 6), digits.slice(6, 8), digits.slice(8, 10)].filter(Boolean).join('-')
  return `+7 (${area})${number ? ' ' + number : ''}`
}

export function displayPhone(phone: string) {
  return /^7[0-9]{10}$/.test(phone) ? formatPhone(phone.slice(1)) : '+' + phone
}

function editPhone(input: HTMLInputElement, previous: string, inputType: string) {
  const raw = input.value
  const caret = input.selectionStart ?? raw.length
  const digitsOnly = (text: string) => text.replace(/[^0-9]/g, '')
  // Preserve the country prefix when only part of it was deleted.
  if (inputType.startsWith('delete') && caret < 2 && raw.endsWith(previous.slice(2))) {
    return {digits: digitsOnly(previous.slice(2)), caret: 2}
  }
  const explicitPrefix = raw.indexOf('+7')
  const allDigits = digitsOnly(raw.replace('+7', ''))
  const plainPrefix = explicitPrefix < 0 && /^[78]/.test(allDigits) && allDigits.length === 11
  let digits = allDigits.slice(Number(plainPrefix), plainPrefix ? 11 : 10)
  const prefixBeforeCaret = plainPrefix || (explicitPrefix >= 0 && caret > explicitPrefix + 1)
  let index = Math.max(0, digitsOnly(raw.slice(0, caret)).length - Number(prefixBeforeCaret))
  if (inputType.startsWith('delete') && digits === digitsOnly(previous.slice(2)) && raw.length < previous.length) {
    const backward = inputType === 'deleteContentBackward'
    const deleted = backward ? --index : index
    if (deleted >= 0) digits = digits.slice(0, deleted) + digits.slice(deleted + 1)
  }
  const formatted = formatPhone(digits)
  const positions = [...formatted.matchAll(/[0-9]/g)]
  const next = positions[index + 1]?.index ?? formatted.length
  return {digits, caret: digits ? next : 2}
}

function ErrorText({message}: {message: string}) {
  return message && <p className="error" role="alert">{message}</p>
}

function Journal({entries, timezone, global = false}: {entries: Entry[]; timezone: string; global?: boolean}) {
  return <Grid headers={['Дата', 'Операция', 'Бонусы', 'Срок в момент операции', 'Продажа', ...(global ? ['Клиент', 'Телефон', 'Автор'] : [])]}
    rows={entries.map(entry => ({id: entry.id, cells: [date(entry.created_at, timezone), kinds[entry.kind], entry.amount,
      entry.expires_at ? date(entry.expires_at, timezone) : '—', entry.sale_id ? <a href={`/sales/${entry.sale_id}`}>№{entry.sale_id}</a> : '—',
      ...(global ? [entry.client_id ? <a href={`/clients/${entry.client_id}`}>{entry.client}</a> : '—',
        entry.phone ? displayPhone(entry.phone) : '—', entry.author ?? '—'] : [])]}))} />
}

function ClientCard({client, timezone}: {client: Client; timezone: string}) {
  return <>
    <p>{displayPhone(client.phone)} · Баланс {client.balance} бонусов</p>
    {client.lots.length > 0 && <details><summary>Сроки действующих бонусов</summary>
      <Grid headers={['Остаток', 'Действуют до']} rows={client.lots.map(lot => ({id: lot.id, cells: [
        lot.remaining, lot.expires_at ? date(lot.expires_at, timezone) : 'Бессрочно',
      ]}))} />
    </details>}
    <h2>История покупок</h2>
    <p><a href={`/sales/client/${client.id}`}>Все продажи клиента</a></p>
    <Grid headers={['Продажа', 'Дата', 'Итого', 'Оплачено деньгами', 'Текущая сумма', 'Текущие бонусы']}
      rows={client.sales.map(sale => ({id: sale.id, cells: [<a href={`/sales/${sale.id}`}>№{sale.id}</a>,
        date(sale.created_at, timezone), money(sale.total), money(sale.cash), money(sale.current), sale.bonus_remaining]}))} />
    <h2>Журнал бонусов</h2>
    <Journal entries={client.journal} timezone={timezone} />
  </>
}

export function ClientPicker({request, timezone, onPick, onClose, openCard = false}: {
  request: Request; timezone: string; onPick: (client: Client) => void; onClose: () => void; openCard?: boolean
}) {
  const [digits, setDigits] = useState('')
  const [fullPhone, setFullPhone] = useState(false)
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<ClientSummary[]>()
  const phone = formatPhone(digits)
  const [name, setName] = useState('')
  const [missing, setMissing] = useState(false)
  const [found, setFound] = useState<Client>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  return <Dialog title={found?.name ?? 'Клиент'} onDismiss={onClose} busy={busy}>
    {found ? <>
      {openCard ? <p>{displayPhone(found.phone)} · Баланс {found.balance} бонусов</p> : <ClientCard client={found} timezone={timezone} />}
      <div className="actions"><Button onClick={() => onPick(found)}>{openCard ? 'Открыть карточку' : 'Выбрать клиента'}</Button>
        <Button variant="outline" onClick={() => setFound(undefined)}>Вернуться к поиску</Button>
        <Button variant="outline" onClick={onClose}>Отмена</Button></div>
    </> : !fullPhone ? <form className="stack" onSubmit={async event => {
      event.preventDefault()
      if (!query.trim() || busy) return
      setBusy(true)
      setError('')
      setMatches(undefined)
      try {
        setMatches(await request<ClientSummary[]>(`clients?q=${encodeURIComponent(query.trim())}`))
      } catch (error) {setError((error as Error).message)}
      finally {setBusy(false)}
    }}>
      <label>Имя или часть номера телефона<input type="search" required maxLength={120}
        disabled={busy} value={query} onChange={event => {setQuery(event.target.value); setMatches(undefined); setError('')}} /></label>
      {matches && (matches.length ? <ul className="cart-results">{matches.map(match => <li key={match.id}>
        <Button variant="outline" disabled={busy} onClick={async () => {
          setBusy(true)
          setError('')
          try {setFound(await request<Client>(`clients/${match.id}`))}
          catch (error) {setError((error as Error).message)}
          finally {setBusy(false)}
        }}>{match.name} · {displayPhone(match.phone)}</Button>
      </li>)}</ul> : <p role="status">Клиенты не найдены</p>)}
      {busy && <p role="status">Загрузка…</p>}
      <ErrorText message={error} />
      <div className="actions"><Button type="submit" disabled={busy || !query.trim()}>Найти</Button>
        <Button variant="outline" disabled={busy} onClick={() => {setFullPhone(true); setError('')}}>Ввести полный телефон</Button>
        <Button variant="outline" disabled={busy} onClick={onClose}>Отмена</Button></div>
    </form> : <form className="stack" onSubmit={async event => {
      event.preventDefault()
      if (digits.length !== 10) {setError('Введите 10 цифр после +7'); return}
      setBusy(true)
      setError('')
      try {
        const result = missing
          ? await request<{id: number}>('clients', 'POST', {phone, name})
          : await request<{id: number} | null>(`clients?phone=${encodeURIComponent(phone)}`)
        if (result) {
          if (missing) toast('Карточка клиента создана')
          const client = await request<Client>(`clients/${result.id}`)
          if (missing) onPick(client)
          else setFound(client)
        } else setMissing(true)
      } catch (error) {setError((error as Error).message)}
      finally {setBusy(false)}
    }}>
      <label>Телефон<input type="tel" inputMode="numeric" autoComplete="tel" required disabled={busy} pattern={String.raw`\+7 \(\d{3}\) \d{3}-\d{2}-\d{2}`}
        title="Введите 10 цифр после +7" value={phone}
        onFocus={event => {if (!digits) event.currentTarget.setSelectionRange(2, 2)}} onChange={event => {
          const input = event.currentTarget
          const edit = editPhone(input, phone, (event.nativeEvent as InputEvent).inputType ?? '')
          input.value = formatPhone(edit.digits)
          input.setSelectionRange(edit.caret, edit.caret)
          if (edit.digits !== digits) {
            setDigits(edit.digits); setMissing(false); setError('')
          }
        }} /></label>
      {missing && <><p>Клиент с таким телефоном отсутствует</p>
        <label>Имя<input required maxLength={120} value={name} onChange={event => setName(event.target.value)} /></label></>}
      <ErrorText message={error} />
      <div className="actions"><Button type="submit" disabled={busy}>{missing ? 'Создать карточку' : 'Найти'}</Button>
        {missing && <Button variant="outline" disabled={busy} onClick={() => {setMissing(false); setError('')}}>Повторить поиск</Button>}
        <Button variant="outline" disabled={busy} onClick={() => {setFullPhone(false); setMatches(undefined); setError('')}}>Поиск по имени или цифрам</Button>
        <Button variant="outline" onClick={onClose} disabled={busy}>Отмена</Button></div>
    </form>}
  </Dialog>
}

export function Clients({id, request, navigate}: {id: string; request: Request; navigate: Navigate}) {
  const [picker, setPicker] = useState(false)
  const [data, setData] = useState<{client: Client; timezone: string}>()
  const [clients, setClients] = useState<ClientSummary[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    const load = id
      ? Promise.all([request<Client>(`clients/${id}`), request<{timezone: string}>('stock/timezone')])
        .then(([client, {timezone}]) => {if (alive) setData({client, timezone})})
      : request<ClientSummary[]>('clients').then(clients => {if (alive) setClients(clients)})
    void load.catch(error => {if (alive) setError(error.message)})
    return () => {alive = false}
  }, [id, request])
  return <section className="panel stock">
    <div className="section-heading"><h1>{data?.client.name ?? 'Клиенты'}</h1>
      {id ? <Button variant="outline" onClick={() => navigate('clients')}>К списку</Button>
        : <Button onClick={() => setPicker(true)}>Найти клиента</Button>}</div>
    {error ? <ErrorText message={error} /> : id ? (data ? <ClientCard {...data} /> : <p role="status">Загрузка…</p>)
      : clients ? <Grid headers={['Клиент', 'Телефон', 'Баланс бонусов']} rows={clients.map(client => ({
        id: client.id, cells: [<a href={`/clients/${client.id}`}>{client.name}</a>, displayPhone(client.phone), client.balance],
      }))} /> : <p role="status">Загрузка…</p>}
    {picker && <ClientPicker request={request} timezone="UTC" openCard onClose={() => setPicker(false)}
      onPick={client => {setPicker(false); navigate(`clients/${client.id}`)}} />}
  </section>
}

export function Loyalty({request}: {request: Request}) {
  const [settings, setSettings] = useState<Settings>()
  const [entries, setEntries] = useState<Entry[]>([])
  const [timezone, setTimezone] = useState('UTC')
  const [draft, setDraft] = useState<Settings>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)
  const toast = useToast()
  useEffect(() => {
    let alive = true
    void Promise.all([request<Settings>('loyalty'), request<Entry[]>('loyalty/journal'), request<{timezone: string}>('stock/timezone')])
      .then(([settings, entries, {timezone}]) => {if (alive) {setSettings(settings); setEntries(entries); setTimezone(timezone)}})
      .catch(error => {if (alive) setError(error.message)})
    return () => {alive = false}
  }, [request])
  const disables = settings?.expiry_days != null && draft?.expiry_days == null
  return <section className="panel stock"><div className="section-heading"><h1>Бонусная программа</h1>
    <Button disabled={!settings} onClick={() => {setDraft(settings); setError(''); setConfirm(false)}}>Изменить настройки</Button></div>
    <p>1 бонус равен 1 ₸.</p>
    {settings ? <>
      <dl className="totals"><dt>Начисление</dt><dd>{settings.earn_percent}%</dd><dt>Лимит оплаты</dt><dd>{settings.spend_percent}%</dd>
        <dt>Сгорание бонусов</dt><dd>{settings.expiry_days === null ? 'Отключено' : `${settings.expiry_days} дн.`}</dd></dl>
      <h2>Журнал бонусов</h2><Journal entries={entries} timezone={timezone} global />
    </> : !error && <p role="status">Загрузка…</p>}
    {!draft && <ErrorText message={error} />}
    {draft && <Dialog title="Настройки бонусов" busy={busy} onDismiss={() => {setDraft(undefined); setError('')}}>
      <form className="stack" onSubmit={async event => {
        event.preventDefault()
        if (disables && !confirm) return
        setBusy(true)
        setError('')
        try {
          const saved = await request<Settings>('loyalty', 'PUT', {...draft, confirm_disable: confirm})
          setSettings(saved)
          setDraft(undefined)
          toast('Настройки бонусов сохранены')
          setEntries(await request<Entry[]>('loyalty/journal'))
        } catch (error) {setError((error as Error).message)}
        finally {setBusy(false)}
      }}>
        <label>Начисление, %<input type="number" required min={0} max={100} value={Number.isNaN(draft.earn_percent) ? '' : draft.earn_percent}
          onChange={e => setDraft({...draft, earn_percent: e.target.valueAsNumber})} /></label>
        <label>Лимит оплаты бонусами, %<input type="number" required min={0} max={100} value={Number.isNaN(draft.spend_percent) ? '' : draft.spend_percent}
          onChange={e => setDraft({...draft, spend_percent: e.target.valueAsNumber})} /></label>
        <label className="checkbox"><input type="checkbox" checked={draft.expiry_days !== null}
          onChange={e => {setDraft({...draft, expiry_days: e.target.checked ? settings?.expiry_days ?? 30 : null}); setConfirm(false)}} />Сгорание бонусов</label>
        {draft.expiry_days !== null && <label>Срок сгорания, дней<input type="number" required min={1} max={36500}
          value={Number.isNaN(draft.expiry_days) ? '' : draft.expiry_days} onChange={e => setDraft({...draft, expiry_days: e.target.valueAsNumber})} /></label>}
        {disables && <label className="checkbox"><input type="checkbox" checked={confirm} onChange={e => setConfirm(e.target.checked)} />
          Подтверждаю, что действующие и будущие бонусы станут бессрочными. Сгоревшие бонусы останутся недоступными.</label>}
        <ErrorText message={error} />
        <div className="actions"><Button type="submit" disabled={busy || (disables && !confirm)}>Сохранить</Button>
          <Button variant="outline" disabled={busy} onClick={() => {setDraft(undefined); setError('')}}>Отмена</Button></div>
      </form>
    </Dialog>}
  </section>
}

type Report = {from: string; to: string; timezone: string; revenue: number; profit: number; checks: number; average: number | null;
  products: {id: number; name: string; remaining: number}[];
  batches: {id: number; name: string; remaining: number; cost: number; reference: string; received: string}[];
  bouquets: {id: number; name: string; cost: number}[];
  writeoffs: {name: string; reason: string; quantity: number; cost: number}[]}

export function Reports({request}: {request: Request}) {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [data, setData] = useState<Report>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return <section className="panel stock"><h1>Отчёты</h1>
    <form className="actions" onSubmit={async event => {
      event.preventDefault()
      setError('')
      setBusy(true)
      try {setData(await request<Report>(`reports?from=${from}&to=${to}`))}
      catch (error) {setError((error as Error).message)}
      finally {setBusy(false)}
    }}>
      <label>Начало периода<input type="date" required value={from} onChange={e => setFrom(e.target.value)} /></label>
      <label>Конец периода<input type="date" required min={from} value={to} onChange={e => setTo(e.target.value)} /></label>
      <Button type="submit" disabled={busy}>Сформировать отчёт</Button>
    </form>
    <ErrorText message={error} />
    {busy && <p role="status">Загрузка…</p>}
    {data && <>
      <h2>Продажи за {data.from} — {data.to}</h2>
      <p>Период включает обе даты по часовому поясу {data.timezone}.</p>
      <dl className="totals"><dt>Выручка</dt><dd>{money(data.revenue)}</dd><dt>Валовая прибыль</dt><dd>{money(data.profit)}</dd>
        <dt>Чеки</dt><dd>{data.checks}</dd><dt>Средний чек</dt><dd>{data.average === null ? '—' : money(data.average)}</dd></dl>
      <ul><li>Выручка — денежная оплата за вычетом денежных возвратов с учётом корректировок. Бонусная оплата исключена.</li>
        <li>Валовая прибыль — выручка за вычетом себестоимости проданного с восстановлением себестоимости возвращённых позиций. Списания показаны отдельно.</li>
        <li>Средний чек — выручка, делённая на число продаж, проведённых за период. Возвраты и корректировки учитываются по дате операции.</li></ul>
      <h2>Текущие остатки по товарам</h2><Grid headers={['Товар', 'Количество']} numeric={[1]} rows={data.products.map(p => ({id: p.id, cells: [p.name, p.remaining]}))} />
      <h2>Текущие остатки по партиям</h2><Grid headers={['Партия', 'Товар', 'Накладная', 'Дата прихода', 'Количество', 'Себестоимость за ед.']} numeric={[4, 5]}
        rows={data.batches.map(b => ({id: b.id, cells: [b.id, b.name, b.reference, b.received, b.remaining, money(b.cost)]}))} />
      <h2>Текущие остатки на витрине</h2><Grid headers={['№', 'Букет', 'Себестоимость']} numeric={[2]}
        rows={data.bouquets.map(b => ({id: b.id, cells: [b.id, b.name, money(b.cost)]}))} />
      <h2>Списания за выбранный период</h2><Grid headers={['Позиция', 'Причина', 'Количество', 'Себестоимость']} numeric={[2, 3]}
        rows={data.writeoffs.map((w, i) => ({id: i, cells: [w.name, reasons[w.reason], w.quantity, money(w.cost)]}))} />
    </>}
  </section>
}
