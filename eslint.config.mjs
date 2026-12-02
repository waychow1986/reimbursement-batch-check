import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'e2e/node_modules/**', 'e2e/test-results/**', 'e2e/playwright-report/**', '.ai-delivery/**', 'coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['public/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: { window: 'readonly', document: 'readonly', location: 'readonly', fetch: 'readonly', URLSearchParams: 'readonly', FormData: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly', setInterval: 'readonly', clearInterval: 'readonly', Intl: 'readonly', console: 'readonly', history: 'readonly', XMLHttpRequest: 'readonly', Event: 'readonly', MutationObserver: 'readonly', URL: 'readonly' },
    },
    rules: { '@typescript-eslint/no-unused-vars': ['error', { args: 'none' }], 'no-var': 'off' },
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
);
