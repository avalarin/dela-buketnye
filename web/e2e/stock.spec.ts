import { randomUUID } from 'node:crypto'
import { expect, type Page } from '@playwright/test'
import { test } from './test'
import { signIn } from './session'

const nav = (page: Page, name: string) => page.getByRole('navigation').getByRole('link', {name, exact: true}).click()
const button = (page: Page, name: string) => page.getByRole('button', {name, exact: true})
const row = (page: Page, name: string) => page.getByRole('row').filter({has: page.getByRole('cell', {name, exact: true})})
const field = (page: Page, name: string) => page.getByLabel(name, {exact: true})
const toast = (page: Page, text: string) => page.getByRole('status').getByText(text, {exact: true})
const origin = (page: Page) => ({Origin: new URL(page.url()).origin})
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOY0JAAAAMUAXEuPPlKAAAAAElFTkSuQmCC', 'base64')

async function choose(page: Page, field: string, option: string) {
  await page.getByRole('combobox', {name: field, exact: true}).click()
  await page.getByRole('option', {name: option, exact: true}).click()
}

async function addProduct(page: Page, name: string, category: string) {
  await nav(page, 'Каталог')
  await button(page, 'Добавить товар').click()
  await expect(page.getByRole('dialog', {name: 'Новый товар'})).toBeVisible()
  await field(page, 'Название').fill(name)
  await choose(page, 'Категория', category)
  await button(page, 'Сохранить товар').click()
  await expect(toast(page, 'Товар сохранён')).toBeVisible()
  await expect(row(page, name)).toContainText(category)
}

async function startReceipt(page: Page, reference: string, date: string) {
  await nav(page, 'Накладные')
  await button(page, 'Новая накладная').click()
  await expect(page).toHaveURL(/\/receipts\/new$/)
  await expect(page.getByRole('heading', {name: 'Новая накладная', exact: true})).toBeVisible()
  await expect(page.getByRole('table')).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await field(page, 'Номер накладной').fill(reference)
  await field(page, 'Дата поступления').fill(date)
}

async function fillLine(page: Page, index: number, product: string, quantity: string, cost: string) {
  const line = page.getByRole('group', {name: 'Строка ' + index, exact: true})
  await line.getByRole('combobox', {name: 'Товар', exact: true}).click()
  await page.getByRole('option', {name: product, exact: true}).click()
  await line.getByLabel('Количество', {exact: true}).fill(quantity)
  await line.getByLabel('Закупочная цена, ₸', {exact: true}).fill(cost)
  return line
}

async function saveDraft(page: Page, reference: string) {
  await button(page, 'Сохранить черновик').click()
  await expect(toast(page, 'Черновик сохранён')).toBeVisible()
  await expect(row(page, reference)).toContainText('Черновик')
}

async function postReceipt(page: Page, reference: string) {
  await row(page, reference).getByRole('button', {name: 'Открыть'}).click()
  await button(page, 'Провести накладную').click()
  await expect(toast(page, 'Накладная проведена')).toBeVisible()
  await expect(row(page, reference)).toContainText('Проведена')
}

test('подтверждение в правом нижнем углу переживает навигацию и исчезает', async ({page}) => {
  await page.clock.install()
  await signIn(page)
  await addProduct(page, 'Лилия ' + randomUUID().slice(0, 8), 'Цветы')
  const saved = toast(page, 'Товар сохранён')
  const bounds = await saved.boundingBox()
  const viewport = page.viewportSize()
  expect(bounds).not.toBeNull()
  expect(viewport).not.toBeNull()
  expect(viewport!.width - (bounds!.x + bounds!.width)).toBeCloseTo(16, 0)
  expect(viewport!.height - (bounds!.y + bounds!.height)).toBeCloseTo(16, 0)

  await nav(page, 'Магазин')
  await expect(page.getByRole('heading', {name: 'Магазин'})).toBeVisible()
  await expect(saved).toBeVisible()
  await page.clock.fastForward(5100)
  await expect(saved).toHaveCount(0)
})

