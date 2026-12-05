import {PanelPage} from './components/section-page'
import {ClientAccess} from './client-access'
import {useContext, useEffect, useState} from 'react'
import {Button} from './components/ui/button'
import {Dialog} from './components/ui/dialog'
import {DetailDialog} from './components/ui/detail-dialog'
import {RouteLink} from './components/route-link'
import {Grid} from './components/ui/grid'
import {useToast} from './components/ui/toast'
import {money} from './lib/money'
import type {Request} from './stock'
import type {Navigate} from './commerce'

type Settings = {earn_percent: number; spend_percent: number; expiry_days: number | null}
type Entry = {id: number; client_id: number | null; client?: string | null; phone?: string | null; sale_id: number | null; author?: string; reason?: string | null; kind: string; amount: number; expires_at: string | null; created_at: string}
export type ClientSummary = {id: number; name: string; phone: string; balance: number}
export type Client = ClientSummary & {contact_version: number; journal: Entry[]; lots: {id: number; remaining: number; expires_at: string | null}[];
  sales: {id: number; created_at: string; total: number; cash: number; current: number; bonus_remaining: number}[]}

export type LoyaltySettings = Settings

const kinds: Record<string, string> = {earn: 'Начисление', spend: 'Списание', expire: 'Сгорание',
  restore: 'Восстановление при возврате', reverse: 'Отмена начисления', adjust_earn: 'Корректировка начисления',
  manual_credit: 'Ручное начисление', manual_debit: 'Ручное списание',
  opening_balance: 'Начальный остаток из Posiflora', disable_expiry: 'Сгорание отключено'}
