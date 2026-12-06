const js = require('@eslint/js');
const tsParser = require('@typescript-eslint/parser');
const tsPlugin = require('@typescript-eslint/eslint-plugin');
const globals = require('globals');

module.exports = [
  { ignores: ['**/out/**', '**/coverage/**', '**/node_modules/**', '**/.vscode-test/**'] },
  js.configs.recommended,
  {
    files: ['**/*.ts'],
    languageOptions: { parser: tsParser, parserOptions: { project: './tsconfig.json' }, globals: { ...globals.node } },
    plugins: { '@typescript-eslint': tsPlugin },
    rules: {
      ...tsPlugin.configs.recommended.rules,
      '@typescript-eslint/explicit-function-return-type': 'error',
      '@typescript-eslint/no-explicit-any': 'error'
    }
  },
  {
    files: ['test/integration/**/*.ts'],
    languageOptions: { parserOptions: { project: './test/integration/tsconfig.json' }, globals: { ...globals.node, ...globals.mocha } }
  },
  { files: ['**/*.js', '**/*.cjs'], languageOptions: { globals: { ...globals.node } } }
];
