import { defineConfig } from 'vitest/config';
import { struktAliases } from '../vitest.shared.ts';

export default defineConfig({
  resolve: { alias: struktAliases },
  css: { modules: { localsConvention: 'camelCaseOnly' } },
  test: { passWithNoTests: true, testTimeout: 30_000 },
});
