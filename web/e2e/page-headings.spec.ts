import {expect, type Page} from '@playwright/test'
import {test} from './test'
import {signIn} from './session'

const sections = ['Главная', 'Продажи', 'Витрина', 'Рецепты', 'Клиенты', 'Каталог', 'Накладные',
  'Остатки', 'Инвентаризация', 'Журнал движений', 'Отчёты', 'Магазин', 'Бонусная программа', 'Категории товаров', 'Пользователи']

async function checkHeading(page: Page, title: string) {
  const main = page.getByRole('main')
  const h1 = main.getByRole('heading', {level:1})
  await expect(h1).toHaveCount(1)
  await expect(h1).toHaveText(title)
  const header = main.locator('.section-page > .page-heading')
  await expect(header.getByRole('heading', {level:1,name:title,exact:true})).toBeVisible()
  expect(await h1.evaluate(el => {
    const main = el.closest('main')!
    const start = main.getBoundingClientRect().left + parseFloat(getComputedStyle(main).paddingLeft)
    for (let p = el.parentElement; p && p !== main; p = p.parentElement) {
      if (getComputedStyle(p).backgroundColor !== 'rgba(0, 0, 0, 0)' || p.matches('.panel,.inv-panel,dialog')) return false
    }
    return Math.abs(el.getBoundingClientRect().left - start) < 1
  })).toBe(true)
  const panel = main.locator('.panel,.inv-metrics,.dashboard-stats').first()
  await expect(panel).toBeVisible()
  const [headBox,panelBox] = await Promise.all([header.boundingBox(),panel.boundingBox()])
  expect(panelBox!.y).toBeGreaterThan(headBox!.y + headBox!.height)
}

for (const width of [1440,390]) {
  test('заголовки всех разделов расположены над панелями при ширине '+width, async ({page}) => {
    await page.setViewportSize({width,height:900})
    await signIn(page)
    const nav = page.getByRole('navigation', {name:'Разделы приложения'})
    await expect(nav.getByRole('link')).toHaveText(sections)
    for (const section of sections) {
      await nav.getByRole('link', {name:section,exact:true}).click()
      await checkHeading(page,section === 'Главная' ? 'Обзор магазина' : section)
      if (section === 'Инвентаризация') {
        await expect(page.getByRole('main')).not.toContainText(/черновик|складской учёт/i)
        await expect(page.getByRole('button',{name:'Дальше',exact:true})).toBeDisabled()
      }
    }
  })
}

test('отдельные формы продажи, накладной и рецепта используют ту же шапку', async ({page}) => {
  await signIn(page)
  for (const [path,title] of [['/sales/new','Новая продажа'],['/receipts/new','Новая накладная'],['/recipes/new','Новый рецепт']]) {
    await page.goto(path)
    await checkHeading(page,title)
  }
})
