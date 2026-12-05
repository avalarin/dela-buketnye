import {useRef, useState} from 'react'
import {Button} from './components/ui/button'
import {catalogPhotoURL} from './thumbnail'
import type {Product, Request} from './stock'

type CatalogPhoto = {key: string; name: string; keywords: string}
export type ProductPhotoChoice = {key: string} | File | null

const normalize = (value: string) => value.toLocaleLowerCase('ru')
  .replace(/[ёүұқғңөһәі]/g, char => ({ё: 'е', ү: 'у', ұ: 'у', қ: 'к', ғ: 'г', ң: 'н', ө: 'о', һ: 'х', ә: 'а', і: 'и'}[char] ?? char))
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

export function fileData(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(new Error('Не удалось прочитать фото'))
    reader.readAsDataURL(file)
  })
}

export function ProductPhotoField({request, product, choice, onChange}: {
  request: Request; product: Partial<Product>; choice?: ProductPhotoChoice; onChange: (choice: ProductPhotoChoice) => void
}) {
  const pickerButton = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [catalog, setCatalog] = useState<CatalogPhoto[]>()
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(24)
  const [loadError, setLoadError] = useState('')
  const [fileError, setFileError] = useState('')
  const tokens = normalize(query).split(' ').filter(Boolean)
  const matches = catalog?.filter(entry => {
    const keywords = normalize(entry.name + ' ' + entry.keywords)
    return tokens.every(token => keywords.includes(token))
  })
  const key = choice === undefined ? product.photo_key : choice && !(choice instanceof File) ? choice.key : null
  const current = key ? catalogPhotoURL(key) : choice === undefined && product.photo_revision
    ? '/api/products/' + product.id + '/photo?v=' + product.photo_revision : undefined

  function loadCatalog() {
    setLoadError('')
    void request<CatalogPhoto[]>('product-image-catalog').then(setCatalog, () => setLoadError('Не удалось загрузить каталог изображений'))
  }

  return <div className="field product-photo">
    <span>Изображение товара</span>
    <div className="actions">
      {current && <img className="product-photo-preview" src={current} alt="Выбранное изображение товара" />}
      {choice instanceof File && <span>{choice.name}</span>}
      <Button ref={pickerButton} variant="outline" aria-expanded={open} aria-controls="product-photo-catalog" onClick={() => {
        setOpen(!open)
        if (!open && !catalog) loadCatalog()
      }}>Выбрать из каталога</Button>
      {(current || choice instanceof File) && <Button variant="outline" onClick={() => {onChange(null); setFileError('')}}>Сбросить фото</Button>}
    </div>
    <div id="product-photo-catalog" hidden={!open}>
      {open && <>
        <label>Поиск изображения <input value={query} onChange={event => {setQuery(event.target.value); setLimit(24)}} placeholder="Например, диантус или қызғалдақ" /></label>
        {loadError && <><p role="alert">{loadError}</p><Button variant="outline" onClick={loadCatalog}>Повторить</Button></>}
        {!matches && !loadError && <p role="status">Загрузка…</p>}
        {matches?.length === 0 && <p role="status">Изображения не найдены</p>}
        {!!matches?.length && <>
          <div className="product-photo-grid">
            {matches.slice(0, limit).map(entry => <Button key={entry.key} variant="outline" aria-pressed={key === entry.key}
              onClick={() => {
                onChange({key: entry.key})
                setFileError('')
                setOpen(false)
                pickerButton.current?.focus()
              }}>
              <img src={catalogPhotoURL(entry.key)} width="72" height="72" loading="lazy" alt="" />
              <span>{entry.name}</span>
            </Button>)}
          </div>
          {matches.length > limit && <Button variant="outline" onClick={() => setLimit(limit + 24)}>Показать ещё</Button>}
        </>}
      </>}
    </div>
    <label>Загрузить своё фото <input type="file" accept="image/jpeg,image/png" onChange={event => {
      const file = event.target.files?.[0]
      event.target.value = ''
      if (!file) return
      if (!file.size || file.size > 4 * 1024 * 1024 || !['image/jpeg', 'image/png'].includes(file.type)) {
        setFileError('Выберите фото JPEG или PNG размером до 4 МБ')
        return
      }
      setFileError('')
      onChange(file)
      setOpen(false)
    }} /></label>
    {fileError && <p role="alert" className="notice error">{fileError}</p>}
  </div>
}
