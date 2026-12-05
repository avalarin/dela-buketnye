import {SectionPage} from './components/section-page'
import {useEffect, useState} from 'react'
import type {ReactNode} from 'react'
import {RouteLink} from './components/route-link'
import {Button} from './components/ui/button'
import {Select} from './components/ui/select'
import {money} from './lib/money'
import type {Category} from './categories'
import type {Batch, Product, Request} from './stock'
import {BouquetComponents} from './commerce'
import type {Bouquet, BouquetPreview, Navigate, Recipe} from './commerce'
import {isLowStock, StockSummary} from './stock-summary'
import {ItemName} from './thumbnail'

type LoadState<T> = {key: string; value: T} | {key: string; error: string}

function useDashboardData<T>(key: string, request: Request, load: (request: Request, key: string) => Promise<T>) {
  const [state, setState] = useState<LoadState<T>>()
  const [revision, retry] = useState(0)
  useEffect(() => {
    if (!key) return
    let active = true
    load(request, key).then(value => {
      if (active) setState({key, value})
    }).catch(error => {
      if (active) setState({key, error: (error as Error).message})
    })
    return () => {active = false}
  }, [key, request, revision, load])
  return {
    state: state?.key === key ? state : undefined,
    retry: () => {setState(undefined); retry(value => value + 1)},
  }
}

function Result<T>({result, children}: {
  result: {state?: LoadState<T>; retry: () => void}; children: (value: T) => ReactNode
}) {
  if (!result.state) return <p role="status">Загрузка…</p>
  if ('error' in result.state) return <div className="actions">
    <p className="error" role="alert">{result.state.error}</p>
    <Button variant="outline" onClick={result.retry}>Повторить</Button>
  </div>
  return children(result.state.value)
}

const loadStock = async (request: Request) => {
  const [products, batches, categories] = await Promise.all([
    request<Product[]>('products'), request<Batch[]>('batches'), request<Category[]>('categories'),
  ])
  return {products, batches, categories}
}
const loadBouquets = (request: Request) => request<Bouquet[]>('bouquets')
const loadRecipes = async (request: Request) => {
  const [recipes, products] = await Promise.all([request<Recipe[]>('recipes'), request<Product[]>('products')])
  return {recipes, names: new Map(products.map(product => [product.id, product.name]))}
}
async function loadReport(request: Request, period: string) {
  const {timezone} = await request<{timezone: string}>('stock/timezone')
  const to = new Intl.DateTimeFormat('sv-SE', {timeZone: timezone, dateStyle: 'short'}).format(new Date())
  const start = new Date(to + 'T00:00:00Z')
  if (period === 'week') start.setUTCDate(start.getUTCDate() - 6)
  const from = start.toISOString().slice(0, 10)
  return request<{revenue: number; checks: number; average: number | null}>(`reports?from=${from}&to=${to}`)
}

function Metric({label, value, link}: {label: string; value: ReactNode; link?: {href: string; navigate: Navigate}}) {
  const content = <><span>{label}</span><strong>{value}</strong></>
  return link ? <RouteLink className="metric" {...link}>{content}</RouteLink> : <div className="metric">{content}</div>
}

export function Dashboard({request, admin, query, navigate, bouquetPreview}: {request: Request; admin: boolean; query: string; navigate: Navigate; bouquetPreview?: BouquetPreview}) {
  const filters = new URLSearchParams(query)
  const [period, setPeriod] = useState('today')
  const stock = useDashboardData('stock', request, loadStock)
  const bouquets = useDashboardData('bouquets', request, loadBouquets)
  const recipes = useDashboardData('recipes', request, loadRecipes)
  const report = useDashboardData(admin ? period : '', request, loadReport)

  return <SectionPage title="Обзор магазина" className="dashboard" actions={
      <div className="actions">
        <Button onClick={() => navigate('sales/new')}>Новая продажа</Button>
        {admin && <Button variant="outline" onClick={() => navigate('receipts/new')}>Новая накладная</Button>}
      </div>}>
    {admin && <label className="dashboard-period" htmlFor="dashboard-period">Период продаж<Select id="dashboard-period" value={period} onValueChange={setPeriod}
      options={[{value: 'today', label: 'Сегодня'}, {value: 'week', label: 'Последние 7 дней'}]} /></label>}
    <div className="dashboard-stats">
      {admin && <Result result={report}>{data => <>
        <Metric label="Выручка" value={money(data.revenue)} />
        <Metric label="Чеки" value={data.checks} />
        <Metric label="Средний чек" value={data.average === null ? '—' : money(data.average)} />
      </>}</Result>}
      <Metric label="Готовые букеты" value={bouquets.state && 'value' in bouquets.state ? bouquets.state.value.length : '—'} link={{href: "/bouquets", navigate}} />
      <Metric label="Низкий остаток" value={stock.state && 'value' in stock.state ? stock.state.value.products.filter(isLowStock).length : '—'} link={{href: "/batches?low=1", navigate}} />
    </div>
    <section className="panel" aria-labelledby="dashboard-stock">
      <h2 id="dashboard-stock">Остатки</h2>
      <Result result={stock}>{data => <StockSummary {...data} navigate={navigate} filters={filters} onFilters={next => navigate(next.size ? '?' + next : '', true)} preview />}</Result>
    </section>
    <div className="dashboard-tray">
      <section className="panel" aria-labelledby="dashboard-bouquets">
        <div className="section-heading"><h2 id="dashboard-bouquets">Витрина букетов</h2><RouteLink navigate={navigate} href="/bouquets">Вся витрина</RouteLink></div>
        <Result result={bouquets}>{items => <>{items.length ? <ul className="dashboard-items">{items.slice(0, 3).map(item =>
          <li key={item.id} className="section-heading"><RouteLink navigate={navigate} aria-haspopup="dialog" href={`/bouquets/${item.id}`}><ItemName name={item.name} /></RouteLink>
            <span className="numeric">{money(item.price)}</span></li>)}</ul> : <p>На витрине пока нет букетов</p>}
          {bouquetPreview && <BouquetComponents preview={bouquetPreview} bouquets={items} />}</>}</Result>
        <div><Button variant="outline" onClick={() => navigate('bouquets/new')}>Собрать букет</Button></div>
      </section>
      <section className="panel" aria-labelledby="dashboard-recipes">
        <div className="section-heading"><h2 id="dashboard-recipes">Рецепты</h2><RouteLink navigate={navigate} href="/recipes">Все рецепты</RouteLink></div>
        <Result result={recipes}>{({recipes, names}) => recipes.length ? <ul className="dashboard-items">{recipes.slice(0, 3).map(recipe =>
          <li key={recipe.id} className="section-heading">
            <div><strong>{recipe.name}</strong><p>{recipe.components.map(part => `${names.get(part.product_id) ?? part.product_id} × ${part.quantity}`).join(', ')}</p></div>
            <RouteLink navigate={navigate} className="button button-outline" href={`/bouquets/new/${recipe.id}`}>Собрать по рецепту</RouteLink>
          </li>)}</ul> : <p>Рецептов пока нет</p>}</Result>
        {admin && <div><Button variant="outline" onClick={() => navigate('recipes/new')}>Новый рецепт</Button></div>}
      </section>
    </div>
  </SectionPage>
}
