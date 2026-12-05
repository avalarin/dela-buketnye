import { randomUUID } from 'node:crypto'
import { expect, type Page } from '@playwright/test'
import { test } from './test'
import { owner, loginEmail, loginPassword, submitLogin, dashboard, signIn } from './session'

async function openUsers(page: Page) {
  await page.getByRole('link', {name: 'Пользователи', exact: true}).click()
  await expect(page.getByRole('heading', {name: 'Пользователи', exact: true})).toBeVisible()
}

async function choose(page: Page, field: string, option: string) {
  await page.getByRole('combobox', {name: field, exact: true}).click()
  await page.getByRole('option', {name: option, exact: true}).click()
}

test.describe('Вход', () => {
  test('успешный вход сохраняет сеанс после перезагрузки', async ({page}) => {
    await signIn(page)
    await page.reload()
    await expect(dashboard(page)).toBeVisible()
    await expect(page.getByRole('complementary', {name: 'Меню магазина'})).toContainText(owner.email)
  })

  test('пустая форма показывает ошибки обязательных полей', async ({page}) => {
    await page.goto('/')
    await submitLogin(page).click()
    await expect(loginEmail(page)).toHaveAttribute('aria-invalid', 'true')
    await expect(loginPassword(page)).toHaveAttribute('aria-invalid', 'true')
    await expect(page.getByText('Введите корректный email', {exact: true})).toBeVisible()
    await expect(page.getByText('Введите пароль', {exact: true})).toBeVisible()
  })

  test('невалидный email проверяется при потере фокуса без запроса', async ({page}) => {
    let loginRequests = 0
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/login') loginRequests++
    })
    await page.goto('/')
    await loginEmail(page).fill('invalid-email')
    await loginEmail(page).press('Tab')
    await expect(page.getByRole('alert')).toHaveText('Введите корректный email')
    await loginPassword(page).fill(owner.password)
    await submitLogin(page).click()
    await expect(page.getByRole('alert')).toHaveText('Введите корректный email')
    expect(loginRequests).toBe(0)
    await loginEmail(page).fill(owner.email)
    await expect(page.getByRole('alert')).toHaveCount(0)
  })

  test('неправильный пароль отклоняется сервером', async ({page}) => {
    await page.goto('/')
    await loginEmail(page).fill(owner.email)
    await loginPassword(page).fill('incorrect-password')
    await submitLogin(page).click()
    await expect(page.getByRole('alert')).toHaveText('Неверный email или пароль')
    await expect(dashboard(page)).toHaveCount(0)
  })

  test('выход завершает сеанс', async ({page}) => {
    await signIn(page)
    await page.getByRole('button', {name: 'Выйти', exact: true}).click()
    await expect(submitLogin(page)).toBeVisible()
    await page.reload()
    await expect(submitLogin(page)).toBeVisible()
    expect((await page.request.get('/api/me')).status()).toBe(401)
  })
})

test('рабочая область продаж начинается сразу после меню, с одним заголовком', async ({page}) => {
  await signIn(page, owner, '/sales')
  const main = page.getByRole('main')
  const menu = page.getByRole('complementary', {name: 'Меню магазина'})
  await expect(main.getByRole('heading', {name: 'Продажи', level: 1})).toBeVisible()
  await expect(page.getByRole('banner')).toHaveCount(0)
  await page.setViewportSize({width: 1440, height: 900})
  const desktop = await main.boundingBox()
  expect(desktop!.y).toBeCloseTo((await menu.boundingBox())!.y, 0)
  await page.setViewportSize({width: 390, height: 844})
  const mobileMenu = await menu.boundingBox()
  expect((await main.boundingBox())!.y).toBeCloseTo(mobileMenu!.y + mobileMenu!.height, 0)
})

test.describe('Настройки магазина', () => {
  test('изменение часового пояса сохраняется после перезагрузки', async ({page}) => {
    await signIn(page)
    await page.getByRole('navigation').getByRole('link', {name: 'Магазин', exact: true}).click()
    const edit = page.getByRole('button', {name: 'Изменить настройки'})
    await edit.click()
    const dialog = page.getByRole('dialog', {name: 'Настройки магазина'})
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(edit).toBeFocused()
    await edit.click()
    await dialog.getByRole('heading').click()
    await expect(dialog).toBeVisible()
    await page.mouse.click(2, 2)
    await expect(dialog).toHaveCount(0)
    await expect(edit).toBeFocused()
    await edit.click()
    await choose(page, 'Часовой пояс', 'Asia/Aqtau')
    await page.getByRole('button', {name: 'Сохранить', exact: true}).click()
    await expect(page.getByRole('status')).toHaveText('Настройки сохранены')
    await page.reload()
    await expect(page.getByText('Asia/Aqtau', {exact: true})).toBeVisible()
  })
})

