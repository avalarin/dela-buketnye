import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import tailwindcss from '@tailwindcss/vite'

function reportCoverage(): Plugin {
  const require = createRequire(import.meta.url)
  const { createInstrumenter } = require('istanbul-lib-instrument')
  const instrument = createInstrumenter({
    esModules: true,
    produceSourceMap: true,
    coverageGlobalScope: 'globalThis',
    coverageGlobalScopeFunc: false,
  })
  const sourceRoot = fileURLToPath(new URL('./src/', import.meta.url))

  return {
    name: 'shop-test-coverage',
    enforce: 'post',
    transform(code, id) {
      if (!id.startsWith(sourceRoot) || !/\.tsx?$/.test(id)) return
      const name = 'web/src/' + id.slice(sourceRoot.length)
      return {
        code: instrument.instrumentSync(code, name, this.getCombinedSourcemap()),
        map: instrument.lastSourceMap(),
      }
    },
  }
}

export default defineConfig({
  plugins: [tailwindcss(), ...(process.env.E2E_COVERAGE === '1' ? [reportCoverage()] : [])],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
})