test('накладная с двумя строками, сохранённая наценка и цена для всех партий', async ({page}) => {
  const tag = randomUUID().slice(0, 8)
  const flower = 'Роза ' + tag
  const packageName = 'Бумага ' + tag
  await signIn(page)
  const initial = await (await page.request.get('/api/shop')).json()
  try {
    await nav(page, 'Магазин')
    if (initial.markup !== '75') {
      await button(page, 'Изменить настройки').click()
      await field(page, 'Общая наценка, %').fill('75')
      await button(page, 'Сохранить').click()
      await expect(page.getByRole('status')).toHaveText('Настройки сохранены')
    }
    await page.reload()
    await expect(page.getByText('75', {exact: true})).toBeVisible()
    await addProduct(page, flower, 'Цветы')
    await addProduct(page, packageName, 'Упаковка')
    const editProduct = row(page, packageName).getByRole('button', {name: 'Редактировать'})
    await editProduct.click()
    const productEditor = page.getByRole('dialog', {name: 'Редактирование товара'})
    await expect(productEditor).toBeVisible()
    await productEditor.getByLabel('Название', {exact: true}).fill('Черновое название')
    await productEditor.getByRole('button', {name: 'Отмена'}).click()
    await expect(row(page, packageName)).toBeVisible()
    await expect(editProduct).toBeFocused()

    await nav(page, 'Накладные')
    await button(page, 'Новая накладная').click()
    await expect(page).toHaveURL(/\/receipts\/new$/)
    await page.goBack()
    await expect(page.getByRole('heading', {name: 'Накладные', exact: true})).toBeVisible()

    const reference = tag + '-1'
    await startReceipt(page, reference, '2026-11-10')
    const first = await fillLine(page, 1, flower, '2', '400')
    await expect(first.getByLabel('Новая розничная цена, ₸')).toHaveValue('700')
    await first.getByLabel('Новая розничная цена, ₸').fill('750')
    await expect(first.getByLabel('Наценка, %')).toHaveValue('87.5')
    await first.getByLabel('Запомнить наценку для этой позиции').check()
    await button(page, 'Добавить строку').click()
    const second = await fillLine(page, 2, packageName, '3', '100')
    await expect(second).toContainText('Сумма строки: 300 ₸')
    await expect(first).toContainText('Сумма строки: 800 ₸')
    await expect(page.getByText(/Итого: 1.100 ₸/)).toBeVisible()
    await saveDraft(page, reference)
    await nav(page, 'Остатки')
    await expect(row(page, reference)).toHaveCount(0)
    await nav(page, 'Каталог')
    await expect(row(page, flower)).toContainText('Общая')
    await expect(row(page, flower).getByRole('cell', {name: '0 ₸', exact: true})).toBeVisible()
    await nav(page, 'Накладные')
    await row(page, reference).getByRole('button', {name: 'Открыть'}).click()
    await expect(row(page, flower)).toContainText('750 ₸')
    await button(page, 'Редактировать черновик').click()
    await expect(page).toHaveURL(/\/receipts\/\d+$/)
    await expect(page.getByRole('heading', {name: 'Редактирование черновика'})).toBeVisible()
    await page.reload()
    await expect(field(page, 'Номер накладной')).toHaveValue(reference)
    await saveDraft(page, reference)
    await postReceipt(page, reference)
    await nav(page, 'Остатки')
    const firstBatch = row(page, reference).filter({hasText: flower})
    await expect(firstBatch).toContainText('2026-11-10')
    await expect(firstBatch).toContainText('400 ₸')
    await expect(firstBatch).toContainText('750 ₸')

    const next = tag + '-2'
    await startReceipt(page, next, '2026-11-11')
    const remembered = await fillLine(page, 1, flower, '3', '480')
    await expect(remembered.getByLabel('Наценка, %')).toHaveValue('87.5')
    await expect(remembered.getByLabel('Новая розничная цена, ₸')).toHaveValue('900')
    await remembered.getByLabel('Оставить прежнюю цену').check()
    await button(page, 'Добавить строку').click()
    const free = await fillLine(page, 2, packageName, '1', '0')
    await expect(free.getByLabel('Наценка, %')).toBeDisabled()
    await expect(free.getByLabel('Наценка, %')).toHaveValue('')
    await free.getByLabel('Новая розничная цена, ₸').fill('210,50')
    await saveDraft(page, next)
    await postReceipt(page, next)
    await nav(page, 'Остатки')
    await expect(firstBatch).toContainText('750 ₸')
    await expect(row(page, next).filter({hasText: flower})).toContainText('480 ₸')
    await expect(row(page, next).filter({hasText: flower})).toContainText('750 ₸')
    await expect(row(page, reference).filter({hasText: packageName})).toContainText('210,5 ₸')
    await expect(row(page, next).filter({hasText: packageName})).toContainText('210,5 ₸')
    await nav(page, 'Журнал движений')
    await expect(row(page, flower)).toHaveCount(2)
    await expect(row(page, flower).filter({hasText: '+2'})).toContainText('Приход')
    await expect(row(page, flower).filter({hasText: '+3'})).toContainText('Приход')
  } finally {
    const {timezone} = await (await page.request.get('/api/shop')).json()
    expect((await page.request.put('/api/shop', {headers: origin(page), data: {timezone, markup: initial.markup}})).ok()).toBeTruthy()
  }
})

