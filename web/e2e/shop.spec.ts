import { randomUUID } from 'node:crypto'
import { expect, type Page } from '@playwright/test'
import { test } from './test'

const owner = {email: 'owner@example.test', password: 'e2e-owner-password'}
const loginEmail = (page: Page) => page.getByLabel('Логин (email)', {exact: true})
const loginPassword = (page: Page) => page.getByLabel('Пароль', {exact: true})
const submitLogin = (page: Page) => page.getByRole('button', {name: 'Войти', exact: true})
const shop = (page: Page) => page.getByRole('heading', {name: 'Магазин', exact: true})

async function signIn(page: Page, account = owner) {
  await page.goto('/')
  await loginEmail(page).fill(account.email)
  await loginPassword(page).fill(account.password)
  await submitLogin(page).click()
  await expect(shop(page)).toBeVisible()
}

async function openUsers(page: Page) {
  await page.getByRole('button', {name: 'Пользователи', exact: true}).click()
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
    await expect(shop(page)).toBeVisible()
    await expect(page.getByRole('banner')).toContainText(owner.email)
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
    await expect(shop(page)).toHaveCount(0)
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

test.describe('Настройки магазина', () => {
  test('изменение часового пояса сохраняется после перезагрузки', async ({page}) => {
    await signIn(page)
    await choose(page, 'Часовой пояс', 'Asia/Aqtau')
    await page.getByRole('button', {name: 'Сохранить', exact: true}).click()
    await expect(page.getByRole('status')).toHaveText('Настройки сохранены')
    await page.reload()
    await expect(page.getByRole('combobox', {name: 'Часовой пояс'})).toHaveText(/Asia\/Aqtau/)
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
    await choose(page, 'Роль', 'Администратор')
    await page.getByLabel('Новый пароль (необязательно)', {exact: true}).fill('новый🌷')
    await page.getByRole('button', {name: 'Сохранить', exact: true}).click()
    await expect(page.getByRole('status')).toHaveText('Изменения сохранены')
    await page.getByRole('button', {name: 'Выйти', exact: true}).click()
    await signIn(page, {email, password: 'новый🌷'})
    await expect(page.getByText('Администратор', {exact: true})).toBeVisible()
  })
})
