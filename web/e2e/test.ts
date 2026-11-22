import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from '@playwright/test'

const coverageDirectory = process.env.E2E_COVERAGE_DIR

if (coverageDirectory) {
  test.beforeEach(async ({page}) => {
    await page.addInitScript(() => {
      window.addEventListener('pagehide', () => {
        const coverage = (window as Window & {__coverage__?: unknown}).__coverage__
        if (!coverage) return
        const key = 'dela-e2e-coverage'
        const snapshots = JSON.parse(sessionStorage.getItem(key) ?? '[]')
        snapshots.push(coverage)
        sessionStorage.setItem(key, JSON.stringify(snapshots))
      })
    })
  })
  test.afterEach(async ({page}) => {
    if (!page.url().startsWith('http')) return
    const snapshots = await page.evaluate(() => {
      const previous = JSON.parse(sessionStorage.getItem('dela-e2e-coverage') ?? '[]')
      const current = (window as Window & {__coverage__?: unknown}).__coverage__
      return current ? [...previous, current] : previous
    })
    await writeFile(join(coverageDirectory, randomUUID() + '.json'), JSON.stringify(snapshots))
  })
}

export { test }
