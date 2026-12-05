import {useId} from 'react'
import {RouteLink} from './components/route-link'
import type {Navigate} from './commerce'
import {Grid} from './components/ui/grid'
import {Select} from './components/ui/select'
import {money} from './lib/money'
import type {Category} from './categories'
import type {Batch, Product} from './stock'
import {ProductName} from './thumbnail'

export const isLowStock = (product: Product) => product.remaining >= 0 && product.remaining <= 5

export function StockSummary({products, batches, categories, filters, onFilters, navigate, preview = false}: {
  products: Product[]; batches: Batch[]; categories: Category[]; filters: URLSearchParams; onFilters: (filters: URLSearchParams) => void; navigate: Navigate; preview?: boolean
}) {
  const id = useId()
  const search = filters.get('q') ?? ''
  const category = filters.get('category') ?? ''
  const sort = filters.get('sort') ?? ''
  const low = filters.get('low') === '1'
  const supplies = new Map<number, {count: number; last: string}>()
  for (const batch of batches) {
    const known = supplies.get(batch.product_id)
    supplies.set(batch.product_id, {
      count: (known?.count ?? 0) + Number(batch.remaining > 0),
      last: !known || batch.received > known.last ? batch.received : known.last,
    })
  }
  const matching = products.filter(product =>
    product.name.toLocaleLowerCase('ru').includes(search.trim().toLocaleLowerCase('ru')) &&
    (!category || category === product.category) && (!low || isLowStock(product)))
  if (sort === 'asc' || sort === 'desc') matching.sort((a, b) => (sort === 'asc' ? 1 : -1) * (a.remaining - b.remaining))

  function update(key: string, value: string) {
    const next = new URLSearchParams(filters)
    if (value) next.set(key, value)
    else next.delete(key)
    next.delete('product')
    onFilters(next)
  }

  return <>
    <div className="actions stock-filters">
      <label>Поиск товара<input type="search" value={search} onChange={event => update('q', event.target.value)} /></label>
      <label htmlFor={id + '-category'}>Категория<Select id={id + '-category'} value={category || 'all'}
        onValueChange={value => update('category', value === 'all' ? '' : value)}
        options={[{value: 'all', label: 'Все категории'}, ...categories.map(({id, name}) => ({value: id, label: name}))]} /></label>
      <label htmlFor={id + '-sort'}>Сортировка<Select id={id + '-sort'} value={sort || 'default'}
        onValueChange={value => update('sort', value === 'default' ? '' : value)}
        options={[{value: 'default', label: 'По умолчанию'}, {value: 'asc', label: 'Остаток по возрастанию'}, {value: 'desc', label: 'Остаток по убыванию'}]} /></label>
      <label className="check"><input type="checkbox" checked={low} onChange={event => update('low', event.target.checked ? '1' : '')} /> Низкий остаток</label>
    </div>
    <Grid headers={['Товар', 'Категория', 'Остаток', 'Розничная цена', 'Партий в наличии', 'Последнее поступление', 'Действия']}
      numeric={[2, 3, 4]} rows={(preview ? matching.slice(0, 5) : matching).map(product => {
        const supply = supplies.get(product.id)
        const target = new URLSearchParams(filters)
        target.set('product', String(product.id))
        return {id: product.id, cells: [
          <ProductName name={product.name} category={product.category} product={product} />, product.category_name,
          <span className={product.remaining === 0 ? 'no-stock' : isLowStock(product) ? 'low-stock' : undefined}>{product.remaining === 0 ? 'Нет в наличии' : product.remaining + ' шт.'}</span>,
          money(product.retail), supply?.count ?? 0, supply?.last ?? '—',
          <RouteLink navigate={navigate} href={'/batches?' + target} aria-haspopup="dialog" aria-label={'Партии · ' + product.name}>Партии</RouteLink>,
        ]}
      })} />
    <div className="actions"><span>Найдено позиций: {matching.length}</span>
      {preview && <RouteLink navigate={navigate} href={'/batches' + (filters.size ? '?' + filters : '')}>Все остатки</RouteLink>}
    </div>
  </>
}
