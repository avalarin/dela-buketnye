import {randomUUID} from 'node:crypto'
import {expect} from '@playwright/test'
import {test} from './test'
import {owner, signIn} from './session'

const sections = ['Главная', 'Продажи', 'Витрина', 'Рецепты', 'Клиенты', 'Каталог', 'Накладные',
  'Остатки', 'Инвентаризация', 'Журнал движений', 'Отчёты', 'Магазин', 'Бонусная программа', 'Категории товаров', 'Пользователи']
const sellerSections = ['Главная', 'Продажи', 'Витрина', 'Рецепты', 'Клиенты', 'Каталог', 'Остатки', 'Журнал движений']

test('пункты меню каждой роли сохраняют подписи и открываются нажатием на иконку', async ({page}, testInfo) => {
  await signIn(page, owner)
  const sidebar = page.getByRole('complementary', {name:'Меню магазина'})
  const nav = sidebar.getByRole('navigation', {name:'Разделы приложения'})
  const logout = sidebar.getByRole('button', {name:'Выйти', exact:true})
  const accounts = {superadmin:owner, admin:{email:'admin-'+randomUUID()+'@example.test', password:'menu-test-password'},
    seller:{email:'seller-'+randomUUID()+'@example.test', password:'menu-test-password'}}
  for (const role of ['admin','seller'] as const) {
    const res = await page.request.post('/api/users', {headers:{Origin:new URL(page.url()).origin}, data:{role,...accounts[role]}})
    expect(res.status()).toBe(201)
  }
  for (const role of ['superadmin','admin','seller'] as const) {
    if (role !== 'superadmin') await signIn(page, accounts[role])
    const expected = role === 'superadmin' ? sections : role === 'admin' ? sections.slice(0,-1) : sellerSections
    const links = nav.getByRole('link')
    await expect(links).toHaveText(expected)
    await expect(nav.locator('a > svg[aria-hidden="true"][focusable="false"]')).toHaveCount(expected.length)
    await expect(logout.locator('svg[aria-hidden="true"]')).toHaveCount(1)
    await expect(nav.locator('p svg')).toHaveCount(0)
    for (const [width,height] of [[1440,900],[1440,600],[390,900]]) {
      await page.setViewportSize({width,height})
      const broken = await links.evaluateAll(items => items.filter(link => {
        const image = link.querySelector('svg')!, text = link.querySelector('span')!
        const iconBox = image.getBoundingClientRect(), textBox = text.getBoundingClientRect()
        return !(image.childElementCount > 0 && iconBox.width === 17 && iconBox.height === 17 &&
          textBox.left - iconBox.right === 10 && link.scrollWidth <= link.clientWidth+1 &&
          textBox.height <= parseFloat(getComputedStyle(text).lineHeight)+1 &&
          getComputedStyle(image).stroke === getComputedStyle(link).color)
      }).map(link => link.textContent))
      expect(broken, `Подписи и иконки меню: ${role}, ${width} × ${height}`).toEqual([])
      if (width === 1440 && height === 900 && role === 'superadmin') await sidebar.screenshot({path:testInfo.outputPath('sidebar.png')})
    }
    const catalog = nav.getByRole('link', {name:'Каталог',exact:true})
    await catalog.locator('svg').click()
    await expect(page).toHaveURL(/\/products$/)
    await expect(catalog).toHaveAttribute('aria-current','page')
    await logout.click()
  }
})