async function productAndReceipt(page: Page, flower: string, quantity: number) {
  const headers = origin(page)
  const product = await page.request.post('/api/products', {headers, data: {name: flower, category: 'flower'}})
  expect(product.ok()).toBeTruthy()
  const {id: productID} = await product.json()
  const receipt = await page.request.post('/api/receipts', {headers, data: {
    reference: flower, received: '2026-11-14',
    lines: [{product_id: productID, quantity, cost: 40000, retail: 75000, previous_retail: 0, keep_price: false, markup: null}],
  }})
  expect(receipt.ok()).toBeTruthy()
  const {id: receiptID} = await receipt.json()
  return {productID, receiptID, post: () => page.request.post(`/api/receipts/${receiptID}/post`, {headers, data: {version: 1}})}
}

test('продавец списывает партию с фото и недостачу с комментарием', async ({page, browser}) => {
  const flower = 'Тюльпан ' + randomUUID().slice(0, 8)
  await signIn(page)
  const {post, productID} = await productAndReceipt(page, flower, 5)
  expect((await post()).ok()).toBeTruthy()
  const email = `seller-${randomUUID()}@example.test`
  const password = 'seller-e2e-password'
  expect((await page.request.post('/api/users', {headers: origin(page), data: {email, password, role: 'seller'}})).status()).toBe(201)
  await button(page, 'Выйти').click()
  await signIn(page, {email, password})
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('heading', {name: 'Обзор магазина'})).toBeVisible()
  await expect(page.getByRole('button', {name: 'Новая продажа'})).toBeVisible()
  await expect(page.getByRole('button', {name: 'Новая накладная'})).toHaveCount(0)
  await expect(page.getByRole('button', {name: 'Новый рецепт'})).toHaveCount(0)
  await expect(page.getByText('Выручка', {exact: true})).toHaveCount(0)
  const navigation = page.getByRole('navigation')
  await expect(navigation.getByText('Настройки', {exact: true})).toHaveCount(0)
  await expect(navigation.getByRole('link', {name: 'Магазин'})).toHaveCount(0)
  await expect(navigation.getByRole('link', {name: 'Пользователи'})).toHaveCount(0)
  await expect(navigation.getByRole('link', {name: 'Категории товаров'})).toHaveCount(0)
  expect((await page.request.get('/api/shop')).status()).toBe(403)
  for (const path of ['/shop', '/categories', '/staff']) {
    await page.goto(path)
    await expect(page).toHaveURL(/\/products$/)
    await expect(page.getByRole('heading', {name: 'Каталог'})).toBeVisible()
  }
  expect((await page.request.post('/api/categories', {headers: origin(page), data: {name: 'Закрытая категория'}})).status()).toBe(403)
  expect((await page.request.put('/api/categories/flower', {headers: origin(page), data: {name: 'Закрытая категория'}})).status()).toBe(403)
  expect((await page.request.delete('/api/categories/flower?target=other', {headers: origin(page)})).status()).toBe(403)
  await expect(navigation.getByRole('link', {name: 'Накладные'})).toHaveCount(0)
  expect((await page.request.get('/api/receipts')).status()).toBe(403)
  expect((await page.request.put(`/api/products/${productID}`, {headers: origin(page), data: {name: flower, category: 'other'}})).status()).toBe(403)

  await nav(page, 'Остатки')
  const batch = row(page, flower).filter({has: button(page, 'Списать')})
  await batch.getByRole('button', {name: 'Списать'}).click()
  await field(page, 'Количество').fill('2')
  await expect(page.getByRole('dialog', {name: /Списание из партии/})).toBeVisible()
  await choose(page, 'Причина', 'Увядание')
  await button(page, 'Подтвердить списание').click()
  await expect(page.getByRole('alert')).toHaveText('Для этой причины обязательно фото')
  await field(page, 'Фото').setInputFiles({name: 'wilt.png', mimeType: 'image/png', buffer: png})
  await button(page, 'Подтвердить списание').click()
  await expect(toast(page, 'Списание проведено')).toBeVisible()
  await expect(batch.getByRole('cell', {name: '3', exact: true})).toBeVisible()

  await batch.getByRole('button', {name: 'Списать'}).click()
  await field(page, 'Количество').fill('1')
  await choose(page, 'Причина', 'Недостача')
  await button(page, 'Подтвердить списание').click()
  await expect(page.getByRole('alert')).toHaveText('Для этой причины обязателен комментарий')
  await field(page, 'Комментарий').fill('Недостача при сверке')
  await button(page, 'Подтвердить списание').click()
  await expect(batch.getByRole('cell', {name: '2', exact: true})).toBeVisible()

  await nav(page, 'Журнал движений')
  await expect(row(page, flower).filter({hasText: 'Недостача при сверке'})).toContainText('-1')
  const wilt = row(page, flower).filter({hasText: 'Увядание'})
  await expect(wilt).toContainText('-2')
  const photo = await wilt.getByRole('link', {name: 'Открыть фото'}).getAttribute('href')
  const allowed = await page.request.get(photo!)
  expect(allowed.headers()['content-type']).toBe('image/png')
  expect(await allowed.body()).toEqual(png)
  const visitor = await browser.newContext()
  try {
    expect((await visitor.request.get(new URL(photo!, page.url()).href)).status()).toBe(401)
  } finally { await visitor.close() }
})