test.describe('Управление пользователями', () => {
  test.beforeEach(async ({page}) => {
    await signIn(page)
    await openUsers(page)
  })

  test('создание сотрудника сохраняет его и выбранную роль', async ({page}) => {
    const email = `create-${randomUUID()}@example.test`
    await page.getByRole('button', {name: 'Добавить сотрудника', exact: true}).click()
    await expect(page.getByRole('dialog', {name: 'Новый сотрудник'})).toBeVisible()
    await page.getByLabel('Email', {exact: true}).fill(email)
    await choose(page, 'Роль', 'Администратор')
    await page.getByLabel('Пароль', {exact: true}).fill('🌷'.repeat(6))
    await page.getByRole('button', {name: 'Сохранить', exact: true}).click()
    await expect(page.getByRole('status')).toHaveText('Сотрудник добавлен')
    await page.reload()
    await openUsers(page)
    const row = page.getByRole('row').filter({has: page.getByRole('cell', {name: email, exact: true})})
    await expect(row.getByRole('cell', {name: 'Администратор', exact: true})).toBeVisible()
  })

  test('неправильная форма сотрудника показывает ошибки и блокирует сохранение', async ({page}) => {
    let createRequests = 0
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/users') createRequests++
    })
    await page.getByRole('button', {name: 'Добавить сотрудника', exact: true}).click()
    const email = page.getByLabel('Email', {exact: true})
    await email.fill('invalid-email')
    await email.press('Tab')
    await expect(page.getByText('Введите корректный email', {exact: true})).toBeVisible()
    const password = page.getByLabel('Пароль', {exact: true})
    await password.fill('🌷'.repeat(5))
    await password.press('Tab')
    await expect(page.getByText('Пароль должен содержать от 6 до 72 символов.', {exact: true})).toBeVisible()
    await page.getByRole('button', {name: 'Сохранить', exact: true}).click()
    await expect(page.getByRole('heading', {name: 'Новый сотрудник'})).toBeVisible()
    expect(createRequests).toBe(0)
  })

  test('редактирование сохраняет роль и новый пароль', async ({page, baseURL}) => {
    const email = `edit-${randomUUID()}@example.test`
    const initial = await page.request.post('/api/users', {
      headers: {Origin: new URL(baseURL!).origin},
      data: {email, role: 'seller', password: 'initial-password'},
    })
    expect(initial.status()).toBe(201)
    await page.reload()
    await openUsers(page)
    await page.getByRole('button', {name: `Изменить ${email}`, exact: true}).click()
    await expect(page.getByRole('dialog', {name: email})).toBeVisible()
    await choose(page, 'Роль', 'Администратор')
    await page.getByLabel('Новый пароль (необязательно)', {exact: true}).fill('новый🌷')
    await page.getByRole('button', {name: 'Сохранить', exact: true}).click()
    await expect(page.getByRole('status')).toHaveText('Изменения сохранены')
    await page.getByRole('button', {name: 'Выйти', exact: true}).click()
    await signIn(page, {email, password: 'новый🌷'})
    await expect(page.getByText('Администратор', {exact: true})).toBeVisible()
  })
})

test('период обзора использует дату магазина и допускает повтор отчёта', async ({page}) => {
  await page.clock.setFixedTime(new Date('2026-11-22T21:00:00Z'))
  await page.route('**/api/stock/timezone', route => route.fulfill({json: {timezone: 'Asia/Almaty'}}))
  let calls = 0
  await page.route('**/api/reports?*', route => {
    calls++
    return calls === 1 ? route.fulfill({status: 503, json: {error: 'Отчёт временно недоступен'}})
      : route.fulfill({json: {revenue: 100, checks: 0, average: null}})
  })
  const initial = page.waitForRequest(request => request.url().includes('/api/reports?from=2026-11-23&to=2026-11-23'))
  await signIn(page)
  await initial
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('region', {name: 'Остатки'}).getByRole('table')).toBeVisible()
  await page.getByRole('button', {name: 'Повторить', exact: true}).click()
  await expect(page.getByText('Средний чек', {exact: true})).toBeVisible()
  const week = page.waitForRequest(request => request.url().includes('/api/reports?from=2026-11-17&to=2026-11-23'))
  await choose(page, 'Период продаж', 'Последние 7 дней')
  await week
  await expect(page.getByText('Выручка', {exact: true})).toBeVisible()
  expect(calls).toBe(3)
})
