// Lint for every TypeScript package. The boundaries rule enforces the plan's layering:
// a package may import only packages in a lower layer (see tooling/layers.json).
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import boundaries from 'eslint-plugin-boundaries';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import { readFileSync } from 'node:fs';

const layers = JSON.parse(readFileSync(new URL('./tooling/layers.json', import.meta.url), 'utf8'));
const entries = Object.entries(layers);
const elements = entries.map(([type, { dir }]) => ({ type, pattern: dir }));
const policies = entries.map(([type, { layer }]) => ({
  from: { element: { type } },
  allow: {
    to: { element: { types: [type, ...entries.filter(([, o]) => o.layer < layer).map(([t]) => t)] } },
  },
}));

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/out/**',
      '**/.vite/**',
      '**/.turbo/**',
      '**/coverage/**',
      '**/storybook-static/**',
      'apps/site/**',
      'apps/docs/**',
      'packages/brand/**',
      // Language fixtures hold errors on purpose.
      'apps/desktop/e2e/fixtures/**',
      'docs/**',
      '.private/**',
      // Local notes and test homes (git-ignored).
      '.work/**',
      '.impeccable/**',
      '.claude/worktrees/**',
      '.claude/skills/security-audit/**',
      'tooling/fixtures/**',
      // Orca's plugin typings, written by `orca plugin types`.
      '**/.orca/**',
      'plugins/orca/shared/orca-types/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    plugins: { boundaries },
    settings: {
      'boundaries/elements': elements,
      'import/resolver': {
        typescript: {
          alwaysTryTypes: true,
          noWarnOnMultipleProjects: true,
          project: [
            'packages/*/tsconfig.json',
            'apps/*/tsconfig.json',
            'plugins/*/*/tsconfig.json',
            'skills/*/tsconfig.json',
          ],
        },
      },
    },
    rules: {
      'boundaries/dependencies': ['error', { default: 'disallow', policies }],
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    files: [
      'apps/ui/**/*.{ts,tsx}',
      'packages/ui-kit/**/*.{ts,tsx}',
      'apps/editor-frame/**/*.{ts,tsx}',
      'skills/*/src/page/**/*.{ts,tsx}',
    ],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // The renderer runs in a browser: only the browser-safe entry of @strukt/shared.
      'no-restricted-imports': [
        'error',
        { paths: [{ name: '@strukt/shared', message: "Import '@strukt/shared/browser' in browser code." }] },
      ],
    },
  },
  {
    // The terminal dashboard is React too, on Node.
    files: ['apps/tui/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: { ...reactHooks.configs.recommended.rules },
  },
  {
    files: [
      '**/*.test.{ts,tsx}',
      '**/test/**',
      '**/e2e/**',
      '**/spike/**',
      '**/*.config.{ts,mts,js,mjs}',
      'tooling/**',
      'eslint.config.mjs',
    ],
    rules: { 'boundaries/dependencies': 'off' },
  },
);
