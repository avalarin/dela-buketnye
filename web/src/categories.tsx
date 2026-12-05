import {PanelPage} from './components/section-page'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Button } from './components/ui/button'
import { Dialog } from './components/ui/dialog'
import { Grid } from './components/ui/grid'
import { Select } from './components/ui/select'
import { useToast } from './components/ui/toast'
import type { Request } from './stock'

export type Category = {id: string; name: string; product_count: number}
type Editor = {mode: 'create'} | {mode: 'edit' | 'delete'; category: Category}

export function Categories({request}: {request: Request}) {
  const showToast = useToast()
  const [categories, setCategories] = useState<Category[]>()
  const [revision, refresh] = useState(0)
  const [editor, setEditor] = useState<Editor>()
  const [target, setTarget] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  useEffect(() => {
    let current = true
    request<Category[]>('categories').then(data => {
      if (current) {setCategories(data); setLoadError('')}
    }).catch(e => { if (current) setLoadError(e.message) })
    return () => { current = false }
  }, [request, revision])

  function open(next: Editor) {
    setError('')
    setTarget('')
    setEditor(next)
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editor || busy) return
    const form = new FormData(event.currentTarget)
    setError('')
    setBusy(true)
    try {
      if (editor.mode === 'delete') {
        await request(`categories/${editor.category.id}?target=${encodeURIComponent(target)}`, 'DELETE')
        showToast('Категория удалена')
      } else {
        const name = String(form.get('name') ?? '').trim()
        if (!name) {
          setError('Введите название категории')
          return
        }
        await request(editor.mode === 'create' ? 'categories' : `categories/${editor.category.id}`,
          editor.mode === 'create' ? 'POST' : 'PUT', {name})
        showToast('Категория сохранена')
      }
      setEditor(undefined)
      refresh(value => value + 1)
    } catch (e) {
      setError((e as Error).message)
      if (editor.mode === 'delete') {
        setTarget('')
        refresh(value => value + 1)
      }
    } finally { setBusy(false) }
  }

  const dismiss = () => setEditor(undefined)
  const targets = (categories ?? []).filter(c => editor?.mode === 'delete' && c.id !== editor.category.id)
    .map(c => ({value: c.id, label: c.name}))
  return <PanelPage title="Категории товаров" panelClassName="stock">
    <Button onClick={() => open({mode: 'create'})}>Добавить категорию</Button>
    {loadError && <p role="alert" className="notice error">{loadError}</p>}
    {!categories && !loadError && <p role="status">Загрузка…</p>}
    {categories?.length === 1 && <p>Добавьте ещё одну категорию, чтобы удалить текущую.</p>}
    {categories && <Grid headers={['Название', 'Товаров', 'Действия']} rows={categories.map(category => ({
      id: category.id,
      cells: [category.name, category.product_count, <div className="actions">
        <Button variant="outline" onClick={() => open({mode: 'edit', category})}>Переименовать</Button>
        <Button variant="outline" disabled={categories.length === 1} onClick={() => open({mode: 'delete', category})}>Удалить</Button>
      </div>],
    }))} />}
    {editor && <Dialog title={editor.mode === 'create' ? 'Новая категория' : editor.mode === 'edit' ? 'Переименование категории' : 'Удаление категории'}
      busy={busy} onDismiss={dismiss}>
      <form className="stack" onSubmit={save}>
        {editor.mode === 'delete' ? <>
          <p>Все товары категории «{editor.category.name}» будут перенесены в выбранную категорию.</p>
          <div className="field">
            <label htmlFor="category-target">Перенести товары в</label>
            <Select id="category-target" required placeholder="Выберите категорию" options={targets}
              value={target} onValueChange={setTarget} disabled={busy || !targets.length} />
          </div>
        </> : <label className="field">Название
          <input name="name" required maxLength={120} defaultValue={editor.mode === 'edit' ? editor.category.name : ''} disabled={busy} />
        </label>}
        {error && <p role="alert" className="notice error">{error}</p>}
        <div className="actions">
          <Button type="submit" disabled={busy || (editor.mode === 'delete' && !target)}>{editor.mode === 'delete' ? 'Перенести и удалить' : 'Сохранить'}</Button>
          <Button variant="outline" disabled={busy} onClick={dismiss}>Отмена</Button>
        </div>
      </form>
    </Dialog>}
  </PanelPage>
}