const reasons: Record<string, string> = {inventory_shortage: 'Недостача при инвентаризации', wilt: 'Увядание', damage: 'Повреждение', spoilage: 'Порча',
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

function Journal({entries, timezone, navigate, global = false}: {entries: Entry[]; timezone: string; navigate: Navigate; global?: boolean}) {
  const showReason = entries.some(entry => entry.reason)
  return <Grid headers={['Дата', 'Операция', ...(showReason ? ['Причина'] : []), 'Бонусы', 'Срок в момент операции', 'Продажа', ...(global ? ['Клиент', 'Телефон', 'Автор'] : [])]}
    rows={entries.map(entry => ({id: entry.id, cells: [date(entry.created_at, timezone), kinds[entry.kind], ...(showReason ? [<span className="journal-reason">{entry.reason ?? '—'}</span>] : []), entry.amount,
      entry.expires_at ? date(entry.expires_at, timezone) : '—', entry.sale_id ? <RouteLink navigate={navigate} href={`/sales/${entry.sale_id}`}>№{entry.sale_id}</RouteLink> : '—',
      ...(global ? [entry.client_id ? <RouteLink navigate={navigate} aria-haspopup="dialog" href={`/clients/${entry.client_id}`}>{entry.client}</RouteLink> : '—',
        entry.phone ? displayPhone(entry.phone) : '—', entry.author ?? '—'] : [])]}))} />
}

type ClientAction = 'contacts' | 'credit' | 'debit'
const actionLabels = {contacts: 'Изменить контакты', credit: 'Начислить бонусы', debit: 'Списать бонусы'} as const
const bonusForms = new Intl.PluralRules('ru')
const maxManualPoints = 10_000_000_000_000

function ClientBalance({balance}: {balance: number}) {
  const count = bonusForms.select(balance)
  return <p className="client-balance">Баланс <strong>{balance.toLocaleString('ru-RU')}</strong> {count === 'one' ? 'бонус' : count === 'few' ? 'бонуса' : 'бонусов'}</p>
}

function ClientActionDialog({action, client, request, onDismiss, onSaved}: {
  action: ClientAction; client: Client; request: Request; onDismiss: () => void; onSaved: (client: Client) => void
}) {
  const [name, setName] = useState(client.name)
  const [phone, setPhone] = useState(displayPhone(client.phone))
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [requestId] = useState(() => crypto.randomUUID())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const toast = useToast()
  const contacts = action === 'contacts'
  const points = Number(amount)
  const validPhone = /^[0-9]{10,15}$/.test(phone.trim().replace(/[+ ()-]/g, ''))
  const eligible = contacts ? name.trim() && validPhone : Number.isSafeInteger(points) && points > 0 && points <= maxManualPoints && reason.trim()
  return <Dialog title={actionLabels[action]} busy={busy} onDismiss={onDismiss}>
    <form className="stack client-action-form" onSubmit={async event => {
      event.preventDefault()
      if (busy || !eligible) return
      setBusy(true); setError('')
      try {
        const path = `clients/${client.id}`
        const saved = contacts
          ? await request<Client>(path, 'PUT', {name: name.trim(), phone, contact_version: client.contact_version})
          : await request<Client>(path + '/bonuses', 'POST', {request_id: requestId, amount: action === 'credit' ? points : -points, reason: reason.trim()})
        onSaved(saved)
        toast(contacts ? 'Контакты сохранены' : action === 'credit' ? 'Бонусы начислены' : 'Бонусы списаны')
      } catch (e) {setError((e as Error).message)}
      finally {setBusy(false)}
    }}>
      {contacts ? <>
        <label>Имя<input required maxLength={120} value={name} disabled={busy} onChange={e => setName(e.target.value)} /></label>
        <label>Телефон<input type="tel" required value={phone} disabled={busy} onChange={e => setPhone(e.target.value)} /></label>
        {!validPhone && <p className="error">Укажите телефон от 10 до 15 цифр</p>}
      </> : <>
        <p>{client.name} · Баланс {client.balance.toLocaleString('ru-RU')}</p>
        <label>Количество бонусов<input type="number" inputMode="numeric" min={1} step={1} required max={action === 'debit' ? Math.min(maxManualPoints, Math.max(0, client.balance)) : maxManualPoints}
          disabled={busy} value={amount} onChange={e => setAmount(e.target.value)} /></label>
        <label>Причина<textarea rows={3} maxLength={1000} required disabled={busy} value={reason} onChange={e => setReason(e.target.value)} /></label>
      </>}
      <ErrorText message={error} />
      <div className="actions"><Button type="submit" disabled={!eligible || busy}>{contacts ? 'Сохранить' : action === 'credit' ? 'Начислить' : 'Списать'}</Button>
        <Button variant="outline" disabled={busy} onClick={onDismiss}>Отмена</Button></div>
    </form>
  </Dialog>
}

function ClientCard({client, timezone, navigate, request, update}: {
  client: Client; timezone: string; navigate: Navigate; request: Request; update: (client: Client) => void
}) {
  const access = useContext(ClientAccess)
  const [action, setAction] = useState<ClientAction>()
  return <>
    <p>{displayPhone(client.phone)}</p>
    <ClientBalance balance={client.balance} />
    {access.admin && <div className="actions">
      {(['contacts', 'credit', 'debit'] as const).map(item => <Button key={item} variant="outline" aria-haspopup="dialog"
        disabled={item === 'debit' && client.balance <= 0} onClick={() => setAction(item)}>{actionLabels[item]}</Button>)}
    </div>}
    {action && access.admin && <ClientActionDialog action={action} client={client} request={request} onDismiss={() => setAction(undefined)}
      onSaved={saved => {update(saved); setAction(undefined); access.changed()}} />}
    {client.lots.length > 0 && <details><summary>Сроки действующих бонусов</summary>
      <Grid headers={['Остаток', 'Действуют до']} rows={client.lots.map(lot => ({id: lot.id, cells: [
        lot.remaining, lot.expires_at ? date(lot.expires_at, timezone) : 'Бессрочно',
      ]}))} />
    </details>}
    <h2>История покупок</h2>
    <p><RouteLink navigate={navigate} href={`/sales/client/${client.id}`}>Все продажи клиента</RouteLink></p>
    <Grid headers={['Продажа', 'Дата', 'Итого', 'Оплачено деньгами', 'Текущая сумма', 'Текущие бонусы']}
      rows={client.sales.map(sale => ({id: sale.id, cells: [<RouteLink navigate={navigate} href={`/sales/${sale.id}`}>№{sale.id}</RouteLink>,
        date(sale.created_at, timezone), money(sale.total), money(sale.cash), money(sale.current), sale.bonus_remaining]}))} />
    <h2>Журнал бонусов</h2>
    <Journal navigate={navigate} entries={client.journal} timezone={timezone} />
  </>
}

export function ClientPicker({request, timezone, navigate, onPick, onClose, openCard = false}: {
  request: Request; timezone: string; navigate: Navigate; onPick: (client: Client) => void; onClose: () => void; openCard?: boolean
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
      {openCard ? <><p>{displayPhone(found.phone)}</p><ClientBalance balance={found.balance} /></> : <ClientCard request={request} update={setFound} navigate={navigate} client={found} timezone={timezone} />}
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

export function ClientDialog({id, request, navigate, onDismiss}: {
  id: string; request: Request; navigate: Navigate; onDismiss: () => void
}) {
  const [data, setData] = useState<{client: Client; timezone: string}>()
  const [error, setError] = useState('')
  const [revision, retry] = useState(0)
  useEffect(() => {
    let alive = true
    Promise.all([request<Client>(`clients/${encodeURIComponent(id)}`), request<{timezone: string}>('stock/timezone')])
      .then(([client, {timezone}]) => {if (alive) setData({client, timezone})})
      .catch(error => {if (alive) setError(error.message)})
    return () => {alive = false}
  }, [id, request, revision])
  return <DetailDialog title={data?.client.name ?? 'Карточка клиента'} onDismiss={onDismiss}>
    {data ? <ClientCard {...data} request={request} update={client => setData({...data, client})} navigate={navigate} /> : error ? <>
      <ErrorText message={error} />
      <div><Button variant="outline" onClick={() => {setError(''); retry(value => value + 1)}}>Повторить</Button></div>
    </> : <p role="status">Загрузка…</p>}
  </DetailDialog>
}

export function Clients({request, navigate}: {request: Request; navigate: Navigate}) {
  const {revision: clientRevision} = useContext(ClientAccess)
  const [picker, setPicker] = useState(false)
  const [clients, setClients] = useState<ClientSummary[]>()
  const [error, setError] = useState('')
  const [revision, refresh] = useState(0)
  useEffect(() => {
    let alive = true
    request<ClientSummary[]>('clients').then(items => {if (alive) {setClients(items); setError('')}})
      .catch(error => {if (alive) setError(error.message)})
    return () => {alive = false}
  }, [request, revision, clientRevision])
  return <PanelPage title="Клиенты" panelClassName="stock">
      <Button onClick={() => setPicker(true)}>Найти клиента</Button>
    {error ? <ErrorText message={error} /> : clients ? <Grid headers={['Клиент', 'Телефон', 'Баланс бонусов']} rows={clients.map(client => ({
      id: client.id, cells: [<RouteLink navigate={navigate} aria-haspopup="dialog" href={`/clients/${client.id}`}>{client.name}</RouteLink>, displayPhone(client.phone), client.balance],
    }))} /> : <p role="status">Загрузка…</p>}
    {picker && <ClientPicker request={request} timezone="UTC" navigate={navigate} openCard onClose={() => setPicker(false)}
      onPick={client => {setPicker(false); refresh(value => value + 1); navigate(`clients/${client.id}`)}} />}
  </PanelPage>
}

export function Loyalty({request, navigate}: {request: Request; navigate: Navigate}) {
  const {revision: clientRevision} = useContext(ClientAccess)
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
  }, [request, clientRevision])
  const disables = settings?.expiry_days != null && draft?.expiry_days == null
  return <PanelPage title="Бонусная программа" panelClassName="stock">
    <Button disabled={!settings} onClick={() => {setDraft(settings); setError(''); setConfirm(false)}}>Изменить настройки</Button>
    <p>1 бонус равен 1 ₸.</p>
    {settings ? <>
      <dl className="totals"><dt>Начисление</dt><dd>{settings.earn_percent}%</dd><dt>Лимит оплаты</dt><dd>{settings.spend_percent}%</dd>
        <dt>Сгорание бонусов</dt><dd>{settings.expiry_days === null ? 'Отключено' : `${settings.expiry_days} дн.`}</dd></dl>
      <h2>Журнал бонусов</h2><Journal navigate={navigate} entries={entries} timezone={timezone} global />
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
  </PanelPage>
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
  return <PanelPage title="Отчёты" panelClassName="stock">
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
  </PanelPage>
}