test('повтор проведения и конкурентные списания сохраняют складской баланс', async ({page}) => {
  const flower = 'Гвоздика ' + randomUUID().slice(0, 8)
  await signIn(page)
  const {post, productID} = await productAndReceipt(page, flower, 5)
  const stale = await page.request.post('/api/receipts', {headers: origin(page), data: {
    reference: flower + '-2', received: '2026-11-14',
    lines: [{product_id: productID, quantity: 1, cost: 50000, retail: 90000, previous_retail: 0, keep_price: false, markup: null}],
  }})
  expect(stale.ok()).toBeTruthy()
  const posts = await Promise.all([post(), post()])
  expect(posts.map(response => response.status())).toEqual([200, 200])
  const {id: staleID} = await stale.json()
  const conflict = await page.request.post(`/api/receipts/${staleID}/post`, {headers: origin(page), data: {version: 1}})
  expect(conflict.status()).toBe(409)
  const batches = (await (await page.request.get('/api/batches')).json()).filter((b: {product_id: number}) => b.product_id === productID)
  expect(batches).toHaveLength(1)
  const writeoff = {batch_id: batches[0].id, quantity: 4, reason: 'shortage', comment: 'Сверка', request_id: randomUUID()}
  const send = (data: typeof writeoff) => page.request.post('/api/writeoffs', {headers: origin(page), data})
  const payloads = [writeoff, {...writeoff, request_id: randomUUID()}]
  const responses = await Promise.all(payloads.map(send))
  const statuses = responses.map(response => response.status())
  expect([...statuses].sort()).toEqual([200, 409])
  expect((await send(payloads[statuses.indexOf(200)])).status()).toBe(200)
  const current = (await (await page.request.get('/api/batches')).json()).find((b: {id: number}) => b.id === batches[0].id)
  expect(current.remaining).toBe(1)
  const movements = (await (await page.request.get('/api/movements')).json()).filter((m: {batch_id: number}) => m.batch_id === batches[0].id)
  expect(movements.map((m: {quantity: number}) => m.quantity)).toEqual([-4, 5])
})

