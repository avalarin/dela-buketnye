import { expect, type Page } from '@playwright/test'

export const owner = {email: 'owner@example.test', password: 'e2e-owner-password'}
export const loginEmail = (page: Page) => page.getByLabel('Логин (email)', {exact: true})
export const loginPassword = (page: Page) => page.getByLabel('Пароль', {exact: true})
export const submitLogin = (page: Page) => page.getByRole('button', {name: 'Войти', exact: true})
export const dashboard = (page: Page) => page.getByRole('heading', {name: 'Обзор магазина', exact: true})

export async function signIn(page: Page, account = owner, path = '/') {
  await page.goto(path)
  await loginEmail(page).fill(account.email)
  await loginPassword(page).fill(account.password)
  await submitLogin(page).click()
  await expect(page.getByRole('complementary', {name: 'Меню магазина'})).toContainText(account.email)
}
