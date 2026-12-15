import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores([
    'dist/**',
    'e2e-report*/**',
    'e2e-results*/**',
    'playwright-report*/**',
    'public/vendor/**',
    'test-results*/**',
  ]),
  {
    files: ['**/*.{js,jsx}'],
    extends: [
      js.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
  },
  // Build/tooling configs run under Node (they legitimately use __dirname, process, etc.).
  {
    files: ['vite.config.js', 'vite-plugin-*.js', 'vitest.config.{js,ts}', 'eslint.config.js', 'scripts/**/*.{js,mjs,cjs}'],
    languageOptions: {
      globals: { ...globals.node },
    },
  },
  // Test files run under Node + the Vitest test harness (they legitimately use `global`).
  {
    files: ['**/__tests__/**/*.{js,jsx}', '**/*.{test,spec}.{js,jsx}'],
    languageOptions: {
      globals: { ...globals.node },
    },
  },
  // The Playwright browser harness. Its files run in NODE (they read process.env and drive a
  // browser from the outside) while also containing page.evaluate bodies that run in the BROWSER,
  // so they legitimately reference both sets of globals. react-refresh has nothing to say about a
  // test runner, and its "only export components" rule would fire on every exported helper here.
  {
    files: ['e2e/**/*.js', 'playwright.config.js', 'playwright.smoke.config.js', 'playwright.extension.config.js', 'playwright.hosted.config.js'],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      'react-refresh/only-export-components': 'off',
    },
  },
])
