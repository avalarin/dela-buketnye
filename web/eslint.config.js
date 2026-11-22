import tseslint from 'typescript-eslint'

export default tseslint.config(
  {ignores: ['dist/**', 'playwright-report/**', 'test-results/**']},
  {
    files: ['src/**/*.{ts,tsx}', 'e2e/**/*.ts', '*.config.ts'],
    extends: [tseslint.configs.recommended],
  },
)