test('категорию можно создать, переименовать и удалить с переносом всех товаров', async ({page}) => {
  await signIn(page)
  const tag = randomUUID().slice(0, 8)
  const original = 'Сезонное ' + tag
  const renamed = 'Весна ' + tag
  const destination = 'Основной ассортимент ' + tag
  const flower = 'Ирис ' + tag
  const packaging = 'Коробка ' + tag

  async function createCategory(name: string) {
    await button(page, 'Добавить категорию').click()
    const dialog = page.getByRole('dialog', {name: 'Новая категория'})
    await dialog.getByLabel('Название').fill(name)
    await dialog.getByRole('button', {name: 'Сохранить', exact: true}).click()
    await expect(toast(page, 'Категория сохранена')).toBeVisible()
    await expect(row(page, name)).toBeVisible()
  }

  await nav(page, 'Категории товаров')
  await createCategory(original)
  await createCategory(destination)
  await addProduct(page, flower, original)
  await addProduct(page, packaging, original)
  await nav(page, 'Категории товаров')
  await expect(row(page, original).getByRole('cell', {name: '2', exact: true})).toBeVisible()
  await row(page, original).getByRole('button', {name: 'Переименовать'}).click()
  const rename = page.getByRole('dialog', {name: 'Переименование категории'})
  await expect(rename.getByLabel('Название')).toHaveValue(original)
  await rename.getByLabel('Название').fill(renamed)
  await rename.getByRole('button', {name: 'Сохранить', exact: true}).click()
  await expect(toast(page, 'Категория сохранена')).toBeVisible()
  await expect(row(page, original)).toHaveCount(0)
  await expect(row(page, renamed)).toBeVisible()

  await nav(page, 'Каталог')
  await expect(row(page, flower)).toContainText(renamed)
  await expect(row(page, packaging)).toContainText(renamed)
  await nav(page, 'Категории товаров')
  const remove = row(page, renamed).getByRole('button', {name: 'Удалить', exact: true})
  await remove.click()
  const dialog = page.getByRole('dialog', {name: 'Удаление категории'})
  const confirm = dialog.getByRole('button', {name: 'Перенести и удалить'})
  await expect(confirm).toBeDisabled()
  await dialog.getByRole('combobox', {name: 'Перенести товары в'}).click()
  await expect(page.getByRole('option', {name: renamed, exact: true})).toHaveCount(0)
  await page.getByRole('option', {name: destination, exact: true}).click()
  await dialog.getByRole('button', {name: 'Отмена'}).click()
  await expect(row(page, renamed)).toBeVisible()
  await remove.click()
  await expect(confirm).toBeDisabled()
  await choose(page, 'Перенести товары в', destination)
  await confirm.click()
  await expect(toast(page, 'Категория удалена')).toBeVisible()
  await expect(row(page, renamed)).toHaveCount(0)
  await expect(row(page, destination).getByRole('cell', {name: '2', exact: true})).toBeVisible()
  await page.reload()
  await expect(row(page, renamed)).toHaveCount(0)
  await nav(page, 'Каталог')
  await expect(row(page, flower)).toContainText(destination)
  await expect(row(page, packaging)).toContainText(destination)
})

test('сервер требует действующую категорию назначения и отклоняет дубликат имени', async ({page}) => {
  await signIn(page)
  const headers = origin(page)
  const name = 'Тестовая ' + randomUUID()
  const first = await page.request.post('/api/categories', {headers, data: {name}})
  expect(first.status()).toBe(200)
  const {id} = await first.json()
  const duplicate = await page.request.post('/api/categories', {headers, data: {name: ' ' + name.toUpperCase() + ' '}})
  expect(duplicate.status()).toBe(409)
  const product = await page.request.post('/api/products', {headers, data: {name, category: id}})
  expect(product.status()).toBe(200)
  const {id: productID} = await product.json()
  const deleteCategory = (target = '') => page.request.delete(`/api/categories/${id}?target=${target}`, {headers})
  expect((await deleteCategory()).status()).toBe(400)
  expect((await deleteCategory(id)).status()).toBe(400)
  expect((await deleteCategory(randomUUID())).status()).toBe(409)
  const products = await (await page.request.get('/api/products')).json()
  expect(products).toContainEqual(expect.objectContaining({id: productID, category: id}))
  const categories = await (await page.request.get('/api/categories')).json()
  expect(categories).toContainEqual({id, name, product_count: 1})
})

