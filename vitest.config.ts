import { defineConfig } from 'vitest/config';

// One Vitest run across the workspace. Packages with a DOM add their own vitest.config.ts.
export default defineConfig({
  test: {
    projects: [
      'packages/*',
      'apps/*',
      'infra/*',
      'skills/*/vitest.config.ts',
      '!apps/site',
      '!packages/brand',
      'tooling',
    ],
    passWithNoTests: true,
  },
});