test('наценка из карточки товара применяется к новой накладной и сбрасывается до общей', async ({page}) => {
  const flower = 'Пион ' + randomUUID().slice(0, 8)
  await signIn(page)
  const {post, productID} = await productAndReceipt(page, flower, 5)
  expect((await post()).ok()).toBeTruthy()

  await nav(page, 'Каталог')
  const product = row(page, flower)
  const edit = product.getByRole('button', {name: 'Редактировать'})
  const dialog = page.getByRole('dialog', {name: 'Редактирование товара'})
  const markup = dialog.getByLabel('Наценка по умолчанию, %')
  await edit.click()
  await expect(markup).toHaveValue('')
  await markup.fill('10001')
  await dialog.getByRole('button', {name: 'Сохранить товар'}).click()
  await expect(dialog.getByRole('alert')).toContainText('Введите наценку')
  await markup.fill('62,5')
  await dialog.getByRole('button', {name: 'Сохранить товар'}).click()
  await expect(product).toContainText('62.5%')
  await expect(product).toContainText('750 ₸')

  const rename = await page.request.put(`/api/products/${productID}`, {
    headers: origin(page), data: {name: flower, category: 'flower'},
  })
  expect(rename.ok()).toBeTruthy()
  await startReceipt(page, flower + '-2', '2026-11-15')
  const line = await fillLine(page, 1, flower, '1', '400')
  await expect(line.getByLabel('Наценка, %')).toHaveValue('62.5')
  await expect(line.getByLabel('Новая розничная цена, ₸')).toHaveValue('650')
  await button(page, 'Отмена').click()

  await nav(page, 'Каталог')
  await edit.click()
  await expect(markup).toHaveValue('62.5')
  await markup.clear()
  await dialog.getByRole('button', {name: 'Сохранить товар'}).click()
  await expect(product).toContainText('Общая')
  await expect(product).toContainText('750 ₸')
  const settings = await (await page.request.get('/api/shop')).json()
  await startReceipt(page, flower + '-3', '2026-11-16')
  const next = await fillLine(page, 1, flower, '1', '400')
  await expect(next.getByLabel('Наценка, %')).toHaveValue(settings.markup)
})

test('прямая ссылка на накладную сохраняется при входе и перезагрузке', async ({page}) => {
  await signIn(page, undefined, '/receipts/new')
  await expect(page).toHaveURL(/\/receipts\/new$/)
  await expect(page.getByRole('heading', {name: 'Новая накладная'})).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('Номер накладной')).toBeVisible()
  await page.goto('/#receipts/new')
  await expect(page).toHaveURL(/\/receipts\/new$/)
  expect((await page.request.get('/assets/missing-file.js')).status()).toBe(404)
})

test('главная переносит фильтры в остатки и открывает партии товара', async ({page}) => {
  await signIn(page)
  const tag = randomUUID().slice(0, 8)
  const zero = 'Роза без партии ' + tag
  const five = 'Роза пять ' + tag
  const six = 'Роза шесть ' + tag
  expect((await page.request.post('/api/products', {
    headers: origin(page), data: {name: zero, category: 'flower'},
  })).ok()).toBeTruthy()
  for (const [name, quantity] of [[five, 5], [six, 6]] as const) {
    const {post} = await productAndReceipt(page, name, quantity)
    expect((await post()).ok()).toBeTruthy()
  }
  await page.reload()
  await expect(button(page, 'Новая накладная')).toBeVisible()
  await expect(button(page, 'Новый рецепт')).toBeVisible()
  await expect(page.getByText('Выручка', {exact: true})).toBeVisible()
  const stock = page.getByRole('region', {name: 'Остатки'})
  await field(page, 'Поиск товара').fill(tag)
  await page.getByRole('checkbox', {name: 'Низкий остаток', exact: true}).check()
  await expect(stock.getByText('Найдено позиций: 2')).toBeVisible()
  await expect(row(page, zero)).toContainText('Нет в наличии')
  await expect(row(page, five)).toContainText('5 шт.')
  await expect.poll(() => row(page, five).locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(72)
  for (const width of [1280, 1440]) {
    await page.setViewportSize({width, height: 800})
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
  }
  await expect(row(page, six)).toHaveCount(0)
  await stock.getByRole('link', {name: 'Все остатки'}).click()
  await expect(field(page, 'Поиск товара')).toHaveValue(tag)
  await expect(page.getByRole('checkbox', {name: 'Низкий остаток', exact: true})).toBeChecked()
  await page.getByRole('link', {name: 'Партии · ' + five, exact: true}).click()
  await expect(page.getByRole('heading', {name: 'Партии · ' + five, exact: true})).toBeVisible()
  const batches = page.getByRole('table').last()
  await expect(batches.getByRole('row')).toHaveCount(2)
  await expect(batches).toContainText('2026-11-14')
  await page.goBack()
  await page.goBack()
  await expect(field(page, 'Поиск товара')).toHaveValue(tag)
  await button(page, 'Новая накладная').click()
  await expect(page.getByRole('heading', {name: 'Новая накладная'})).toBeVisible()
  await page.goBack()
  await button(page, 'Новая продажа').click()
  await expect(page).toHaveURL(/\/sales\/new\/[a-f0-9-]+$/)
})
